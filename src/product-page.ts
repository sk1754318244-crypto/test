import type { Page } from "playwright";
import { extractTikTokSummary } from "./extract.ts";

export function isExpectedSingaporeProduct(input: string, title: string, id: string): boolean {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || !/^\d+$/.test(id)) return false;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.at(-1) !== id) return false;
    if (url.hostname === "shop.tiktok.com" && segments[0] === "sg" && segments[1] === "pdp") return true;
    return ["www.tiktok.com", "tiktok.com"].includes(url.hostname) && url.pathname === `/view/product/${id}` && title.includes("Singapore");
  } catch { return false; }
}

export async function readProductSummary(page: Page) {
  const headings = page.locator("h1");
  if (await headings.count() !== 1 || !await headings.isVisible()) return { heading: "", text: "", values: {} };
  const heading = await headings.innerText();
  // 桌面页在正文前有同名面包屑和评价区；从真实 h1 的最近商家摘要容器读取。
  const text = await headings.evaluate(h1 => {
    let node = h1.parentElement;
    for (let depth = 0; node && node.tagName !== "BODY" && depth < 5; depth++, node = node.parentElement) {
      const text = node.innerText;
      if (text.length > 6000) break;
      if (/Sold by\s+/i.test(text)) return text;
    }
    return h1.parentElement?.innerText || "";
  });
  return { heading, text, values: extractTikTokSummary(text, heading) };
}
