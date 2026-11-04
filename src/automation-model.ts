import {assertMarketSnapshot} from './markets.ts';

export type AutomationPhase='checking'|'collecting'|'preparing'|'building'|'publishing'|'complete'|'partial'|'failed';
export type AutomationState={run_id:string;pid:number;started_at:string;updated_at:string;phase:AutomationPhase;step:string;log_file:string;markets:string[];publish:boolean;completed_at?:string;error?:string;collection_exit_code?:number;deployment_url?:string;fresh_markets?:string[]};

// 旧快照可以保留，但不能把它计作本次采集成功。
export function freshSnapshots(reports:unknown[],markets:string[],startedAt:string){
  const started=Date.parse(startedAt);
  if(!Number.isFinite(started))throw new Error('任务开始时间无效。');
  return markets.filter(market=>{
    const report=reports.find(r=>(r as {market?:string})?.market===market) as {generated_at?:string}|undefined;
    try{assertMarketSnapshot(report,market);return Date.parse(report!.generated_at || '')>=started;}catch{return false;}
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
