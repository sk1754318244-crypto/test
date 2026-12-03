import { setTimeout as delay } from "node:timers/promises";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import type { BrowserContext,Page,Locator } from "playwright";
import { connectSunBrowser, resolveSunBrowserProfile, usesPinnedSunBrowser, type ActiveProfile } from "./browser.ts";
import { acquireReportLocks } from "./report-lock.ts";
import { pageIssue } from "./page-state.ts";
import { parseRankRow } from "./ranking-model.ts";
import { safeImageUrl } from "./product-details.ts";
import type { OfficialBoard, RankedProduct } from "./ranking-model.ts";
import { marketInfo,marketSource } from "./markets.ts";

export const rankSourceUrl = "https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region=SG";
// SunBrowser 控件可能持续轻微抖动；点击限定在明确定位的源站控件上，
// 避免稳定性等待，操作后仍校验市场、日期、复选状态、分页序号与总数。
const menuSelector = '[id^="rank-arco-cascader-popup-"]';

// 在控件所属页面派发点击，不争抢同一浏览器窗口的鼠标/键盘焦点。
// 点击后仍由各操作校验选中值、日期、类别及分页结果。
const tablePath='/api/v1/pop/product_growth/top_selling/product/overall';
function isTableUrl(url:string){try{return new URL(url).pathname===tablePath;}catch{return false;}}
const tableLoads=new WeakMap<Page,Set<unknown>>();
const tableRevisions=new WeakMap<Page,number>();
const tablePayloadIds=new WeakMap<Page,Map<string,string|null>>();
const tablePayloadRows=new WeakMap<Page,{id:string;name:string;shop:string}[]>();
const tableSkipPayloadIndex=new WeakSet<Page>();
const nonProductBranch=/^(?:shop|seller|store|merchant|creator|category|brand)(?:_info|Info)?$/i;
const productBranch=/^(?:product|product_info|productInfo|item|item_info|itemInfo|goods|goods_info|goodsInfo)$/i;
function normIdentityPart(value:string){return value.replaceAll(/[\u200B-\u200D\uFEFF]/g,'').trim().replaceAll(/\s+/g,' ').toLowerCase();}
function resetTablePayloadCache(page:Page){
  tablePayloadIds.get(page)?.clear();
  tablePayloadRows.delete(page);
}
function firstNonEmptyString(...values:unknown[]){
  for(const value of values)if(typeof value==='string'&&value.trim())return value.trim();
  return '';
}
function extractShopName(record:Record<string,unknown>):string{
  const direct=firstNonEmptyString(
    record.shop_name,record.shopName,record.seller_name,record.sellerName,
    record.store_name,record.storeName,record.merchant_name,record.merchantName,
    typeof record.shop==='string'?record.shop:undefined,
    typeof record.seller==='string'?record.seller:undefined
  );
  if(direct)return direct;
  for(const key of ['shop','shop_info','shopInfo','seller','seller_info','sellerInfo','store','store_info','storeInfo','merchant','merchant_info','merchantInfo']){
    const sub=record[key];
    if(!sub||typeof sub!=='object'||Array.isArray(sub))continue;
    const obj=sub as Record<string,unknown>;
    const nested=firstNonEmptyString(
      obj.shop_name,obj.shopName,obj.seller_name,obj.sellerName,
      obj.store_name,obj.storeName,obj.merchant_name,obj.merchantName,
      obj.name,obj.title
    );
    if(nested)return nested;
  }
  return '';
}
export function parseLargeIdJson(raw:string):unknown{
  const safe=raw.replace(/(["']?(?:product_id|productId|item_id|itemId|spu_id|spuId|goods_id|goodsId|id)["']?\s*:\s*)(\d{15,})\b/g,'$1"$2"');
  return JSON.parse(safe);
}
export function extractSellerTableRows(payload:unknown):{id:string;name:string;shop:string}[]{
  const rows:{id:string;name:string;shop:string}[]=[];
  const asRecord=(v:unknown)=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
  const visit=(node:unknown,depth=0,inheritedShop='',parentKey='')=>{
    if(!node||typeof node!=='object'||depth>6)return;
    if(Array.isArray(node)){for(const item of node)visit(item,depth+1,inheritedShop,parentKey);return;}
    const record=node as Record<string,unknown>;
    const currentShop=extractShopName(record)||inheritedShop;
    const nestedProduct=asRecord(record.product)??asRecord(record.product_info)??asRecord(record.productInfo)??asRecord(record.item)??asRecord(record.item_info)??asRecord(record.itemInfo)??asRecord(record.goods);
    const hasExplicitProductName=typeof(record.product_name??record.productName??record.item_name??record.itemName??record.goods_name??record.goodsName)==='string';
    const rawId=record.product_id??record.productId??record.item_id??record.itemId??record.spu_id??record.spuId??record.goods_id??record.goodsId
      ??nestedProduct?.product_id??nestedProduct?.productId??nestedProduct?.item_id??nestedProduct?.itemId??nestedProduct?.spu_id??nestedProduct?.spuId??nestedProduct?.goods_id??nestedProduct?.goodsId??nestedProduct?.id
      ??(hasExplicitProductName||productBranch.test(parentKey)?record.id:undefined);
    const idStr=typeof rawId==='string'||typeof rawId==='number'?String(rawId).trim():'';
    const rawName=record.name??record.title??record.product_name??record.productName??record.item_name??record.itemName??record.goods_name??record.goodsName
      ??nestedProduct?.name??nestedProduct?.title??nestedProduct?.product_name??nestedProduct?.productName??nestedProduct?.item_name??nestedProduct?.itemName;
    if(/^\d{10,}$/.test(idStr)&&typeof rawName==='string'&&rawName.trim()){
      rows.push({id:idStr,name:rawName.trim(),shop:currentShop});
      return;
    }
    for(const [key,value] of Object.entries(record)){
      if(nonProductBranch.test(key))continue;
      visit(value,depth+1,currentShop,key);
    }
  };
  visit(payload);
  return rows;
}
export function extractSellerTableProductIds(payload:unknown):Map<string,string>{
  const resolved=new Map<string,string|null>();
  const nameUnique=new Map<string,string|null>();
  const remember=(map:Map<string,string|null>,key:string,id:string)=>{
    if(!key)return;
    const prev=map.get(key);
    if(prev===undefined)map.set(key,id);
    else if(prev!==id)map.set(key,null);
  };
  for(const row of extractSellerTableRows(payload)){
    const name=normIdentityPart(row.name);
    remember(nameUnique,name,row.id);
    if(row.shop)remember(resolved,`${name}\0${normIdentityPart(row.shop)}`,row.id);
  }
  const final=new Map<string,string>();
  for(const [k,v] of resolved)if(v)final.set(k,v);
  for(const [k,v] of nameUnique)if(v)final.set(`name:${k}`,v);
  return final;
}
function watchTable(page:Page){
  let pending=tableLoads.get(page);if(pending)return pending;
  pending=new Set();tableLoads.set(page,pending);
  const ids=new Map<string,string|null>();
  tablePayloadIds.set(page,ids);
  page.on('request',request=>{if(isTableUrl(request.url())){pending!.add(request);tableRevisions.set(page,(tableRevisions.get(page)||0)+1);}});
  page.on('requestfinished',request=>pending!.delete(request));
  page.on('requestfailed',request=>pending!.delete(request));
  page.on('response',response=>{
    if(!isTableUrl(response.url())||!response.ok()||typeof (response as {text?:unknown}).text!=='function')return;
    const task=Promise.resolve().then(async()=>{
      const raw=await response.text();
      if(!raw||tableSkipPayloadIndex.has(page))return;
      const parsed=parseLargeIdJson(raw);
      tablePayloadRows.set(page,extractSellerTableRows(parsed));
      const found=extractSellerTableProductIds(parsed);
      for(const [k,v] of found){
        const prev=ids.get(k);
        if(prev===undefined)ids.set(k,v);
        else if(prev!==v)ids.set(k,null);
      }
    }).catch(()=>{}).finally(()=>{pending!.delete(task);});
    pending!.add(task);
  });
  return pending;
}
async function clickControl(control:Locator){
 const target=control as Locator&{evaluate?:Function;click?:Function};
 if(typeof target.evaluate==='function')await control.evaluate(node=>(node as HTMLElement).click(),undefined,{timeout:5000});
 else await control.click({force:true,timeout:5000});
}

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

// 源站缓存键缺少市场后缀（undefined），会让五国标签共享类目选择。
// 只隔离这个 UI 偏好键；保留登录、鉴权和其余站点存储的原始行为。
export function isolateRankCategoryStorage(market:string){
  if(!['SG','MY','VN','TH','PH'].includes(market)||new URL(location.href).searchParams.get('shop_region')!==market)return;
  const marker='__yuanqingCategoryStorage';
  if(Object.hasOwn(window,marker))return;
  Object.defineProperty(window,marker,{value:true});
  const original='pop_product_rank_cascader_value_undefined',isolated='pop_product_rank_cascader_value_yuanqing_'+market;
  const storage=window.localStorage,proto=Storage.prototype;
  for(const method of ['getItem','setItem','removeItem'] as const){
    const native=proto[method];
    Object.defineProperty(proto,method,{configurable:true,writable:true,value:function(this:Storage,key:string,...args:string[]){
      return Reflect.apply(native,this,[this===storage&&String(key)===original?isolated:key,...args]);
    }});
  }
}

function isRankTab(tab:Pick<Page,'url'>,market:string){
  const expected=new URL(marketSource(market));
  try{
    const actual=new URL(tab.url());
    return actual.origin===expected.origin&&actual.pathname===expected.pathname&&actual.searchParams.get('shop_region')===market;
  }catch{return false;}
}

export async function refreshRankPage(page:Pick<Page,'url'|'reload'>,market:string){
  if(!isRankTab(page,market))throw new Error('当前标签不是对应国家的官方榜单，停止刷新。');
  await page.reload({waitUntil:'domcontentloaded',timeout:45000});
}

export async function openCountryRankTab(context:Pick<BrowserContext,'pages'|'newPage'>,market:string,openMissing:boolean){
  const info=marketInfo(market);
  const matches=context.pages().filter(page=>isRankTab(page,market));
  const existing=matches.at(-1);
  if(existing)return {page:existing,matchingTabs:matches.length,opened:false};
  if(!openMissing)throw new Error(`未找到${info.name}的官方榜单标签，请检查启动时的页面状态。`);

  const page=await context.newPage();
  try{
    await page.addInitScript(isolateRankCategoryStorage,market);
    const response=await page.goto(marketSource(market),{waitUntil:'domcontentloaded',timeout:45000});
    if(!isRankTab(page,market))throw new Error(`${info.name}榜单已跳转，请在 SunBrowser 检查卖家中心登录状态。`);
    if(response&&!response.ok())throw new Error(`${info.name}榜单返回 HTTP ${response.status()}，请检查源站访问状态。`);
    return {page,matchingTabs:1,opened:true};
  }catch(error){
    if(!page.isClosed()&&['about:blank','chrome-error://chromewebdata/'].includes(page.url()))await page.close().catch(()=>{});
    throw error;
  }
}

export async function openRankSource(market='SG') {
  const info=marketInfo(market);
  const { browser } = await connectSunBrowser();
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("SunBrowser 会话不可用。");
    const {page,opened,matchingTabs}=await openCountryRankTab(context,market,true);
    // 隔夜标签可能被后台挂起或保留失效组件；每次任务重新加载源站页面。
    console.log(`${info.name}：${opened?'已补开并加载榜单标签':'采集前刷新固定榜单标签'}${matchingTabs>1?'（使用最后打开的同国标签）':''}。`);
    watchTable(page);
    if(!opened){
      await page.addInitScript(isolateRankCategoryStorage,market);
      await refreshRankPage(page,market);
    }
    await page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }).waitFor({ timeout: 60_000 }).catch(() => { throw new Error("卖家中心榜单标题加载超时，请检查源站页面或登录状态后重试。"); });
    // 页标题会早于店铺市场异步出现，不能用一次即时 isVisible 判定地区失败。
    const selected=()=>page.getByText(info.english,{exact:true}).filter({visible:true}).first();
    const marketReady=await selected().waitFor({state:'visible',timeout:20000}).then(()=>true,()=>false);
    if (new URL(page.url()).searchParams.get("shop_region") !== market || !marketReady) {
      throw new Error(`未确认卖家中心当前所选市场为${info.name}，停止采集。`);
    }
    await page.locator('[role="combobox"][data-tid="m4b_cascader"]:visible').waitFor({state:"visible",timeout:20_000}).catch(()=>{throw new Error("榜单筛选区未正常显示，请在 SunBrowser 检查页面或登录状态后重试。");});
    return { page, context, close: () => browser.close() };
  } catch (e) { await browser.close(); throw e; }
}

export async function inspectSharedRankTabs(markets:string[],profile:ActiveProfile,refresh:boolean,options:{concurrency?:number;timeoutMs?:number;context?:BrowserContext;delayMs?:number}={}){
 const connection=options.context?null:await connectSunBrowser(profile);
 try{
  const context=options.context||connection!.browser.contexts()[0];
  if(!context)throw new Error('SunBrowser 会话不可用。');
  const timeoutMs=options.timeoutMs??45_000,tabDelayMs=options.delayMs??3000;
  const workerCount=Math.min(markets.length||1,Math.max(1,options.concurrency??(refresh?1:markets.length)));
  const results:({market:string;ready:boolean;refreshed?:boolean;opened?:boolean;matchingTabs?:number;error?:string})[]=new Array(markets.length);
  let cursor=0;
  await Promise.all(Array.from({length:workerCount},async()=>{
   while(cursor<markets.length){
    const index=cursor++,market=markets[index]!;
    try{
     const {page,opened,matchingTabs}=await openCountryRankTab(context,market,true);
     const source=new OfficialRankSource(page,tabDelayMs,market);
     if(refresh&&!opened){
      await page.addInitScript(isolateRankCategoryStorage,market);
      await refreshRankPage(page,market);
     }
     if(refresh||opened){
      await page.getByRole('heading',{name:'TikTok 热卖商品榜',exact:true}).waitFor({timeout:timeoutMs});
      await page.getByText(marketInfo(market).english,{exact:true}).filter({visible:true}).first().waitFor({timeout:timeoutMs});
     }
     if(refresh)await source.ready();
     else await source.assertMarket();
     results[index]={market,ready:true,refreshed:refresh,opened,matchingTabs};
    }catch(error){results[index]={market,ready:false,error:(error as Error).message.split('\n')[0]};}
   }
  }));
  // 等五页都完成刷新后再复核，捕获共用登录状态导致的跨标签国家变化。
  for(const result of results.filter(r=>r.ready)){
   try{
    const {page}=await openCountryRankTab(context,result.market,false);
    await new OfficialRankSource(page,3000,result.market).assertMarket();
   }catch(error){result.ready=false;Object.assign(result,{error:(error as Error).message});}
  }
  return results;
 }finally{await connection?.browser.close();}
}

export async function prepareRankTabs(markets:string[],refresh=false,concurrency?:number){
 const lock=await acquireReportLocks(markets);
 try{
  const profile=await resolveSunBrowserProfile(process.env,fetch,{});
  const tabs=await inspectSharedRankTabs(markets,profile,refresh,{concurrency});
  for(const tab of tabs){
   const status=!tab.ready?'待处理：'+tab.error:
    tab.opened?'已自动打开并确认国家':
    tab.refreshed?'刷新后国家、榜单加载均已确认':'已复用并确认国家';
   console.log(tab.market+' 榜单标签：'+status);
  }
  return {profile,tabs};
 }finally{await lock.close();}
}

export function isTransientCategoryError(message: string) {
  if (/Target page, context or browser has been closed|登录|验证|限制|429|captcha|verify|国家发生变化|页面国家|不可用/i.test(message)) return false;
  return /Timeout \d+ms exceeded|热卖榜没有在.*内稳定加载|源站筛选请求失败|ERR_CONNECTION|ECONNRESET|ETIMEDOUT|分页未完成/i.test(message);
}

export class OfficialRankSource {
  page: Page;
  delayMs: number;
  categoryRetryDelayMs = 2000;
  categoryId: string | null = null;
  lastQrSrc = "";
  market:string|undefined;
  inClassify = false;
  readyCache:{signature:string;revision:number}|null=null;
  constructor(page: Page, delayMs = 3000,market?:string) { this.page = page; this.delayMs = Math.max(delayMs, 1200);this.market=market;watchTable(page); }
  async assertMarket(){
    if(!this.market)return;
    const info=marketInfo(this.market);
    if(!isRankTab(this.page,info.code)||!await this.page.getByText(info.english,{exact:true}).filter({visible:true}).first().isVisible())throw new Error(`页面国家发生变化，停止${info.name}采集，避免混入其他国家数据。`);
  }

  async tableAction(action:()=>Promise<unknown>, timeoutMs = 35000){
    // 先监听再操作；不能以旧表格暂时稳定代替筛选请求完成。
    const response=this.page.waitForResponse(r=>isTableUrl(r.url()),{timeout:timeoutMs});
    // 即使控件操作先失败，也收束监听 promise，避免未处理的超时。
    response.catch(()=>{});
    await action();
    const result=await response;
    if(!result.ok())throw new Error('源站筛选请求失败，停止读取旧表格。');
    await result.finished();
    await this.ready();
  }

  async ready() {
    await this.assertMarket();
    const started = Date.now();
    let previous = "", unchanged = 0;
    const pollMs = this.inClassify ? 300 : this.delayMs > 0 && this.delayMs < 1000 ? 300 : 500;
    while (Date.now() - started < 30_000) {
      const body = await this.page.locator("body").innerText();
      const issue = pageIssue(body);
      if (issue) throw new Error(issue.message);
      const rows = await this.page.locator("tbody tr").evaluateAll(trs => trs.map(tr => Array.from(tr.querySelectorAll("td")).map(td => (td as HTMLElement).innerText)));
      const valid = rows.filter(cells => cells.length === 8);
      const signature = JSON.stringify(valid);
      const revision=tableRevisions.get(this.page)||0;
      // 同一响应已经过稳定校验时，collect 不重复等待；新请求或行内容变化立即失效。
      if(!watchTable(this.page).size&&this.readyCache?.revision===revision&&this.readyCache.signature===signature){await this.assertMarket();return valid;}
      unchanged = signature === previous ? unchanged + 1 : 0;
      previous = signature;
      const emptyWait=this.inClassify?1800:this.delayMs>0&&this.delayMs<1000?Math.max(1500,this.delayMs):6000;
      if (!watchTable(this.page).size && Date.now() - started >= this.delayMs && unchanged >= 2 && (valid.length > 0 || /暂无搜索结果/.test(body) && Date.now() - started >= emptyWait)){this.readyCache={signature,revision};await this.assertMarket();return valid;}
      await delay(pollMs);
    }
    throw new Error("热卖榜没有在 30 秒内稳定加载，停止本次刷新。");
  }

  async range(days: number) {
    this.readyCache=null;
    const switchRange=async()=>{
      await clickControl(this.page.getByPlaceholder("开始日期", { exact: true }));
      await clickControl(this.page.getByRole("button", { name: `近 ${days} 天`, exact: true }));
      await this.page.waitForFunction(expected => {
        const start = (document.querySelector('input[placeholder="开始日期"]') as HTMLInputElement | null)?.value;
        const end = (document.querySelector('input[placeholder="结束日期"]') as HTMLInputElement | null)?.value;
        return !!start && !!end && (Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000 + 1 === expected;
      }, days, { timeout: 15000,polling:100 });
    };
    let currentSpan:number|null=null;
    try{const current=await this.dates();if(current.start&&current.end)currentSpan=(Date.parse(current.end+'T00:00:00Z')-Date.parse(current.start+'T00:00:00Z'))/86400000+1;}catch{}
    if(currentSpan===days)await this.ready();
    else if(typeof (this.page as Partial<Page>).waitForResponse==='function')await this.tableAction(switchRange);
    else{await switchRange();await this.ready();}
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
    this.readyCache=null;
    try {
      const select50=async()=>{
        await clickControl(box);
        const option = this.page.getByRole("option", { name: "50/页", exact: true });
        await option.waitFor({ state: "visible", timeout: 5000 });
        await clickControl(option);
      };
      if(typeof (this.page as Partial<Page>).waitForResponse==='function')await this.tableAction(select50);
      else{await select50();await this.ready();}
      if (!(await box.innerText()).includes("50/页")) throw new Error("每页数量尚未生效。");
    } catch {
      // 每页数量只是性能优化，失败时恢复页面，继续按实际分页读取。
      await clickControl(this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }));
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
    if (await box.getAttribute("aria-expanded") !== "true") await clickControl(box);
  }

  async closeCategoryMenu() {
    // 长类目菜单可能覆盖标题，强制点标题会误选另一类目；点击弹层外的 UTC 说明。
    if(await this.page.locator('[data-tid="m4b_cascader"]').getAttribute('aria-expanded')==='false')return;
    await this.page.getByText('(UTC+0)',{exact:true}).dispatchEvent('mousedown',{}, {timeout:5000});
    await clickControl(this.page.getByText('(UTC+0)',{exact:true}));
    await this.page.waitForFunction(() => document.querySelector('[data-tid="m4b_cascader"]')?.getAttribute("aria-expanded") === "false", null, { timeout: 5000,polling:100 });
  }

  async setCategoryChecked(input:Locator,checked:boolean){
    const value=await input.getAttribute('value');
    if(await input.isChecked()!==checked)await clickControl(input);
    // React 的受控复选框异步更新，后台页不依赖 requestAnimationFrame 轮询。
    await this.page.waitForFunction(({value,checked})=>Array.from(document.querySelectorAll('[id^="rank-arco-cascader-popup-"] input')).some(node=>(node as HTMLInputElement).value===value&&(node as HTMLInputElement).checked===checked),{value,checked},{timeout:5000,polling:100});
  }

  async clearCategorySelection() {
    await this.closeCategoryMenu();
    const box=this.page.locator('[data-tid="m4b_cascader"]');
    const clear=box.locator('.rank-arco-cascader-clear-icon');
    const selected=await this.page.evaluate(()=>{const raw=localStorage.getItem('pop_product_rank_cascader_value_undefined');if(!raw)return 0;const values=JSON.parse(raw).TopSellingProducts;if(!Array.isArray(values))throw new Error('源站类目偏好格式异常');return values.length;});
    if(selected){
      // 页面筛选框先出现，已保存类目的标签和清空按钮会稍后恢复。
      await clear.waitFor({state:'attached',timeout:10000}).catch(()=>{throw new Error('源站类目清空控件缺失，不能确认总榜范围。');});
      await this.tableAction(()=>clickControl(clear));
    }
    await this.openCategoryMenu();
    const remaining=await this.page.locator(menuSelector).locator('input[type="checkbox"]').evaluateAll(inputs=>inputs.some(n=>(n as HTMLInputElement).checked||(n as HTMLInputElement).indeterminate));
    await this.closeCategoryMenu();
    const saved=await this.page.evaluate(()=>{const raw=localStorage.getItem('pop_product_rank_cascader_value_undefined');return raw?JSON.parse(raw).TopSellingProducts?.length:0;});
    // 后台页的标签文字可能延迟更新；用受控复选状态和已落盘筛选值双重确认。
    if(remaining||saved!==0)throw new Error('源站仍有类目筛选，停止读取总榜。');
    this.categoryId=null;
  }

  async category(nextId: string | null) {
    if (nextId === this.categoryId) return;
    // 每次先完整清空并等待总榜返回，再选下一类。避免清空/选中两个请求互相覆盖。
    await this.clearCategorySelection();
    if(nextId){
      await this.openCategoryMenu();
      const input=this.page.locator(menuSelector).locator('.rank-arco-cascader-list-column').first().locator(`input[value="${nextId}"]`);
      await this.tableAction(async()=>{
        await this.setCategoryChecked(input,true);
        await this.closeCategoryMenu();
      });
      await this.openCategoryMenu();
      const ids=await this.page.locator(menuSelector).locator('.rank-arco-cascader-list-column').first().locator('input:checked').evaluateAll(nodes=>nodes.map(n=>(n as HTMLInputElement).value));
      await this.closeCategoryMenu();
      if(ids.length!==1||ids[0]!==nextId)throw new Error('源站类目筛选未准确生效，停止类目匹配。');
    }
    this.categoryId=nextId;
  }

  async resetCategory() {
    await this.clearCategorySelection();
    const threshold = this.page.getByPlaceholder("请填写数字", { exact: true });
    if (await threshold.count() && await threshold.inputValue()) { await this.tableAction(async()=>{await threshold.fill("");await threshold.blur();}); }
    await this.ready();
  }

  async firstPage() {
    const first = this.page.locator('[aria-label="第 1 页"]');
    if (await first.count() && !(await first.getAttribute("class"))?.includes("item-active")) {
      await this.tableAction(()=>clickControl(first));
    }
  }

  async qr(index: number) {
    const row = this.page.locator("tbody tr").filter({ has: this.page.locator("td:nth-child(8)") }).nth(index);
    const scan = row.locator("td:nth-child(2) .arco-icon-scan");
    if (!await scan.count()) return null;
    await clickControl(scan);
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
    await clickControl(this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }));
    return src ? decodeProductQr(src) : null;
  }

  async rowImages():Promise<(string|null)[]> {
    const urls=await this.page.locator('tbody tr').evaluateAll(rows=>rows.filter(row=>row.querySelectorAll('td').length===8).map(row=>{
      const image=row.querySelector('td:nth-child(2) img') as HTMLImageElement|null;
      return image?.getAttribute('src') || image?.getAttribute('data-src') || image?.currentSrc || '';
    }));
    return urls.map(safeImageUrl);
  }

  async rowProductIds():Promise<(string|null)[]> {
    try {
      const locator=this.page.locator('tbody tr') as Locator&{evaluateAll?:Function};
      if(typeof locator.evaluateAll!=='function')return [];
      const ids=await locator.evaluateAll((rows:Element[])=>rows.filter(row=>row.querySelectorAll('td').length===8).map(row=>{
        const candidates=[row.getAttribute('data-row-key'),row.getAttribute('data-product-id')];
        for(const anchor of Array.from(row.querySelectorAll('a[href]'))){
          const match=anchor.getAttribute('href')?.match(/\/product\/(\d{10,})/);
          if(match)candidates.push(match[1]!);
        }
        return candidates.find(v=>typeof v==='string'&&/^\d{10,}$/.test(v.trim()))?.trim()||null;
      }));
      return ids;
    }catch{return [];}
  }

  async collect(limit: number, withQr: boolean, onPage?: (pageNumber: number, count: number) => void, knownLinks = new Map<string, {id: string; url: string}>(), options?: { skipImages?: boolean }) {
    await this.firstPage();
    const products: RankedProduct[] = [];
    let expectedCount = 0;
    let qrAvailable = withQr;
    const seenPages = new Set<string>();
    for (let pageNumber = 1; pageNumber <= 100 && products.length < limit; pageNumber++) {
      const cells = await this.ready();
      const images = options?.skipImages ? [] : await this.rowImages();
      const domIds = options?.skipImages ? [] : await this.rowProductIds();
      const payloadIds = options?.skipImages ? undefined : tablePayloadIds.get(this.page);
      const payloadRows = options?.skipImages ? undefined : tablePayloadRows.get(this.page);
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
        if (payloadRows || payloadIds || domIds[index]) {
          const rowCandidate = payloadRows && payloadRows.length === cells.length ? payloadRows[index] : undefined;
          const rowId = rowCandidate
            && normIdentityPart(rowCandidate.name) === normIdentityPart(product.name)
            && (!rowCandidate.shop || normIdentityPart(rowCandidate.shop) === normIdentityPart(product.shop))
            ? rowCandidate.id
            : null;
          const nsKey = `${normIdentityPart(product.name)}\0${normIdentityPart(product.shop)}`;
          const silentId = rowId || payloadIds?.get(nsKey) || payloadIds?.get(`name:${normIdentityPart(product.name)}`) || domIds[index] || null;
          if (silentId) product.product_id = silentId;
        }
        if (withQr) {
          try {
            const link = knownLinks.get(product.key) || (qrAvailable ? await this.qr(index) : null);
            if (link) { product.product_id = link.id; product.product_url = link.url; }
          } catch {
            // 二维码只补充稳定商品标识，不能拖住每一件商品的榜单字段读取。
            qrAvailable = false;
            console.warn("二维码交互暂不可用，本窗口继续读取榜单字段；缺失商品标识留空。");
            await this.page.keyboard.press("Escape");
            await clickControl(this.page.getByRole("heading", { name: "TikTok 热卖商品榜", exact: true }));
          }
        }
        products.push(product);
      }
      onPage?.(pageNumber, products.length);
      if (products.length >= expectedCount) break;
      const next = this.page.locator('[aria-label="下一个"]');
      if ((await next.getAttribute("class"))?.includes("disabled")) break;
      await this.tableAction(()=>clickControl(next));
    }
    return { products, expectedCount, complete: products.length === expectedCount && expectedCount > 0 };
  }

  async board(days: number, limit: number, previous?: OfficialBoard, withQr=true): Promise<OfficialBoard> {
    try {
      await this.resetCategory();
      const totalTab=this.page.getByRole("tab", { name: "总榜", exact: true });
      if(await totalTab.getAttribute("aria-selected")!=="true"){
        if(typeof (this.page as Partial<Page>).waitForResponse==='function')await this.tableAction(()=>clickControl(totalTab));
        else{await clickControl(totalTab);await this.ready();}
        if (await totalTab.getAttribute("aria-selected")!=="true") throw new Error("未确认源站已选中总榜，停止采集。");
      }
      const dates = await this.range(days);
      await this.pageSize();
      const known = new Map<string, { id: string; url: string }>();
      if (previous?.qr_binding_version === 2 && previous.start_date === dates.start && previous.end_date === dates.end) {
        for (const p of previous.products) if (p.product_id && p.product_url && previous.products.filter(other => other.key === p.key).length === 1) known.set(p.key, { id: p.product_id, url: p.product_url });
      }
      const data = await this.collect(limit, withQr, (n, count) => console.log(`${days} 天官方榜：第 ${n} 页，已读取 ${count} 件。`), known);
      if (!data.complete) throw new Error(`${days} 天榜单只读到 ${data.products.length}/${data.expectedCount} 件。`);
      if (withQr) {
        const ids = data.products.map(p => p.product_id).filter(Boolean);
        const duplicates = new Set(ids.filter((id, index) => ids.indexOf(id) !== index));
        for (const p of data.products) if (p.product_id && duplicates.has(p.product_id)) { p.product_id = null; p.product_url = null; }
        if (duplicates.size) console.log(`${days} 天榜：${duplicates.size} 组商品 ID 重复，关联已清空；不用于销量关联。`);
      }
      return { period_days: days, start_date: dates.start, end_date: dates.end, source_timezone: "UTC", metric: "official_hot_products_order_with_gmv_ranges", products: data.products, expected_count: data.expectedCount, complete: data.complete, qr_binding_version: 2 };
    } finally {
      resetTablePayloadCache(this.page);
    }
  }

  async classify(board: OfficialBoard, categories: { id: string; name: string }[], matches = new Map<string, Set<string>>(), progress?:{completed:Set<string>;save:()=>Promise<unknown>}, priorityNames?: string[]) {
    const previousDelay=this.delayMs;
    this.inClassify=true;
    tableSkipPayloadIndex.add(this.page);
    this.delayMs=Math.min(this.delayMs,1500);
    const orderedCategories = priorityNames?.length
      ? [...categories].sort((a, b) => {
          const ai = priorityNames.indexOf(a.name), bi = priorityNames.indexOf(b.name);
          if (ai !== -1 && bi !== -1) return ai - bi;
          if (ai !== -1) return -1;
          if (bi !== -1) return 1;
          return 0;
        })
      : categories;
    try {
      for (const [index, category] of orderedCategories.entries()) {
        if(progress?.completed.has(category.id))continue;
        if (board.products.every(p => p.category || matches.has(p.key))) {
          const remainingCategories = orderedCategories.length - index;
          if (remainingCategories > 0) console.log(`近 ${board.period_days} 天已全部匹配完 ${board.products.length} 件上榜商品，跳过余下 ${remainingCategories} 个类目筛选。`);
          break;
        }
        let data!:Awaited<ReturnType<OfficialRankSource['collect']>>;
        for(let attempt=0;;attempt++){
          try{
            await this.category(category.id);
            data = await this.collect(200, false, undefined, undefined, { skipImages: true });
            if(data.expectedCount>0&&!data.complete)throw new Error(`近 ${board.period_days} 天类目 ${category.name} 分页未完成，保留已核对进度。`);
            break;
          }catch(error){
            const message=error instanceof Error?error.message:String(error);
            if(attempt>=2||!isTransientCategoryError(message))throw error;
            console.warn(`${board.period_days} 天类目 ${category.name} 遇到临时异常（第 ${attempt+1} 次重试）：${message.split('\n')[0]}`);
            if(this.categoryRetryDelayMs>0)await delay(this.categoryRetryDelayMs*(attempt+1));
            await this.assertMarket();
            const body=await this.page.locator('body').innerText();
            const issue=pageIssue(body);
            if(issue)throw new Error(issue.message);
            this.categoryId=null;
          }
        }
        for (const p of data.products) {
          const names = matches.get(p.key) || new Set<string>(); names.add(category.name); matches.set(p.key, names);
        }
        if(progress){progress.completed.add(category.id);await progress.save();}
        console.log(`${board.period_days} 天类别核对：${category.name}，${data.products.length} 件候选。`);
      }
      let multiMatched = 0;
      for (const p of board.products) {
        const names = matches.get(p.key);
        if (names && names.size > 1) multiMatched++;
        if (names?.size) p.category = [...names][0]!;
        else p.category ??= null;
      }
      if (multiMatched) console.log(`近 ${board.period_days} 天有 ${multiMatched} 件商品命中多个筛选类目，已按首个官方类目归入。`);
      await this.category(null);
      return matches;
    } finally {
      this.delayMs=previousDelay;
      this.inClassify=false;
      tableSkipPayloadIndex.delete(this.page);
      resetTablePayloadCache(this.page);
    }
  }
}
