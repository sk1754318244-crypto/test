import { setTimeout as delay } from "node:timers/promises";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import type { Page } from "playwright";
import { connectSunBrowser } from "./browser.ts";
import { pageIssue } from "./page-state.ts";
import { parseRankRow } from "./ranking-model.ts";
import { safeImageUrl } from "./product-details.ts";
import type { OfficialBoard, RankedProduct } from "./ranking-model.ts";
import { marketInfo,marketSource } from "./markets.ts";

export const rankSourceUrl = "https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region=SG";
// SunBrowser 控件可能持续轻微抖动；点击限定在明确定位的源站控件上，
// 避免稳定性等待，操作后仍校验市场、日期、复选状态、分页序号与总数。
const menuSelector = '[id^="rank-arco-cascader-popup-"]';

export function decodeProductQr(source: string): { id: string; url: string } | null {
  if (!source.startsWith("data:image/png;base64,") || source.length > 1_000_000) return null;
  const png = PNG.sync.read(Buffer.from(source.split(",")[1]!, "base64"));
  // 有些源站 PNG 带透明底或紧贴边缘；补白色静区后再识别。
  const border = 16, width = png.width + border * 2, height = png.height + border * 2;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const from = (y * png.width + x) * 4, to = ((y + border) * width + x + border) * 4;
    const alpha = png.data[from + 3]! / 255;
    for (let c = 0; c < 3; c++) pixels[to + c] = Math.round(png.data[from + c]! * alpha + 255 * (1 - alpha));
  }
  const result = jsQR.default(pixels, width, height);
  if (!result) return null;
  return productLinkFromQr(result.data);
}

export function productLinkFromQr(data: string): { id: string; url: string } | null {
  let text = data;
  try {
    const request = new URL(text).searchParams.get("requestParams");
    if (request) {
      const value = JSON.parse(request).product_id;
      const id = Array.isArray(value) && value.length === 1 ? value[0] : value;
      if (typeof id === "string" && /^\d{10,}$/.test(id)) return { id, url: `https://www.tiktok.com/view/product/${id}` };
    }
  } catch { /* 普通 HTTPS 商品链接继续按路径解析 */ }
  for (let i = 0; i < 3; i++) { try { const decoded = decodeURIComponent(text); if (decoded === text) break; text = decoded; } catch { break; } }
  const id = text.match(/(?:\/view\/product\/|\/product\/|(?:product_id|productId)["']?\s*[:=]\s*["']?)(\d{10,})/)?.[1];
  return id ? { id, url: `https://www.tiktok.com/view/product/${id}` } : null;
}

export async function openRankSource(market='SG') {
  const info=marketInfo(market),targetUrl=marketSource(market);
  const { browser } = await connectSunBrowser();
  const openedPages:Page[]=[];
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("SunBrowser 会话不可用。");
    const matches = context.pages().filter(p => p.url().startsWith("https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products"));
    const exact=matches.filter(p=>new URL(p.url()).searchParams.get('shop_region')===market);
    const owned = matches.length === 0;
    let page = exact.at(-1) ?? matches[0] ?? await context.newPage();
    if(owned)openedPages.push(page);
    // 隔夜标签可能被后台挂起或保留失效组件；每次任务重新加载源站页面。
    await page.bringToFront();
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }).waitFor({ timeout: 20_000 }).catch(() => { throw new Error("请在 SunBrowser 登录卖家中心并打开中文界面的 TikTok 热卖商品榜。"); });
    // 页标题会早于店铺市场异步出现，不能用一次即时 isVisible 判定地区失败。
    const selected=()=>page.getByText(info.english,{exact:true}).filter({visible:true}).first();
    let marketReady=await selected().waitFor({state:'visible',timeout:20000}).then(()=>true,()=>false);
    if(!marketReady){
      // shop_region 参数不能替代源站的店铺切换；使用已开通市场菜单，并接住源站打开的新标签。
      await page.getByRole('button').filter({hasText:/\b(Singapore|Malaysia|Vietnam|Thailand|Philippines)\b/}).first().click({timeout:5000});
      const popup=context.waitForEvent('page',{timeout:10000}).catch(()=>null);
      await page.getByText(info.english,{exact:true}).filter({visible:true}).last().click({timeout:5000});
      const next=await popup;
      if(next){page=next;openedPages.push(next);await page.waitForLoadState('domcontentloaded',{timeout:30000});}
      await page.keyboard.press('Escape');
      marketReady=await selected().waitFor({state:'visible',timeout:20000}).then(()=>true,()=>false);
    }
    if (new URL(page.url()).searchParams.get("shop_region") !== market || !marketReady) {
      throw new Error(`未确认卖家中心当前所选市场为${info.name}，停止采集。`);
    }
    await page.keyboard.press("Escape");
    await page.locator('[role="combobox"][data-tid="m4b_cascader"]:visible').waitFor({state:"visible",timeout:20_000}).catch(()=>{throw new Error("榜单筛选区未正常显示，请在 SunBrowser 检查页面或登录状态后重试。");});
    return { page, context, close: async () => {
      try { for(const opened of openedPages)if(!opened.isClosed())await opened.close(); } finally { await browser.close(); }
    } };
  } catch (e) { for(const opened of openedPages)await opened.close().catch(()=>{});await browser.close(); throw e; }
}

export class OfficialRankSource {
  page: Page;
  delayMs: number;
  categoryId: string | null = null;
  lastQrSrc = "";
  market:string|undefined;
  constructor(page: Page, delayMs = 3000,market?:string) { this.page = page; this.delayMs = Math.max(delayMs, 3000);this.market=market; }
  async assertMarket(){
    if(!this.market)return;
    const info=marketInfo(this.market);
    if(new URL(this.page.url()).searchParams.get('shop_region')!==info.code || !await this.page.getByText(info.english,{exact:true}).filter({visible:true}).first().isVisible())throw new Error(`页面国家发生变化，停止${info.name}采集，避免混入其他国家数据。`);
  }

  async ready() {
    await this.assertMarket();
    const started = Date.now();
    let previous = "", unchanged = 0;
    while (Date.now() - started < 30_000) {
      const body = await this.page.locator("body").innerText();
      const issue = pageIssue(body);
      if (issue) throw new Error(issue.message);
      const rows = await this.page.locator("tbody tr").evaluateAll(trs => trs.map(tr => Array.from(tr.querySelectorAll("td")).map(td => (td as HTMLElement).innerText)));
      const valid = rows.filter(cells => cells.length === 8);
      const signature = JSON.stringify(valid);
      unchanged = signature === previous ? unchanged + 1 : 0;
      previous = signature;
      if (Date.now() - started >= this.delayMs && unchanged >= 2 && (valid.length > 0 || /暂无搜索结果/.test(body) && Date.now() - started >= 6000)){await this.assertMarket();return valid;}
      await delay(500);
    }
    throw new Error("热卖榜没有在 30 秒内稳定加载，停止本次刷新。");
  }

  async range(days: number) {
    await this.page.getByPlaceholder("开始日期", { exact: true }).click({ force: true, timeout: 5000 });
    // 使用原生按钮的键盘激活，避免弹层移动时鼠标坐标落在旧位置。
    await this.page.getByRole("button", { name: `近 ${days} 天`, exact: true }).press("Enter", { timeout: 5000 });
    await this.page.waitForFunction(expected => {
      const start = (document.querySelector('input[placeholder="开始日期"]') as HTMLInputElement | null)?.value;
      const end = (document.querySelector('input[placeholder="结束日期"]') as HTMLInputElement | null)?.value;
      return !!start && !!end && (Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000 + 1 === expected;
    }, days, { timeout: 15000 });
    await this.ready();
    const dates = await this.dates();
    const span = (Date.parse(dates.end + "T00:00:00Z") - Date.parse(dates.start + "T00:00:00Z")) / 86400000 + 1;
    if (span !== days) throw new Error(`源站实际日期跨度为 ${span} 天，与 ${days} 天不符。`);
    return dates;
  }

  async dates() {
    return { start: await this.page.getByPlaceholder("开始日期", { exact: true }).inputValue(), end: await this.page.getByPlaceholder("结束日期", { exact: true }).inputValue() };
  }

  async pageSize() {
    const box = this.page.getByRole("combobox").filter({ hasText: /\d+\/页/ });
    if ((await box.innerText()).includes("50/页")) return;
    try {
      await box.click({ force: true, timeout: 5000 });
      const option = this.page.getByRole("option", { name: "50/页", exact: true });
      await option.waitFor({ state: "visible", timeout: 5000 });
      const labels = (await this.page.getByRole("option").allTextContents()).map(label=>label.trim());
      const current = labels.indexOf((await box.innerText()).trim()), target = labels.indexOf("50/页");
      if (current < 0 || target < current) throw new Error("未能确认分页选项顺序。");
      for (let index=current; index<target; index++) await box.press("ArrowDown", { timeout: 5000 });
      await box.press("Enter", { timeout: 5000 });
      await this.ready();
      if (!(await box.innerText()).includes("50/页")) throw new Error("每页数量尚未生效。");
    } catch {
      // 每页数量只是性能优化，失败时恢复页面，继续按实际分页读取。
      await this.page.keyboard.press("Escape");
      await this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }).click({ force: true, timeout: 5000 });
      await this.ready();
      console.warn("未能切换每页数量，沿用源站当前分页继续采集。");
    }
  }

  async categories(): Promise<{ id: string; name: string }[]> {
    await this.openCategoryMenu();
    const list = this.page.locator(menuSelector).locator('.rank-arco-cascader-list-column').first();
    await list.waitFor({ state: "visible" });
    const categories = await list.locator('[role="menuitem"]').evaluateAll(items => items.map(item => ({
      name: item.getAttribute("title") || "", id: (item.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.value || "",
    })).filter(item => item.id && item.name));
    await this.closeCategoryMenu();
    return categories;
  }

  async openCategoryMenu() {
    const box = this.page.locator('[role="combobox"][data-tid="m4b_cascader"]');
    if (await box.getAttribute("aria-expanded") !== "true") await box.click({ force: true, timeout: 5000 });
  }

  async closeCategoryMenu() {
    // 长类目菜单可能覆盖标题，强制点标题会误选另一类目；点击弹层外的 UTC 说明。
    await this.page.keyboard.press('Escape');
    await this.page.getByText('(UTC+0)',{exact:true}).click({timeout:5000});
    await this.page.waitForFunction(() => document.querySelector('[data-tid="m4b_cascader"]')?.getAttribute("aria-expanded") === "false", null, { timeout: 5000 });
  }

  async category(nextId: string | null) {
    if (nextId === this.categoryId) return;
    await this.openCategoryMenu();
    const menu = this.page.locator(menuSelector);
    if (this.categoryId) await menu.locator(`input[value="${this.categoryId}"]`).press("Space", { timeout: 5000 });
    if (nextId) {
      const input = menu.locator(`input[value="${nextId}"]`);
      await input.press("Space", { timeout: 5000 });
      if (!await input.isChecked()) throw new Error("源站类别复选框未选中，停止分类。");
    }
    await this.closeCategoryMenu();
    this.categoryId = nextId;
    await this.ready();
  }

  async resetCategory() {
    await this.openCategoryMenu();
    const checked = this.page.locator(menuSelector).locator('.rank-arco-cascader-list-column').first().locator('input[type="checkbox"]:checked');
    // 新会话不沿用人工设置的类别筛选，否则不能称为总榜。
    while (await checked.count()) await checked.first().press("Space", { timeout: 5000 });
    await this.closeCategoryMenu();
    this.categoryId = null;
    const threshold = this.page.getByPlaceholder("请填写数字", { exact: true });
    if (await threshold.count() && await threshold.inputValue()) { await threshold.fill(""); await threshold.blur(); }
    await this.ready();
  }

  async firstPage() {
    const first = this.page.locator('[aria-label="第 1 页"]');
    if (await first.count() && !(await first.getAttribute("class"))?.includes("item-active")) {
      await first.click({ force: true, timeout: 5000 }); await this.ready();
    }
  }

  async qr(index: number) {
    const row = this.page.locator("tbody tr").filter({ has: this.page.locator("td:nth-child(8)") }).nth(index);
    const scan = row.locator("td:nth-child(2) .arco-icon-scan");
    if (!await scan.count()) return null;
    await scan.click({ force: true, timeout: 5000 });
    const image = this.page.locator('img[alt="img-alt"]');
    await image.waitFor({ state: "visible", timeout: 5000 });
    // 图片可能先出现空值，等待实际二维码数据，不读取浏览器或账号凭据。
    await this.page.waitForFunction(previous => {
      const src = document.querySelector('img[alt="img-alt"]')?.getAttribute("src");
      return src?.startsWith("data:image/png;base64,") && src !== previous;
    }, this.lastQrSrc, { timeout: 5000 });
    await delay(350);
    const src = await image.getAttribute("src");
    this.lastQrSrc = src || "";
    await this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }).click({ force: true, timeout: 5000 });
    return src ? decodeProductQr(src) : null;
  }

  async rowImages():Promise<(string|null)[]> {
    const urls=await this.page.locator('tbody tr').evaluateAll(rows=>rows.filter(row=>row.querySelectorAll('td').length===8).map(row=>{
      const image=row.querySelector('td:nth-child(2) img') as HTMLImageElement|null;
      return image?.getAttribute('src') || image?.getAttribute('data-src') || image?.currentSrc || '';
    }));
    return urls.map(safeImageUrl);
  }

  async collect(limit: number, withQr: boolean, onPage?: (pageNumber: number, count: number) => void, knownLinks = new Map<string, {id: string; url: string}>()) {
    await this.firstPage();
    const products: RankedProduct[] = [];
    let expectedCount = 0;
    let qrAvailable = withQr;
    const seenPages = new Set<string>();
    for (let pageNumber = 1; pageNumber <= 100 && products.length < limit; pageNumber++) {
      const cells = await this.ready();
      const images = await this.rowImages();
      if (!cells.length) break;
      const signature = JSON.stringify(cells);
      if (seenPages.has(signature)) throw new Error("分页内容重复，未发布不完整的排行榜。");
      seenPages.add(signature);
      const paging = await this.page.locator('.rank-arco-pagination-total-text').innerText();
      const match = paging.match(/(\d+)\s*[-–]\s*(\d+)\s*\/\s*(\d+)/);
      if (!match) throw new Error("无法识别源站分页总数。");
      const offset = Number(match[1]) - 1;
      expectedCount = Math.min(limit, Number(match[3]));
      if (offset !== products.length) throw new Error("分页序号不连续，停止采集。");
      for (let index = 0; index < cells.length && products.length < limit; index++) {
        const product = parseRankRow(cells[index]!, offset + index + 1);
        product.image_url=images[index] || null;
        if (withQr) {
          try {
            const link = knownLinks.get(product.key) || (qrAvailable ? await this.qr(index) : null);
            if (link) { product.product_id = link.id; product.product_url = link.url; }
          } catch {
            // 二维码只补充稳定商品标识，不能拖住每一件商品的榜单字段读取。
            qrAvailable = false;
            console.warn("二维码交互暂不可用，本窗口继续读取榜单字段；缺失商品标识留空。");
            await this.page.keyboard.press("Escape");
            await this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }).click({ force: true, timeout: 5000 });
          }
        }
        products.push(product);
      }
      onPage?.(pageNumber, products.length);
      if (products.length >= expectedCount) break;
      const next = this.page.locator('[aria-label="下一个"]');
      if ((await next.getAttribute("class"))?.includes("disabled")) break;
      await next.click({ force: true, timeout: 5000 });
    }
    return { products, expectedCount, complete: products.length === expectedCount && expectedCount > 0 };
  }

  async board(days: number, limit: number, previous?: OfficialBoard, withQr=true): Promise<OfficialBoard> {
    await this.resetCategory();
    const totalTab=this.page.getByRole("tab", { name: "总榜", exact: true });
    await totalTab.click({ force: true, timeout: 5000 });
    if (await totalTab.getAttribute("aria-selected")!=="true") throw new Error("未确认源站已选中总榜，停止采集。");
    const dates = await this.range(days);
    await this.pageSize();
    const known = new Map<string, { id: string; url: string }>();
    if (previous?.qr_binding_version === 2 && previous.start_date === dates.start && previous.end_date === dates.end) {
      for (const p of previous.products) if (p.product_id && p.product_url && previous.products.filter(other => other.key === p.key).length === 1) known.set(p.key, { id: p.product_id, url: p.product_url });
    }
    const data = await this.collect(limit, withQr, (n, count) => console.log(`${days} 天官方榜：第 ${n} 页，已读取 ${count} 件。`), known);
    if (!data.complete) throw new Error(`${days} 天榜单只读到 ${data.products.length}/${data.expectedCount} 件。`);
    const ids = data.products.map(p => p.product_id).filter(Boolean);
    const duplicates = new Set(ids.filter((id, index) => ids.indexOf(id) !== index));
    for (const p of data.products) if (p.product_id && duplicates.has(p.product_id)) { p.product_id = null; p.product_url = null; }
    if (duplicates.size) console.log(`${days} 天榜：${duplicates.size} 组商品 ID 重复，关联已清空；不用于销量关联。`);
    return { period_days: days, start_date: dates.start, end_date: dates.end, source_timezone: "UTC", metric: "official_hot_products_order_with_gmv_ranges", products: data.products, expected_count: data.expectedCount, complete: data.complete, qr_binding_version: 2 };
  }

  async classify(board: OfficialBoard, categories: { id: string; name: string }[], matches = new Map<string, Set<string>>()) {
    for (const category of categories) {
      await this.category(category.id);
      const data = await this.collect(200, false);
      for (const p of data.products) {
        const names = matches.get(p.key) || new Set<string>(); names.add(category.name); matches.set(p.key, names);
      }
      console.log(`${board.period_days} 天类别核对：${category.name}，${data.products.length} 件候选。`);
    }
    for (const p of board.products) {
      const names = matches.get(p.key);
      p.category = names?.size === 1 ? [...names][0]! : null;
    }
    await this.category(null);
    return matches;
  }
}
