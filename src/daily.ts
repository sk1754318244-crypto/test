import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { atomicWrite } from "./atomic-file.ts";
import { fileURLToPath } from "node:url";
import { categoryRanking, dateKey, observedDelta, offsetDate, rankByObservedDelta, latestValidObservations } from "./ranking-model.ts";
import type { OfficialBoard, SoldObservation } from "./ranking-model.ts";
import { OfficialRankSource, openRankSource } from "./ranking-source.ts";
import {assertMarketSnapshot,marketFromArgs,marketInfo,marketOutput,marketSource} from './markets.ts';
import { csvCell } from "./extract.ts";
import { collectSales, withTimeout } from "./sales-collector.ts";
import { acquireReportLocks } from "./report-lock.ts";
import { dashboardData, loadHistory, type DailySummary, type RankingReport } from "./dashboard-data.ts";
import { generateSummary } from "./daily-summary.ts";
import { pendingSummary, reusableSummary, writeRefreshState } from "./refresh-state.ts";
import type { RefreshState } from "./refresh-state.ts";
import { saveLatestReport, saveRefreshReport } from "./refresh-report.ts";
import { shouldCollectDetails } from "./seller-scope.ts";
import { categoryCheckpoint } from "./category-checkpoint.ts";
import { applyCachedCategories, loadCategoryCache, prioritizedCategoryNames, recordClassifiedBoards, saveCategoryCache } from "./category-cache.ts";

const root = new URL("../", import.meta.url);
const market=marketFromArgs(),info=marketInfo(market),output=marketOutput(market),rankSourceUrl=marketSource(market);
const config = JSON.parse(await readFile(new URL("ranking.config.json", root), "utf8"));
if (config.limit !== 200 || JSON.stringify(config.periods) !== "[7,30]" || config.timeZone !== "Asia/Shanghai") throw new Error("当前只支持7/30天、Top200和Asia/Shanghai配置。");
const sellerOnly=config.dataSource==="seller_center_only";
if(market!=='SG' && !sellerOnly)throw new Error('新增国家仅支持卖家中心榜单，不使用新加坡商城详情采集器。');
const resumeCategories=process.argv.includes("--resume-categories");
if (resumeCategories && !sellerOnly) throw new Error("类目续读仅用于指定卖家中心榜单模式。");
if (sellerOnly && (process.argv.includes("--resume-details") || process.argv.includes("--details-only"))) throw new Error("当前仅采集指定卖家中心榜单，已关闭商城详情补读；请运行 npm run daily。");
await mkdir(output, { recursive: true });
const lock = await acquireReportLocks([market]);
const started = new Date();
const day = dateKey(started);
const runDir = new URL(`${day}/${started.toISOString().replaceAll(/[:.]/g, "-")}/`, output);
await mkdir(runDir, { recursive: true });
const boards: OfficialBoard[] = [];
const observations: SoldObservation[] = [];
const warnings: string[] = [];
let failure: string | null = null;
let refreshState: RefreshState = {run_id:started.toISOString(),report_date:day,started_at:started.toISOString(),updated_at:started.toISOString(),phase:"collecting",step:"准备每日刷新"};
async function refreshPhase(phase: RefreshState["phase"], step: string, extra: Partial<RefreshState> = {}) {
  refreshState={...refreshState,...extra,phase,step,updated_at:new Date().toISOString()};
  await writeRefreshState(output,refreshState);
  console.log(`[${refreshState.updated_at}] ${step}`);
}
const resumeToday = process.argv.includes("--resume-today");
const resumeDetails = process.argv.includes("--resume-details");
const deferAi = process.argv.includes("--defer-ai");
const detailsOnly = process.argv.includes("--details-only") || resumeDetails;
let savedSales = new Map<string, SoldObservation>();
let resumeBoards: OfficialBoard[] = [];
let reusedTodayBoard = detailsOnly || resumeCategories;
let sourceGeneratedAt: string | undefined;
let categoryError: string | undefined;
let categoriesUpdatedAt: string | undefined;
let resumingLatest=false;
let preservedSummary: DailySummary | undefined;
function isReusableBoard(candidate: unknown, expectedDays?: number): candidate is OfficialBoard {
  if (!candidate || typeof candidate !== "object") return false;
  const board = candidate as Partial<OfficialBoard>;
  const days = board.period_days;
  if (!Number.isInteger(days) || (expectedDays !== undefined && days !== expectedDays)) return false;
  if (board.complete !== true || !Array.isArray(board.products)) return false;
  if (!Number.isInteger(board.expected_count) || (board.expected_count ?? 0) <= 0 || board.products.length !== board.expected_count) return false;
  if (!sellerOnly && board.qr_binding_version !== 2) return false;
  if (typeof board.start_date !== "string" || typeof board.end_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(board.start_date) || !/^\d{4}-\d{2}-\d{2}$/.test(board.end_date)) return false;
  return (Date.parse(board.end_date + "T00:00:00Z") - Date.parse(board.start_date + "T00:00:00Z")) / 86400000 + 1 === days;
}
function reuseCategorySnapshot(report:RankingReport) {
  if(report.report_date!==day || !Number.isFinite(Date.parse(report.generated_at)))return false;
  // 旧版会把类目异常记在整个存档上，只复用通过独立校验的两份总榜。
  assertMarketSnapshot({...report,failure:null,daily_summary:undefined},market);
  resumeBoards=report.boards;
  sourceGeneratedAt=report.generated_at;
  categoriesUpdatedAt=report.categories_updated_at;
  preservedSummary ??= reusableSummary(report);
  return true;
}
if (resumeCategories) {
  try {
    const latest=JSON.parse(await readFile(new URL("latest.json",output),"utf8"));
    resumingLatest=reuseCategorySnapshot(latest);
  } catch { /* 转查同日的运行存档 */ }
}
if (resumeToday || detailsOnly || resumeCategories && !resumingLatest) {
  try {
    const dayDir = new URL(`${day}/`, output);
    const runs = (await readdir(dayDir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    const reusable: SoldObservation[] = [];
    for (const run of runs) {
      let foreignReport = false;
      try {
        const report = JSON.parse(await readFile(new URL(`${run}/report.json`, dayDir), "utf8"));
        if (resumeCategories) { if(reuseCategorySnapshot(report))break; continue; }
        if (resumeDetails) reusable.push(...(report.observations || []));
        if (report.report_date === day && report.market === market && report.source === rankSourceUrl) {
          for (const board of report.boards as OfficialBoard[]) {
            if (isReusableBoard(board) && !resumeBoards.some(b => b.period_days === board.period_days)) resumeBoards.push(board);
          }
        } else {
          foreignReport = true;
        }
      } catch { /* 未完成存档跳过 */ }
      if (!resumeCategories && !resumeDetails && resumeToday && !foreignReport) {
        for (const days of config.periods as number[]) {
          if (resumeBoards.some(b => b.period_days === days)) continue;
          try {
            const candidate = JSON.parse(await readFile(new URL(`${run}/official-${days}d.json`, dayDir), "utf8"));
            if (isReusableBoard(candidate, days)) resumeBoards.push(candidate);
          } catch { /* 该运行尚未保存对应周期的总榜 */ }
        }
      }
      if (resumeDetails) {
        try { reusable.push(...JSON.parse(await readFile(new URL(`${run}/observations.json`, dayDir), "utf8"))); } catch { /* 没有检查点 */ }
      }
      if (!resumeDetails && resumeBoards.length === 2) break;
    }
    if (resumeDetails) savedSales = latestValidObservations(reusable, day);
  } catch { /* 没有今日快照时正常全量读取 */ }
}
if ((detailsOnly && (resumeBoards.length !== 2 || resumeBoards.some(b => b.qr_binding_version !== 2))) || (resumeCategories && !config.periods.every((days:number)=>resumeBoards.some(b=>b.period_days===days && b.complete && b.products.length===b.expected_count)))) {
  await lock.close();
  throw new Error("今日没有可复用的两份完整榜单快照，请先运行 npm run daily。");
}

async function csv(path: URL, records: Record<string, unknown>[]) {
  if (!records.length) return;
  const keys = Object.keys(records[0]!);
  await writeFile(path, "\uFEFF" + [keys.map(csvCell).join(","), ...records.map(row => keys.map(k => csvCell(row[k])).join(","))].join("\r\n"), "utf8");
}
async function previous(days: number): Promise<SoldObservation[]> {
  const path = new URL(`${offsetDate(day, -days)}/`, output);
  try {
    const dirs = (await readdir(path, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    const valid = new Map<string, SoldObservation>();
    for (const dir of dirs) {
      try {
        const report = JSON.parse(await readFile(new URL(`${dir}/report.json`, path), "utf8"));
        for (const p of (report.observations || []) as SoldObservation[]) if (p.status === "ok" && p.count !== null && !valid.has(p.product_id)) valid.set(p.product_id, p);
      } catch { /* 未完成运行不作历史基线 */ }
    }
    return [...valid.values()];
  } catch { /* 无历史基线时保持 null */ }
  return [];
}

async function buildReport() {
  const prior7 = new Map((sellerOnly ? [] : await previous(7)).map(p => [p.product_id, p]));
  const prior30 = new Map((sellerOnly ? [] : await previous(30)).map(p => [p.product_id, p]));
  const obs = new Map(observations.map(p => [p.product_id, p]));
  const products = new Map(boards.flatMap(b => b.products).filter(p => p.product_id).map(p => [p.product_id!, p]));
  const enriched = observations.filter(p => p.status === "ok" && p.count !== null).map(p => ({
    product_id: p.product_id, name: products.get(p.product_id)?.name || "", shop: products.get(p.product_id)?.shop || "", category: products.get(p.product_id)?.category || "",
    sold_text: p.sold_text, count_estimate: p.count, approximate: p.approximate,
    delta_7d: observedDelta(p, prior7.get(p.product_id)), delta_30d: observedDelta(p, prior30.get(p.product_id)),
    product_url: products.get(p.product_id)?.product_url,
  }));
  const cumulative = [...enriched].sort((a,b) => b.count_estimate! - a.count_estimate! || a.product_id.localeCompare(b.product_id)).slice(0, 200).map((p, index) => ({ rank: index + 1, ...p }));
  const deltaBoards = ([7,30] as const).map(days => ({ period_days: days, scope: "observed_candidates_with_comparable_baseline_only", metric: "observed_cumulative_counter_difference", products: rankByObservedDelta(enriched, days) }));
  const categoryBoards = boards.map(board => ({ period_days: board.period_days, start_date: board.start_date, end_date: board.end_date,
    scope: "official_top200_sample_only", sort_by: "listed_products_desc_then_best_source_rank", classified_count: board.products.filter(p => p.category).length,
    unclassified_count: board.products.filter(p => !p.category).length, categories: categoryRanking(board.products) }));
  const officialComplete = boards.length === 2 && boards.every(b => b.complete);
  const categoriesComplete = officialComplete && !categoryError && categoryBoards.every(b => b.unclassified_count === 0);
  const cumulativeComplete = sellerOnly || officialComplete && observations.length > 0 && observations.every(o => o.status === "ok") && boards.every(b => b.products.every(p => p.product_id));
  const status = failure ? "failed_or_partial" : officialComplete && categoriesComplete && cumulativeComplete ? "complete" : "partial";
  const report = { schema_version: 1, market, report_date: day, generated_at: sourceGeneratedAt ?? new Date().toISOString(), source: rankSourceUrl,...(sellerOnly?{data_scope:"seller_center_only" as const}:{}),
    status, category_error:categoryError, categories_updated_at:categoriesUpdatedAt, reused_today_boards: reusedTodayBoard, reused_today_observations: resumeDetails, coverage: { official_boards_complete: officialComplete, categories_complete: categoriesComplete, cumulative_sales_complete: sellerOnly?null:cumulativeComplete,cumulative_sales_applicable:!sellerOnly }, failure, warnings, definitions: {
      official_boards: "源站近7/30天热卖榜原始顺序，指标为源站GMV区间；不是销量Top200。",
      category_boards: "仅统计官方Top200样本的一级类目上榜数，GMV上下界为这些样本的区间合计；不是全站类目总GMV排名。",
      cumulative_board: sellerOnly?"此卖家中心榜单未提供累计销量，不采集商城详情。":"仅在本次7/30天官方榜候选中，按可读取的页面累计已售量排序；不是全站累计销量Top200。",
      deltas: sellerOnly?"此卖家中心榜单未提供期间销量，不推算。":"每日观测的累计已售量差；需同商品7/30天前可比基线。K/M等缩写为近似值，不等同平台官方区间销量。",
    }, boards, category_boards: categoryBoards, cumulative_board: cumulative, observed_delta_boards: sellerOnly?[]:deltaBoards, observations };
  return {report, obs, deltaBoards};
}

try {
  await refreshPhase("collecting",`连接 SunBrowser 并重新加载${info.name}榜单`);
  const connection = await openRankSource(market);
  const source = new OfficialRankSource(connection.page, config.pageDelayMs,market);
  try {
    if (detailsOnly || resumeCategories) {
      boards.push(...resumeBoards.sort((a,b) => a.period_days - b.period_days));
      console.log(resumeCategories?"复用今天已收齐的近7/30天榜单，核对日期后续读类目。":"复用今天的官方榜和类别快照，仅补充累计销量。");
    }
    for (const days of detailsOnly || resumeCategories ? [] : config.periods) {
      const priorBoard = resumeToday ? resumeBoards.find(b => b.period_days === days) : undefined;
      if (priorBoard) {
        try {
          await refreshPhase("collecting",`校验并复用近 ${days} 天今日官方总榜`);
          const dates = await source.range(days);
          if (dates.start === priorBoard.start_date && dates.end === priorBoard.end_date) {
            const reused = structuredClone(priorBoard);
            if (sellerOnly) for(const p of reused.products) p.product_url=null;
            boards.push(reused);
            reusedTodayBoard = true;
            await writeFile(new URL(`official-${days}d.json`, runDir), JSON.stringify(reused, null, 2), "utf8");
            console.log(`近 ${days} 天复用今日已完整保存的总榜快照（${reused.products.length} 件，窗口 ${dates.start}..${dates.end}），跳过重复抓取。`);
            continue;
          }
        } catch { /* 校验或窗口不一致则重新抓取该周期总榜 */ }
      }
      await refreshPhase("collecting",`读取近 ${days} 天官方热卖榜`);
      const board = await source.board(days, config.limit, resumeBoards.find(b => b.period_days === days),!sellerOnly);
      if (sellerOnly) for(const p of board.products) p.product_url=null;
      boards.push(board);
      await writeFile(new URL(`official-${days}d.json`, runDir), JSON.stringify(board, null, 2), "utf8");
    }
    const categoryCache = !detailsOnly ? await loadCategoryCache(output, market) : null;
    const cacheSummary = categoryCache ? applyCachedCategories(boards, categoryCache) : null;
    if (cacheSummary?.reused) console.log(`跨日类目缓存命中 ${cacheSummary.reused} 条（已归类 ${cacheSummary.classified}/${cacheSummary.total} 条）。`);
    const readCategories = !detailsOnly && config.collectCategories && !process.argv.includes("--skip-categories");
    sourceGeneratedAt ??= new Date().toISOString();
    if (sellerOnly) {
      assertMarketSnapshot({schema_version:1, market, source:rankSourceUrl, data_scope:"seller_center_only", coverage:{official_boards_complete:true}, boards}, market);
      if (readCategories && !resumingLatest) {
        const {report} = await buildReport();
        const dashboard = dashboardData(report, await loadHistory(output,day), {report_date:day,generated_at:report.generated_at,failed:false,message:"总榜已保存，类目待核对"});
        await saveRefreshReport({...report,dashboard,daily_summary:{...pendingSummary(report),status:"deferred"}},runDir,output,true);
      }
    }
    if (readCategories) {
      const needsLiveCategories = boards.some(b => b.products.some(p => !p.category));
      if (!needsLiveCategories) {
        categoriesUpdatedAt = new Date().toISOString();
        console.log("7/30 天上榜商品已全部命中跨日类目缓存，免扫类目筛选。");
      } else {
        try {
          await refreshPhase("collecting","核对未归类或新增商品的官方类目",{source_generated_at:sourceGeneratedAt});
          if (resumeCategories) { await source.resetCategory(); await source.pageSize(); }
          const categories = await source.categories();
          const priorityNames = categoryCache ? prioritizedCategoryNames(categoryCache) : [];
          for (const [index, board] of boards.entries()) {
            if (board.products.every(p => p.category)) {
              categoriesUpdatedAt ??= new Date().toISOString();
              continue;
            }
            const dates = await source.range(board.period_days);
            if (dates.start!==board.start_date || dates.end!==board.end_date) throw new Error("源站统计窗口已变化，请重新采集总榜。");
            const classified = structuredClone(board);
            const checkpoint=await categoryCheckpoint(output,market,sourceGeneratedAt,board,categories,resumeCategories);
            if(checkpoint.completed.size)console.log(`近 ${board.period_days} 天复用 ${checkpoint.completed.size} 个已核对的类目，继续余下类目。`);
            await source.classify(classified, categories,checkpoint.matches,checkpoint,priorityNames);
            if (!classified.products.some(p=>p.category)) throw new Error(`近 ${board.period_days} 天未识别任何官方类目。`);
            boards[index] = classified;
            categoriesUpdatedAt = new Date().toISOString();
            if (categoryCache) {
              recordClassifiedBoards(categoryCache, [classified]);
              const nextCarry = applyCachedCategories(boards.slice(index + 1), categoryCache);
              if (nextCarry.reused) console.log(`近 ${board.period_days} 天新归类已向后续周期复用 ${nextCarry.reused} 条。`);
            }
          }
        } catch (error) {
          if (!sellerOnly) throw error;
          categoryError = (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0,300);
          warnings.push("类目核对未完成："+categoryError);
          console.warn(warnings.at(-1));
        }
      }
      if (categoryCache && recordClassifiedBoards(categoryCache, boards) > 0) {
        await saveCategoryCache(output, categoryCache);
      }
    } else if (!detailsOnly) {
      if (boards.some(b => b.products.some(p => !p.category))) {
        warnings.push(cacheSummary?.reused ? `已跳过实时类目筛查，跨日缓存已回填 ${cacheSummary.classified}/${cacheSummary.total} 条类目，余 ${cacheSummary.total - cacheSummary.classified} 条待按需续采。` : "本次未采集类别信息。");
      } else if (cacheSummary?.reused) {
        categoriesUpdatedAt ??= new Date().toISOString();
      }
    }
    const candidates = new Map(boards.flatMap(board => board.products).filter(p => p.product_id).map(p => [p.product_id!, p]));
    if (boards.some(b => b.products.some(p => !p.product_id))) {
      if (!sellerOnly) warnings.push("部分商品二维码未能解析，无法跟踪这些商品的累计销量。");
      else if (boards.some(b => b.products.some(p => p.product_id))) warnings.push("部分条目缺少数字商品 ID，历史排名对比已结合标题+店铺+价格哈希补充匹配。");
    }
    if (shouldCollectDetails(config,process.argv.includes("--skip-details"))) {
      await refreshPhase("collecting","读取本次候选商品的累计已售量");
      console.log(`候选商品 ${candidates.size} 件；复用本日有效观测 ${[...candidates.keys()].filter(id => savedSales.has(id)).length} 件。`);
      const result = await collectSales(connection.context, [...candidates.values()], {
        delayMs: config.detailDelayMs ?? config.pageDelayMs, existing: savedSales,
        checkpoint: async items => {
          observations.splice(0, observations.length, ...items);
          await writeFile(new URL("observations.tmp", runDir), JSON.stringify(items, null, 2), "utf8");
          await rename(new URL("observations.tmp", runDir), new URL("observations.json", runDir));
        },
      });
      warnings.push(...result.warnings);
    } else if (!sellerOnly) warnings.push("本次未读取商品详情累计销量。");
  } finally {
    try { await withTimeout(connection.close(), 5000, "浏览器断开超时"); }
    catch { warnings.push("浏览器清理未及时完成；数据已独立保存。"); }
  }
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
  console.error(failure);
} finally {
  try {
    const {report, obs, deltaBoards}=await buildReport();
    const {cumulative_board:cumulative,category_boards:categoryBoards,status}=report;
    const officialComplete=report.coverage.official_boards_complete;
    // 先保存原始快照，AI 出错或中断不能导致已采集的数据丢失。
    await atomicWrite(new URL("report.json", runDir), JSON.stringify(report, null, 2));
    const dashboard = dashboardData(report, await loadHistory(output,day), { report_date:day, generated_at:report.generated_at, failed:!!failure, message:failure?.split("\n")[0] || "采集已结束，详见覆盖情况" });
    const reusedSummary = resumeCategories ? preservedSummary : undefined;
    let enrichedReport = { ...report, dashboard, daily_summary: reusedSummary ?? (officialComplete && !failure ? pendingSummary(report) : await generateSummary({ ...report,dashboard })) };
    if (!officialComplete || failure) await saveRefreshReport(enrichedReport,runDir,output,false);
    for (const b of boards) {
      const rows = b.products.map(p => ({ period_days: b.period_days, start_date: b.start_date, end_date: b.end_date, source_timezone: b.source_timezone,
        ...p,...(sellerOnly?{source_url:rankSourceUrl}:{cumulative_sold_text:p.product_id ? obs.get(p.product_id)?.sold_text || "" : "", cumulative_sales_status:p.product_id ? obs.get(p.product_id)?.status || "not_collected" : "no_product_id"}) }));
      await Promise.all([
        csv(new URL(`official-${b.period_days}d.csv`, runDir), rows),
        writeFile(new URL(`official-${b.period_days}d.json`, runDir), JSON.stringify(b), "utf8"),
      ]);
    }
    await Promise.all([
      ...categoryBoards.map(b => csv(new URL(`categories-${b.period_days}d.csv`, runDir), b.categories.map(c => ({ period_days: b.period_days, start_date: b.start_date, end_date: b.end_date, scope: b.scope, ...c })))),
      ...deltaBoards.map(b => csv(new URL(`observed-increase-${b.period_days}d.csv`, runDir), b.products.map(p => ({ rank: p.rank, product_id: p.product_id, name: p.name, shop: p.shop, category: p.category,
        observed_increase_estimate: (b.period_days === 7 ? p.delta_7d : p.delta_30d).value, approximate: (b.period_days === 7 ? p.delta_7d : p.delta_30d).approximate, scope: b.scope, product_url: p.product_url })))),
      csv(new URL("cumulative-candidates.csv", runDir), cumulative.map(p => ({ rank: p.rank, product_id: p.product_id, name: p.name, shop: p.shop, category: p.category, sold_text: p.sold_text,
        count_estimate: p.count_estimate, approximate: p.approximate, delta_7d_estimate: p.delta_7d.value, delta_7d_status: p.delta_7d.status, delta_30d_estimate: p.delta_30d.value, delta_30d_status: p.delta_30d.status, product_url: p.product_url }))),
    ]);
    // 失败或分页不全时保留上一份完整官方榜快照，避免“今日榜”被错误结果覆盖。
    if (officialComplete && !failure) {
      // 先发布本次新数据和“AI 正在生成”，不沿用昨日总结；所有 CSV 此时已落盘。
      if (deferAi) {
        enrichedReport={...enrichedReport,daily_summary:reusedSummary ?? {...enrichedReport.daily_summary,status:"deferred"}};
        await saveRefreshReport(enrichedReport,runDir,output,true);
        const step=categoryError ? "本机总榜已保存，类目核对未完成" : process.argv.includes("--skip-categories")
          ? "本机总榜已保存，类目和 AI 日报待补"
          : reusedSummary ? "本机榜单与现有 AI 总结已更新" : "本机榜单已保存，等待本机 DeepSeek 总结；网站需等本轮各国任务结束后统一发布";
        await refreshPhase(categoryError || !reusedSummary ? "partial" : status === "complete" ? "complete" : "partial",step,{source_generated_at:report.generated_at,...(reusedSummary?{ai_generated_at:reusedSummary.generated_at}:{}),error:categoryError});
      } else {
        if (!reusedSummary) {
          await saveRefreshReport(enrichedReport,runDir,output,true);
          await refreshPhase("analyzing","数据刷新完成，DeepSeek 正在分析本次新快照",{source_generated_at:report.generated_at});
        }
        enrichedReport={...enrichedReport,daily_summary:await generateSummary(enrichedReport)};
        await saveRefreshReport(enrichedReport,runDir,output,true);
        const aiOk=enrichedReport.daily_summary.status==="ok";
        await refreshPhase(aiOk && status==="complete"?"complete":"partial",aiOk?(status==="complete"?"数据与对应的 AI 总结已全部更新":sellerOnly?"卖家中心榜单与对应 AI 总结已更新，少量类目或条目标识缺失":"官方榜与对应的 AI 总结已更新，部分详情或类目缺失，见报告覆盖情况"):"数据已更新，AI 总结未完成，请检查 Ollama 后重试",{ai_generated_at:enrichedReport.daily_summary.generated_at,...(!aiOk?{error:enrichedReport.daily_summary.error || enrichedReport.daily_summary.status}:{})});
        if (!aiOk) process.exitCode=2;
      }
    } else {
      // 采集失败时保留有效数据，但在大盘上显示最新失败，避免旧快照冒充今日数据。
      try {
        const saved = JSON.parse(await readFile(new URL("latest.json",output),"utf8"));
        if(saved.market!==market || saved.source!==rankSourceUrl)throw new Error('保存的旧报告国家或来源不匹配。');
        saved.dashboard = dashboardData(saved,await loadHistory(output,saved.report_date),enrichedReport.dashboard.latest_attempt);
        await saveLatestReport(output,saved);
      } catch (error) { console.warn("更新旧大盘的采集状态失败：",error instanceof Error ? error.message : "未知错误"); }
      await refreshPhase("failed","本次采集未完成，保留此前有效快照及其总结",{error:failure?.split("\n")[0] || "官方榜单不完整"});
      process.exitCode=1;
    }
    console.log(`本机采集状态：${status}；官方榜 ${boards.map(b => `${b.period_days}天 ${b.products.length}件`).join(" / ")}；累计销量可用 ${cumulative.length}件。网页是否已更新请查看自动发布回执。`);
    console.log(`报告：${fileURLToPath(new URL("report.json", runDir))}`);
    if (failure) process.exitCode = 1;
    else if (categoryError) process.exitCode = 2;
  } catch(error) {
    await refreshPhase("failed","任务未完成，请检查采集日志",{error:error instanceof Error?error.message.split("\n")[0]:"未知异常"}).catch(()=>{});
    throw error;
  } finally { await lock.close(); }
}

// 所有文件和锁均已处理；断开异常时不让残留 CDP 句柄拖住定时任务。
await new Promise<void>(resolve => process.stdout.write("", () => resolve()));
process.exit(process.exitCode || 0);
