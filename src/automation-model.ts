import {assertMarketSnapshot} from './markets.ts';
import {reportRefreshVersion} from './publication-model.ts';

export type AutomationPhase='checking'|'collecting'|'preparing'|'building'|'publishing'|'complete'|'partial'|'failed';
export type AutomationState={run_id:string;pid:number;started_at:string;updated_at:string;phase:AutomationPhase;step:string;log_file:string;markets:string[];publish:boolean;completed_at?:string;error?:string;collection_exit_code?:number;deployment_url?:string;fresh_markets?:string[];translation_pid?:number;translation_log?:string;reference_only?:boolean};

export type WebsiteDataStatus={market:string;local_date?:string;published_date?:string;state:'current'|'pending'|'unknown'|'local-unavailable'};
// 比较实际上传回执，而不是把本机采集完成或构建完成当成网站更新。
export function websiteDataStatus(reports:unknown[],receipt:unknown,markets:string[]):WebsiteDataStatus[]{
 const publication=receipt as {deployed_at?:string;snapshots?:{schema_version?:number;market?:string;report_date?:string;source_generated_at?:string;version?:string}[]}|null;
 return markets.map(market=>{
  const report=reports.find(r=>(r as {market?:string})?.market===market) as {market:string;report_date?:string;generated_at?:string}|undefined;
  try{assertMarketSnapshot(report,market);}catch{return {market,state:'local-unavailable'};}
  const base={market,local_date:report!.report_date};
  const matches=Array.isArray(publication?.snapshots)?publication.snapshots.filter(s=>s?.market===market):[];
  const saved=matches[0];
  if(typeof publication?.deployed_at!=='string'||!Number.isFinite(Date.parse(publication.deployed_at))||matches.length!==1||saved?.schema_version!==1||typeof saved.source_generated_at!=='string'||!Number.isFinite(Date.parse(saved.source_generated_at))||typeof saved.report_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(saved.report_date)||typeof saved.version!=='string'||!saved.version)return {...base,state:'unknown'};
  return {...base,published_date:saved.report_date,state:saved.source_generated_at===report!.generated_at&&saved.version===reportRefreshVersion(report!)?'current':'pending'};
 });
}

export function automationCompletion(publish:boolean,partial:boolean,referenceOnly:boolean,website:string){
 if(referenceOnly)return publish?`参考资料已发布：${website}；本轮商品榜未更新，保留各国原采集日期。`:'本机参考资料已更新；本轮商品榜未更新，未发布网站。';
 if(!publish)return partial?'本机有效数据已保存，部分采集或总结未完成；未发布网站。':'本机数据已更新；未发布网站。';
 return partial?`本轮有效数据已发布：${website}；部分国家、字段或总结未完成，请查看逐国结果。`:`本轮数据已发布：${website}`;
}

// 旧快照可以保留，但不能把它计作本次采集成功。
export function freshSnapshots(reports:unknown[],markets:string[],startedAt:string,options:{acceptCategoryResume?:boolean}={}){
  const started=Date.parse(startedAt);
  if(!Number.isFinite(started))throw new Error('任务开始时间无效。');
  return markets.filter(market=>{
    const report=reports.find(r=>(r as {market?:string})?.market===market) as {generated_at?:string;categories_updated_at?:string;daily_summary?:{generated_at?:string}}|undefined;
    try{
      assertMarketSnapshot(report,market);
      if(Date.parse(report!.generated_at || '')>=started)return true;
      if(!options.acceptCategoryResume)return false;
      return Date.parse(report!.categories_updated_at || '')>=started || Date.parse(report!.daily_summary?.generated_at || '')>=started;
    }catch{return false;}
  });
}

export function deploymentUrl(output:string,project:string){
  const urls=output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev\/?/g)||[];
  return urls.find(value=>new URL(value).hostname.endsWith('.'+project+'.pages.dev'));
}

export function publicationDecision(collectionCode:number,fresh:string[],requested:string[],publish:boolean){
  if(!fresh.length)return {publish:false,partial:true,reason:'没有取得本次新的完整榜单，保留线上数据；请检查登录、验证及采集日志。'};
  const partial=collectionCode!==0 || fresh.length!==requested.length;
  return {publish,partial,reason:partial?'部分任务未完成；有效的新快照可发布，其他国家保留上次结果。':'采集已完成。'};
}

export function shouldRetryCollection(code:number,error:string){
  if(code!==1 || /验证|登录|限流|访问限制|captcha|verify|access denied|too many requests|not authorized|401|403|429/i.test(error))return false;
  return /timeout|timed out|超时|秒内稳定加载|ECONNRESET|ECONNREFUSED|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT/i.test(error);
}

// 参考资料单独刷新不代表商品榜重新采集；只认可成功取得的来源时间。
export function hasFreshPricingReference(value:unknown,startedAt:string){
 const start=Date.parse(startedAt);if(!Number.isFinite(start))return false;
 const r=value as {rates?:Record<string,{fetched_at?:string}>;freight_checks?:Record<string,{status?:string;verified_at?:string}>;tax_checks?:Record<string,Record<string,{status?:string;verified_at?:string}>>}|null;
 const fresh=(s?:string)=>Number.isFinite(Date.parse(s||''))&&Date.parse(s!)>=start;
 return !!r&&(Object.values(r.rates||{}).some(f=>fresh(f.fetched_at))||Object.values(r.freight_checks||{}).some(c=>c.status==='verified'&&fresh(c.verified_at))||Object.values(r.tax_checks||{}).some(c=>Object.values(c).some(x=>x.status==='verified'&&fresh(x.verified_at))));
}

export type WranglerCheckClassification={kind:'network'|'timeout'|'auth'|'unknown';retryable:boolean;message:string};
// 先识别断网、DNS 与超时异常（包括刷新 Token 时断网提示），避免把临时网络波动误报为登录失效。
export function classifyWranglerCheckError(output:string,timedOut=false):WranglerCheckClassification{
 const text=String(output||'');
 if(timedOut||/超过最长运行时间|ETIMEDOUT|ESOCKETTIMEDOUT|request timed out/i.test(text)){
  return {kind:'timeout',retryable:true,message:'Cloudflare 发布条件检查超时，已重试仍未完成，现有登录授权未被清除，请稍后重试。'};
 }
 if(/Unable to resolve Cloudflare|could not be reached|network problem \(connectivity|stored credentials were left unchanged|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|fetch failed|socket hang up/i.test(text)){
  return {kind:'network',retryable:true,message:'Cloudflare 网络或认证服务器暂时不可达（DNS/连接异常），已重试仍未恢复，现有登录授权未被清除。'};
 }
 if(/not logged in|npx wrangler login|CLOUDFLARE_API_TOKEN|Authentication error|invalid login|OAuth.*expired|credentials.*invalid|code:\s*10000|\b(?:401|403)\b/i.test(text)){
  return {kind:'auth',retryable:false,message:'Cloudflare 发布授权检查失败，请在本机终端运行 npx wrangler login 恢复授权。'};
 }
 return {kind:'unknown',retryable:false,message:'Cloudflare 发布条件检查失败（请查看日志详情；若确属授权失效再运行 npx wrangler login）。'};
}
