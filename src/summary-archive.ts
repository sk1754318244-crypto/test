import { mkdir, writeFile } from "node:fs/promises";
import type { RankingReport } from "./dashboard-data.ts";
import {marketInfo} from './markets.ts';

export function summaryMarkdown(report: RankingReport) {
  const summary=report.daily_summary;
  const deferred=report.data_scope==="seller_center_only" ? "本次总榜已保存，AI 日报待生成。" : "本批详情已保存，待人工补读结束后生成对应的最终总结。";
  return `# ${report.report_date} ${marketInfo(report.market).name}每日数据总结\n\n数据采集完成时间：${report.generated_at}\n\n${summary?.status === "ok" ? summary.text : summary?.status==="deferred" ? deferred : summary?.status==="pending" ? "本次采集已完成，AI 正在生成这份数据的总结。" : "AI 总结尚不可用：" + (summary?.error || summary?.status || "未生成")}\n\n范围：官方 Top200 样本；GMV 为源站 $ 区间，非全站市场份额或期间销量。\n`;
}
// 分析结果另存，不覆盖原始采集存档。每日任务与手动重建共用此输出。
export async function archiveSummary(output: URL, report: RankingReport, html: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(report.report_date)) throw new Error("报告日期格式无效");
  const dir=new URL(`analyses/${report.report_date}/`,output);
  await mkdir(dir,{recursive:true});
  const markdown=summaryMarkdown(report);
  await writeFile(new URL("summary.md",dir),markdown,"utf8");
  await writeFile(new URL("summary.json",dir),JSON.stringify({market:report.market,report_date:report.report_date,source_generated_at:report.generated_at,summary:report.daily_summary},null,2),"utf8");
  await writeFile(new URL("dashboard.html",dir),html,"utf8");
  return markdown;
}
