export const MARKETS = [
 {code:'SG',name:'新加坡',english:'Singapore',currency:'SGD',slug:'sg'},
 {code:'MY',name:'马来西亚',english:'Malaysia',currency:'MYR',slug:'my'},
 {code:'VN',name:'越南',english:'Vietnam',currency:'VND',slug:'vn'},
 {code:'TH',name:'泰国',english:'Thailand',currency:'THB',slug:'th'},
 {code:'PH',name:'菲律宾',english:'Philippines',currency:'PHP',slug:'ph'},
] as const;
export type MarketCode=typeof MARKETS[number]['code'];
export function marketInfo(code:string){const market=MARKETS.find(m=>m.code===code);if(!market)throw new Error('不支持的国家代码：'+code);return market;}
export function marketFromArgs(args=process.argv.slice(2)):MarketCode{
 const flags=args.filter(a=>a==='--market'||a.startsWith('--market='));
 if(flags.length>1)throw new Error('每次只能指定一个国家。');
 const index=args.indexOf('--market');
 if(index>=0 && (!args[index+1] || args[index+1]!.startsWith('--')))throw new Error('--market 后需要国家代码。');
 const value=args.find(a=>a.startsWith('--market='))?.slice(9) ?? (index>=0?args[index+1]:undefined) ?? 'SG';
 return marketInfo(value.toUpperCase()).code;
}
export const rankingsRoot=new URL('../output/rankings/',import.meta.url);
export function marketOutput(code:string){return new URL(code==='SG'?'':`markets/${marketInfo(code).code}/`,rankingsRoot);}
export function marketSource(code:string){return 'https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region='+marketInfo(code).code;}
export function marketPage(code:string,staticSite=false){const m=marketInfo(code);return staticSite?(code==='SG'?'/':`/${m.slug}/`):(code==='SG'?'/latest.html':`/markets/${m.code}/latest.html`);}
// 自包含，直接嵌入网页，同时支持 HTTP 服务和用户双击打开的离线文件。
export function marketNavigationUrl(code:string,href:string,staticSite:boolean,currentCode:string,period:number){
 if(!/^(SG|MY|VN|TH|PH)$/.test(code) || !/^(SG|MY|VN|TH|PH)$/.test(currentCode))throw new Error('不支持的国家。');
 const current=new URL(href);let target:URL;
 if(current.protocol==='file:'){
  const root=new URL(currentCode==='SG'?'./':staticSite?'../':'../../',current);
  target=new URL(staticSite?(code==='SG'?'index.html':code.toLowerCase()+'/index.html'):(code==='SG'?'latest.html':'markets/'+code+'/latest.html'),root);
 }else target=new URL(staticSite?(code==='SG'?'/':'/'+code.toLowerCase()+'/'):(code==='SG'?'/latest.html':'/markets/'+code+'/latest.html'),current.origin);
 target.searchParams.set('period',period===30?'30':'7');target.hash=current.hash || '#listings';return target.href;
}
export function assertMarketSnapshot(value:unknown,code:string){
 const info=marketInfo(code),r=value as {schema_version?:number;market?:string;source?:string;data_scope?:string;failure?:unknown;report_date?:string;generated_at?:string;daily_summary?:{status?:string;market?:string;report_date?:string;source_generated_at?:string};coverage?:{official_boards_complete?:boolean};boards?:{period_days?:number;start_date?:string;end_date?:string;complete?:boolean;products?:unknown[];expected_count?:number}[]}|null;
 if(!r || r.schema_version!==1 || r.market!==code || r.source!==marketSource(code) || r.data_scope!=='seller_center_only' || !r.coverage?.official_boards_complete || r.failure || !Array.isArray(r.boards) || r.boards.length!==2 || ![7,30].every(days=>r.boards!.some(b=>b.period_days===days && b.complete && Array.isArray(b.products) && b.products.length>0 && b.products.length<=200 && b.products.length===b.expected_count && typeof b.start_date==='string' && typeof b.end_date==='string' && (Date.parse(b.end_date+'T00:00:00Z')-Date.parse(b.start_date+'T00:00:00Z'))/86400000+1===days)) || r.boards[0]!.end_date!==r.boards[1]!.end_date)throw new Error(`${info.name}快照未通过国家、来源、日期窗口和完整性校验，停止发布。`);
 const summary=r.daily_summary;
 if(summary && ['ok','pending','deferred'].includes(summary.status || '') && (summary.market!==undefined && summary.market!==code || summary.report_date!==r.report_date || summary.source_generated_at!==r.generated_at))throw new Error(`${info.name}AI 总结不属于当前国家或数据快照，停止发布。`);
}
