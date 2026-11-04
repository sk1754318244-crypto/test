import { attachProductDetails } from "./product-details.ts";
import { writeFile, rename } from "node:fs/promises";
import type { RankingReport } from "./dashboard-data.ts";
import { reportHtml } from "./ranking-report.ts";
import { archiveSummary, summaryMarkdown } from "./summary-archive.ts";
import { assertSummaryMatches } from "./refresh-state.ts";

// 发布新数据时先清除旧 AI，生成完成后再发布与同一快照绑定的新总结。
export async function saveRefreshReport(report: RankingReport, runDir: URL, output: URL, publish: boolean) {
  report=await attachProductDetails(report);
  assertSummaryMatches(report);
  const json=JSON.stringify(report,null,2),html=reportHtml(report);
  await writeFile(new URL("report.tmp",runDir),json,"utf8");
  await rename(new URL("report.tmp",runDir),new URL("report.json",runDir));
  await writeFile(new URL("report.html",runDir),html,"utf8");
  await writeFile(new URL("daily-summary.md",runDir),summaryMarkdown(report),"utf8");
  if (!publish) return;
  await writeFile(new URL("latest.tmp",output),json,"utf8");
  await rename(new URL("latest.tmp",output),new URL("latest.json",output));
  await writeFile(new URL("latest-html.tmp",output),html,"utf8");
  await rename(new URL("latest-html.tmp",output),new URL("latest.html",output));
  await writeFile(new URL("latest-summary.md",output),await archiveSummary(output,report,html),"utf8");
}
