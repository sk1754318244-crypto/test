import { mkdir, readFile, writeFile } from "node:fs/promises";
import { attachProductDetails } from "../src/product-details.ts";

const root = new URL("../", import.meta.url);
const report = await attachProductDetails(JSON.parse(await readFile(new URL("output/rankings/latest.json", root), "utf8")));
if (report.schema_version !== 1 || report.market !== "SG" || report.data_scope !== "seller_center_only" || !report.coverage?.official_boards_complete) {
  throw new Error("仅发布已完整采集的新加坡卖家中心榜单，请先检查本机最新报告。");
}
const reference = JSON.parse(await readFile(new URL("output/rankings/pricing-reference.json", root), "utf8"));
const output = new URL("site/", root);
await mkdir(output, { recursive: true });
await writeFile(new URL("report.json", output), JSON.stringify(report, null, 2) + "\n");
await writeFile(new URL("pricing-reference.json", output), JSON.stringify(reference, null, 2) + "\n");
console.log(`发布快照已准备好：${report.report_date}。运行 npm run build 预览，提交 site/ 后 Cloudflare 会重新部署。`);
