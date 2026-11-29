import { atomicJson } from "./atomic-file.ts";
import type { DailySummary, RankingReport } from "./dashboard-data.ts";

export type RefreshState = {
  run_id: string; report_date: string; started_at: string; updated_at: string;
  phase: "collecting" | "analyzing" | "complete" | "partial" | "failed";
  step: string; source_generated_at?: string; ai_generated_at?: string; error?: string;
};
export function writeRefreshState(output: URL, state: RefreshState) {
  return atomicJson(new URL("refresh-status.json",output),state);
}
export function pendingSummary(report: RankingReport): DailySummary {
  return {status:"pending",provider:"ollama",model:process.env.OLLAMA_MODEL || "deepseek-r1:8b",generated_at:new Date().toISOString(),input_hash:"",text:"",report_date:report.report_date,source_generated_at:report.generated_at,market:report.market};
}
export function reusableSummary(report: Pick<RankingReport, "market" | "report_date" | "generated_at" | "daily_summary">): DailySummary | undefined {
  const summary = report.daily_summary;
  if (!summary || summary.status !== "ok" || !summary.text.trim()) return undefined;
  if (summary.report_date !== report.report_date || summary.source_generated_at !== report.generated_at) return undefined;
  if (summary.market !== undefined && summary.market !== report.market) return undefined;
  return summary;
}
export function assertSummaryMatches(report: RankingReport) {
  const summary=report.daily_summary;
  if (summary && ["pending","deferred","ok"].includes(summary.status) && (summary.report_date!==report.report_date || summary.source_generated_at!==report.generated_at || summary.market!==undefined && summary.market!==report.market)) throw new Error("AI 总结与本次国家或数据快照不匹配，停止发布。");
}
