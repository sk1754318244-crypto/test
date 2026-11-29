import { attachProductDetails } from "./product-details.ts";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dashboardData, latestAttempt, loadHistory } from "./dashboard-data.ts";
import type { RankingReport } from "./dashboard-data.ts";
import { generateSummary } from "./daily-summary.ts";
import { saveLatestReport } from "./refresh-report.ts";
import { acquireReportLocks } from "./report-lock.ts";
import { archiveSummary } from "./summary-archive.ts";
import { writeRefreshState, pendingSummary } from "./refresh-state.ts";
import type { RefreshState } from "./refresh-state.ts";
import { sellerOnlyReport } from "./seller-scope.ts";
import {marketFromArgs,marketOutput} from './markets.ts';

// 与采集共享锁，避免重建大盘与每日写入互相覆盖。
const market=marketFromArgs(),output=marketOutput(market);
const lock = await acquireReportLocks([market]);
try {
  const input=JSON.parse(await readFile(new URL("latest.json",output),"utf8")) as RankingReport;
  if(input.market!==market)throw new Error('报告国家不匹配，停止分析。');
  const expected=process.argv.find(arg=>arg.startsWith('--expected-source='))?.slice('--expected-source='.length);
  if(expected&&input.generated_at!==expected)throw new Error('采集后的快照已被更新，停止旧任务分析，避免覆盖新数据。');
  const config=JSON.parse(await readFile(new URL("../ranking.config.json",import.meta.url),"utf8"));
  let report=await attachProductDetails(config.dataSource==="seller_center_only"?sellerOnlyReport(input):input);
  report.dashboard = dashboardData(report,await loadHistory(output,report.report_date),await latestAttempt(output));
  if (!process.argv.includes("--no-ai")) {
    if (process.argv.includes("--force-ai") || report.daily_summary?.status!=="ok") {
      report.daily_summary=pendingSummary(report);
      await saveLatestReport(output,report);
      try {
        const state=JSON.parse(await readFile(new URL("refresh-status.json",output),"utf8")) as RefreshState;
        await writeRefreshState(output,{...state,report_date:report.report_date,source_generated_at:report.generated_at,phase:"analyzing",step:report.data_scope==="seller_center_only"?"仅使用指定卖家中心榜单生成 AI 总结":"正在重新生成当前快照的 AI 总结",updated_at:new Date().toISOString(),error:undefined});
      } catch {/* 无任务状态时只生成报告 */}
    }
    report.daily_summary = await generateSummary(report,{force:process.argv.includes("--force-ai")});
  }
  const html=await saveLatestReport(output,report);
  const summary = report.daily_summary;
  await writeFile(new URL("latest-summary.md",output),await archiveSummary(output,report,html),"utf8");
  if (summary && (!process.argv.includes("--no-ai") || summary.status==="ok")) {
    try {
      const state=JSON.parse(await readFile(new URL("refresh-status.json",output),"utf8")) as RefreshState;
      // 只更新这份数据所属任务的 AI 状态；分析旧快照不能清除今天采集失败的提示。
      if (state.report_date===report.report_date && state.source_generated_at===report.generated_at) {
        const complete=summary.status==="ok" && report.status==="complete";
        await writeRefreshState(output,{...state,phase:complete?"complete":"partial",step:summary.status==="ok"?(complete?"数据与对应的 AI 总结已全部更新":report.data_scope==="seller_center_only"?"卖家中心榜单与对应 AI 总结已更新，少量类目或条目标识缺失":"官方榜与对应的 AI 总结已更新，部分详情或类目缺失，见报告覆盖情况"):"数据已更新，AI 总结未完成",updated_at:new Date().toISOString(),ai_generated_at:summary.generated_at,error:summary.status==="ok"?undefined:summary.error});
      }
    } catch { /* 尚无每日任务状态时只重建报告 */ }
  }
  console.log("大盘："+fileURLToPath(new URL("latest.html",output)));
  if (summary?.status === "ok") console.log("AI 总结已生成并保存。");
  if (!process.argv.includes("--no-ai") && summary?.status==="unavailable") process.exitCode=2;
} finally { await lock.close(); }
