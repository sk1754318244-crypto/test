import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, Page } from "playwright";
import { isExpectedSingaporeProduct, readProductSummary } from "./product-page.ts";
import { parseQuantity } from "./ranking-model.ts";
import type { SoldObservation } from "./ranking-model.ts";
import { pageIssue } from "./page-state.ts";

export async function withTimeout<T>(operation: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })]);
  } finally { if (timer) clearTimeout(timer); }
}

type Candidate = { product_id: string | null; name: string };
export async function collectSales(context: BrowserContext, candidates: Candidate[], options: {
  delayMs: number; existing?: Map<string, SoldObservation>;
  checkpoint: (observations: SoldObservation[]) => Promise<void>;
}) {
  const observations: SoldObservation[] = [];
  const warnings: string[] = [];
  let page: Page | undefined;
  let requestsOnPage = 0, errorsInRow = 0;
  let stopped = false, preservePage = false;
  const closePage = async () => {
    if (!page || page.isClosed()) return true;
    try { await withTimeout(page.close(), 5000, "详情标签关闭超时"); return true; }
    catch { warnings.push("详情标签清理超时，已停止本轮后续请求并保留已保存数据。"); return false; }
  };
  try {
    for (const [index, product] of candidates.entries()) {
      const saved = options.existing?.get(product.product_id!);
      if (saved) { observations.push(saved); continue; }
      const observation: SoldObservation = { product_id: product.product_id!, observed_at: new Date().toISOString(), sold_text: "", count: null, approximate: false, status: "not_attempted" };
      if (stopped) { observations.push(observation); continue; }
      if (page?.isClosed()) { warnings.push("采集详情标签已关闭，本次停止并保留检查点。"); stopped = true; observations.push(observation); continue; }
      if (page && requestsOnPage >= 20) {
        if (!await closePage()) { stopped = true; observations.push(observation); continue; }
        page = undefined; requestsOnPage = 0;
      }
      if (!page) page = await context.newPage();
      const requestStarted = Date.now();
      try {
        // 使用已验证的新加坡 PDP 入口，避免跨域跳转链持续影响同一个标签。
        const response = await page.goto(`https://shop.tiktok.com/sg/pdp/${product.product_id}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
        requestsOnPage++;
        await delay(Math.max(0, Math.max(3000, options.delayMs) - (Date.now() - requestStarted)));
        if (response && [401, 403, 429].includes(response.status())) {
          observation.status = "blocked"; stopped = true; preservePage = true;
          observation.error=`HTTP ${response.status()}：${response.status()===429?"源站限流":"验证或访问受限"}，已停止本批详情请求。`;
        }
        else {
          const title = await page.title();
          const issue = pageIssue(await page.locator("body").innerText());
          if (/^Security Check$/i.test(title) || issue?.status === "blocked") { observation.status = "blocked"; observation.error=issue?.message || "页面要求完成安全验证，已停止本批详情请求。"; stopped = true; preservePage = true; }
          else if (issue) observation.status = issue.status;
          else if (!isExpectedSingaporeProduct(page.url(), title, product.product_id!)) observation.status = "unavailable";
          else {
            await page.locator("h1").waitFor({ state: "visible", timeout: 10_000 });
            const summary = await readProductSummary(page);
            const normalize = (value: string) => value.trim().replaceAll(/\s+/g, " ").toLowerCase();
            if (normalize(summary.heading) !== normalize(product.name)) observation.status = "identity_mismatch";
            else {
              observation.sold_text = summary.values.sold || "";
              const quantity = parseQuantity(observation.sold_text);
              observation.count = quantity.value; observation.approximate = quantity.approximate;
              observation.status = quantity.value === null ? "missing" : "ok";
            }
          }
        }
        errorsInRow = 0;
      } catch (error) {
        observation.status = "error";
        observation.error = (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 400);
        errorsInRow++;
        if (errorsInRow >= 3 || !context.browser()?.isConnected()) { stopped = true; warnings.push("连续读取异常或浏览器连接中断，停止后续请求；可从检查点继续。"); }
        else {
          if (!await closePage()) stopped = true;
          page = undefined; requestsOnPage = 0;
        }
      }
      observation.observed_at = new Date().toISOString();
      observations.push(observation);
      await options.checkpoint(observations);
      console.log(`累计销量 ${index + 1}/${candidates.length}：${product.name.slice(0, 45)} — ${observation.status}${observation.sold_text ? " / " + observation.sold_text : ""}${observation.error ? " / " + observation.error : ""}`);
    }
  } finally {
    // 先保存，再清理；即使 CDP 关闭卡住也不会丢失已采集的数值。
    await options.checkpoint(observations);
    if (!preservePage) await closePage();
    else warnings.push("商品详情需要人工验证，已保留验证标签；完成后可继续未完成批次。");
  }
  return { observations, warnings };
}
