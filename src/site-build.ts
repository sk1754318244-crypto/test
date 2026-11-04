import { mkdir, readFile, writeFile } from "node:fs/promises";
import { reportHtml } from "./ranking-report.ts";
import { stripTypeScriptTypes } from "node:module";

// Cloudflare builds only the committed snapshot; no browser sessions or local AI needed.
const root = new URL("../", import.meta.url);
const report = JSON.parse(await readFile(new URL("site/report.json", root), "utf8"));
if (report.schema_version !== 1 || report.market !== "SG" || !report.boards?.length) {
  throw new Error("线上数据快照无效；请在本机运行 npm run site:prepare 后提交。");
}
const pricingReference = JSON.parse(await readFile(new URL("site/pricing-reference.json", root), "utf8"));
const html = reportHtml(report, { staticSite: true, pricingReference });
const output = new URL("dist/", root);
await mkdir(output, { recursive: true });
await writeFile(new URL("index.html", output), html);
await writeFile(new URL("latest.html", output), html);
await writeFile(new URL("login.html",output),await readFile(new URL("src/login.html",root),"utf8"));
await writeFile(new URL("_worker.js",output),stripTypeScriptTypes(await readFile(new URL("src/auth-worker.ts",root),"utf8")));
await writeFile(new URL("_routes.json",output),JSON.stringify({version:1,include:["/*"],exclude:[]}));
await writeFile(new URL("_headers", output), "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/index.html\n  Cache-Control: no-cache\n/latest.html\n  Cache-Control: no-cache\n");
console.log(`静态网站已生成：dist/；数据采集日 ${report.report_date}`);
