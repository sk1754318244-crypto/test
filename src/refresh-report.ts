import { attachProductDetails } from "./product-details.ts";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { atomicJson,atomicWrite } from "./atomic-file.ts";
import type { RankingReport } from "./dashboard-data.ts";
import { versionedReportPage } from "./ranking-report.ts";
import { archiveSummary, summaryMarkdown } from "./summary-archive.ts";
import { assertSummaryMatches } from "./refresh-state.ts";
import { MARKETS, marketOutput } from "./markets.ts";
import { acquireReportLocks } from "./report-lock.ts";

async function writeReportFiles(directory: URL, filename: string, json: string, html: string) {
  await atomicWrite(new URL(filename + ".json", directory), json);
  await atomicWrite(new URL(filename + ".html", directory), html);
}

async function writeLatestPage(output:URL,report:RankingReport,page:ReturnType<typeof versionedReportPage>){
  await atomicWrite(new URL("latest.html",output),page.html);
  await atomicJson(new URL("version.json",output),{schema_version:1,market:report.market,source_generated_at:report.generated_at,content_id:page.contentId});
}

export async function saveLatestReport(output: URL, report: RankingReport) {
  const page=versionedReportPage(report);
  await atomicWrite(new URL("latest.json",output),JSON.stringify(report,null,2));
  await writeLatestPage(output,report,page);
  return page.html;
}

export async function refreshReferencePages(options?: Parameters<typeof versionedReportPage>[1]) {
  const lock = await acquireReportLocks(MARKETS.map(market => market.code));
  try {
    for (const market of MARKETS) {
      const output = marketOutput(market.code);
      let report: RankingReport;
      try { report = JSON.parse(await readFile(new URL("latest.json", output), "utf8")); }
      catch { continue; }
      if (report.market !== market.code) throw new Error("报告国家不匹配，停止重建页面。");
      await writeLatestPage(output,report,versionedReportPage(report,options));
    }
  } finally {
    await lock.close();
  }
}

// 发布新数据时先清除旧 AI，生成完成后再发布与同一快照绑定的新总结。
export async function saveRefreshReport(report: RankingReport, runDir: URL, output: URL, publish: boolean) {
  report=await attachProductDetails(report);
  assertSummaryMatches(report);
  const json=JSON.stringify(report,null,2),page=versionedReportPage(report),html=page.html;
  await writeReportFiles(runDir,"report",json,html);
  await writeFile(new URL("daily-summary.md",runDir),summaryMarkdown(report),"utf8");
  if (!publish) return;
  await atomicWrite(new URL("latest.json",output),json);
  await writeLatestPage(output,report,page);
  await writeFile(new URL("latest-summary.md",output),await archiveSummary(output,report,html),"utf8");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await refreshReferencePages();
  console.log("已刷新本机五国离线网页（output/rankings/**/latest.html）。");
}
