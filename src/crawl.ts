import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { csvCell, extractProduct, fields } from "./extract.ts";
import type { Field, Values } from "./extract.ts";
import { pageIssue } from "./page-state.ts";
import { openCollectorBrowser } from "./browser.ts";
import { readProductSummary } from "./product-page.ts";

const root = new URL("../", import.meta.url);
const currentOnly = process.argv.includes("--current");
const autoConfirm = process.argv.includes("--auto-confirm");
const lines = (await readFile(new URL("product-urls.txt", root), "utf8"))
  .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#"));
const urls = [...new Set(lines)];
function isTikTokUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === "https:" && !url.username && !url.password &&
      ["tiktok.com", "tiktokshop.com"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}
if (!currentOnly && !urls.length) {
  console.log("请先在 product-urls.txt 中每行添加一个商品链接，再运行 npm start。");
  process.exit(0);
}
if (!currentOnly && (urls.length > 20 || urls.some(url => !isTikTokUrl(url)))) {
  throw new Error("每次最多 20 个链接，仅支持 tiktok.com / tiktokshop.com 的 HTTPS 链接。");
}
const selectors: unknown = JSON.parse(await readFile(new URL("selectors.json", root), "utf8"));
if (!selectors || typeof selectors !== "object" || fields.some(key => typeof (selectors as Record<string, unknown>)[key] !== "string")) {
  throw new Error("selectors.json 的每个字段都必须是字符串；暂未配置请保留空字符串。");
}
const configured = selectors as Record<Field, string>;
if (!stdin.isTTY && !autoConfirm) throw new Error("非交互终端无法手动确认页面与配送地区；如需无人值守批量采集，请改用 npm run auto，或在确认链接清单安全后传入 --auto-confirm。");
await mkdir(new URL("output/", root), { recursive: true });
const runId = new Date().toISOString().replaceAll(/[:.]/g, "-");
const base = fileURLToPath(new URL(`output/products-${runId}`, root));
const records: Record<string, string>[] = [];
const columns = ["requested_url", "url", "page_title", "target_market", "market_verified", "name", "price", "currency", "sold", "rating", "shop", "collected_at", "status", "missing_fields", "error"];
async function save(): Promise<void> {
  await writeFile(`${base}.json`, JSON.stringify(records, null, 2), "utf8");
  await writeFile(`${base}.csv`, "\uFEFF" + [columns.map(csvCell).join(","), ...records.map(row => columns.map(key => csvCell(row[key])).join(","))].join("\r\n"), "utf8");
}
const connection = await openCollectorBrowser(currentOnly);
const terminal = autoConfirm ? null : createInterface({ input: stdin, output: stdout });
try {
  const page = connection.page;
  const targets = currentOnly ? [page.url()] : urls;
  console.log(connection.description + (autoConfirm ? "已启用 --auto-confirm：校验域名与异常页面后自动采集新加坡目标页。" : "请逐页检查新加坡配送地区。"));
  for (const [index, url] of targets.entries()) {
    const row: Record<string, string> = { requested_url: url, url, target_market: "SG", market_verified: "false", collected_at: new Date().toISOString(), status: "error", error: "" };
    let stop = false;
    try {
      console.log(`[${index + 1}/${targets.length}] ${currentOnly ? "已打开的商品页" : url}`);
      const response = currentOnly ? null : await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      row.url = page.url();
      row.page_title = await page.title();
      if (response && response.status() >= 400) {
        stop = [401, 403, 429].includes(response.status());
        throw new Error(`HTTP ${response.status()}${stop ? "，停止本批次" : ""}`);
      }
      const checkPage = async (): Promise<void> => {
        const issue = pageIssue(await page.locator("body").innerText());
        if (issue) {
          row.status = issue.status;
          stop = issue.status === "blocked";
          throw new Error(issue.message);
        }
      };
      await checkPage();
      const answer = terminal
        ? (await terminal.question("确认已显示目标商品、配送地区为新加坡，输入 sg 采集；s 跳过；q 退出。遇验证/访问限制请退出： ")).trim().toLowerCase()
        : "sg";
      if (answer === "q") break;
      if (answer !== "sg") { row.status = "skipped"; }
      else {
        if (!isTikTokUrl(page.url())) throw new Error("当前页面不在 TikTok 域名下。");
        row.url = page.url();
        row.page_title = await page.title();
        await checkPage();
        row.market_verified = autoConfirm ? "auto_confirmed_sg" : "user_confirmed";
        const visible: Partial<Values> = (await readProductSummary(page)).values;
        for (const key of fields) {
          if (!configured[key]) continue;
          const match = page.locator(configured[key]);
          const count = await match.count();
          if (count > 1) throw new Error(`选择器 ${key} 匹配 ${count} 个元素，请改为唯一定位。`);
          if (count === 1 && await match.isVisible()) visible[key] = await match.innerText();
        }
        const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
        const values = extractProduct(blocks, visible);
        Object.assign(row, values);
        row.collected_at = new Date().toISOString();
        row.missing_fields = fields.filter(key => !values[key]).join(";");
        row.status = !values.name || !values.price ? "needs_selectors" : row.missing_fields ? "partial" : "ok";
        console.log(`状态 ${row.status}；商品：${values.name || "未提取"}；价格：${values.price || "未提取"}；缺失：${row.missing_fields || "无"}`);
      }
    } catch (error) {
      row.error = error instanceof Error ? error.message : String(error);
      console.error(row.error);
    }
    records.push(row);
    await save();
    if (stop || page.isClosed()) break;
    if (index < targets.length - 1) await delay(3_000);
  }
} finally {
  terminal?.close();
  await connection.close();
}
console.log(records.length ? `已保存 ${records.length} 条处理记录：\n${base}.csv\n${base}.json` : "未采集或写入商品记录。");
