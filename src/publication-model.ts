export type RefreshSnapshot={market?:string;report_date?:string;generated_at?:string;daily_summary?:{status?:string;generated_at?:string;input_hash?:string};dashboard?:{latest_attempt?:{generated_at?:string}|null};categories_updated_at?:string;product_details_version?:string};

// 采集、AI、图片和最近失败记录变化都可触发更新；不改变原始采集完成时间。
export function reportRefreshVersion(report:RefreshSnapshot){
 return JSON.stringify([report.market,report.generated_at,report.daily_summary?.status,report.daily_summary?.generated_at,report.daily_summary?.input_hash,report.dashboard?.latest_attempt?.generated_at,report.product_details_version,...(report.categories_updated_at?[report.categories_updated_at]:[])]);
}
export function publicationManifest(report:RefreshSnapshot,buildId:string,builtAt:string){
 if(!report.market||!Number.isFinite(Date.parse(report.generated_at||''))||!buildId||!Number.isFinite(Date.parse(builtAt)))throw new Error('发布版本缺少有效国家、采集时间或构建标识。');
 return {schema_version:1,market:report.market,report_date:report.report_date,source_generated_at:report.generated_at,build_id:buildId,built_at:builtAt,version:reportRefreshVersion(report)};
}
export function needsPublishedReload(report:RefreshSnapshot,currentContent:string|undefined,manifest:unknown){
 const next=manifest as {schema_version?:number;market?:string;source_generated_at?:string;content_id?:string}|null;
 return !!(next && next.schema_version===1 && next.market===report.market && Number.isFinite(Date.parse(next.source_generated_at||'')) && typeof next.content_id==='string' && /^[a-f0-9]{64}$/.test(next.content_id) && next.content_id!==currentContent);
}
export function beijingTimestamp(value:string){
 const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(date):'时间未知';
}
