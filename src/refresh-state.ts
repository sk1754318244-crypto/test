import { writeFile, rename } from "node:fs/promises";
import type { DailySummary, RankingReport } from "./dashboard-data.ts";

export type RefreshState = {
  run_id: string; report_date: string; started_at: string; updated_at: string;
  phase: "collecting" | "analyzing" | "complete" | "partial" | "failed";
  step: string; source_generated_at?: string; ai_generated_at?: string; error?: string;
};
export async function writeRefreshState(output: URL, state: RefreshState) {
  const temporary=new URL("refresh-status.tmp",output);
  await writeFile(temporary,JSON.stringify(state,null,2),"utf8");
  await rename(temporary,new URL("refresh-status.json",output));
}
export function pendingSummary(report: RankingReport): DailySummary {
  return {status:"pending",provider:"ollama",model:process.env.OLLAMA_MODEL || "deepseek-r1:8b",generated_at:new Date().toISOString(),input_hash:"",text:"",report_date:report.report_date,source_generated_at:report.generated_at,market:report.market};
}
export function assertSummaryMatches(report: RankingReport) {
  const summary=report.daily_summary;
  if (summary && ["pending","deferred","ok"].includes(summary.status) && (summary.report_date!==report.report_date || summary.source_generated_at!==report.generated_at || summary.market!==undefined && summary.market!==report.market)) throw new Error("AI 总结与本次国家或数据快照不匹配，停止发布。");
}
