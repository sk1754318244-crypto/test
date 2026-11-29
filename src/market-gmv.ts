import {createHash} from 'node:crypto';
import {marketInfo} from './markets.ts';

export type MarketGMVReference={schema_version:1;method:'historical_daily_envelope';currency:'USD';source:{publisher:string;title:string;published_at:string;url:string;chart_url:string;chart_sha256:string;chart_page:number;curated_at:string};periods:{label:string;start_date:string;end_date:string;gmv_usd:Record<string,number>}[];limitations:string[];checked_at?:string;verified_at?:string;check_status?:'verified'|'unavailable'|'source_changed';check_error?:string};
const day=(s:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw new Error('报告日期格式无效。');const n=Date.parse(s+'T00:00:00Z');if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==s)throw new Error('报告日期无效。');return n;};
export function beijingDay(now=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
export function marketSourceUrl(raw:string){const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.port||u.hostname!=='thelowdown.momentum.asia')throw new Error('市场估算来源必须是配置的研究机构 HTTPS 地址。');return u;}
export function validateMarketReference(value:unknown):asserts value is MarketGMVReference{
 const r=value as MarketGMVReference;
 if(r?.schema_version!==1||r.method!=='historical_daily_envelope'||r.currency!=='USD'||!r.source||!Array.isArray(r.periods)||r.periods.length<2||!Array.isArray(r.limitations))throw new Error('市场估算基准结构无效。');
 marketSourceUrl(r.source.url);marketSourceUrl(r.source.chart_url);
 if(!/^[a-f0-9]{64}$/.test(r.source.chart_sha256))throw new Error('市场报告核验摘要无效。');
 const published=day(r.source.published_at),seen=new Set<string>();
 for(const p of r.periods){const start=day(p.start_date),end=day(p.end_date),key=p.start_date+'/'+p.end_date;if(start>end||end>published||seen.has(key))throw new Error('市场报告周期异常。');seen.add(key);}
}
export function marketGMVEstimate(value:unknown,market:string,days:number,now=new Date()){
 const unavailable=(reason:string)=>({status:'unavailable' as const,market,days,currency:'USD' as const,low:null,high:null,reason});
 try{
  marketInfo(market);if(![7,30].includes(days))return unavailable('仅支持 7 天和 30 天参考窗口。');
  validateMarketReference(value);const r=value;
  if(r.source.published_at>beijingDay(now))return unavailable('报告尚未发布。');
  const latest=Math.max(...r.periods.map(p=>day(p.end_date)));
  if(day(beijingDay(now))-latest>366*86400000)return unavailable('公开报告周期已超过一年，待更新基准。');
  const periods=r.periods.map(p=>{const total=p.gmv_usd?.[market],length=(day(p.end_date)-day(p.start_date))/86400000+1;if(!Number.isFinite(total)||total<=0)throw new Error('该国家缺少有效市场总量。');return {...p,total_usd:total,days:length,daily_usd:total/length};});
  const sorted=[...periods].sort((a,b)=>a.daily_usd-b.daily_usd),lower=sorted[0]!,upper=sorted.at(-1)!;
  return {status:'estimated' as const,market,days,currency:'USD' as const,low:lower.daily_usd*days,high:upper.daily_usd*days,method:r.method,source:r.source,periods:periods.map(p=>({label:p.label,start_date:p.start_date,end_date:p.end_date,total_usd:p.total_usd,days:p.days})),lower_basis:lower.label,upper_basis:upper.label,limitations:r.limitations,verified_at:r.verified_at||r.source.curated_at,checked_at:r.checked_at||null,check_status:r.check_status||'verified',check_error:r.check_error||null,reason:'两个报告期的全市场 GMV 分别除以各自天数，取日均最低/最高值，再乘所选天数。'};
 }catch(error){return unavailable(error instanceof Error?error.message:'市场估算基准暂不可用。');}
}

// A reviewed chart is deliberately pinned. Image/OCR/model output may never
// silently change a country's total. New report/chart content requires review.
export async function refreshMarketReference(seed:MarketGMVReference,previous:unknown,request:typeof fetch=fetch,now=new Date()):Promise<MarketGMVReference>{
 validateMarketReference(seed);
 const baseline=(r:MarketGMVReference)=>JSON.stringify([r.method,r.currency,r.source,r.periods,r.limitations]);
 let old:MarketGMVReference|undefined;try{validateMarketReference(previous);if(baseline(previous)===baseline(seed))old=previous;}catch{}
 if(old?.check_status==='verified'&&old.verified_at&&Date.parse(old.verified_at)<=now.getTime()&&beijingDay(new Date(old.verified_at))===beijingDay(now))return old;
 const attempted=now.toISOString();
 try{
  const response=await request(marketSourceUrl(seed.source.chart_url),{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok||!(response.headers.get('content-type')||'').startsWith('image/'))throw new Error('研究机构图表暂不可访问。');
  const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>4_000_000)throw new Error('研究机构图表大小异常。');
  const hash=createHash('sha256').update(bytes).digest('hex');
  if(hash!==seed.source.chart_sha256)return {...(old||seed),checked_at:attempted,check_status:'source_changed',check_error:'公开图表内容已改变，沿用上次核验基准，等待核对新数据。'};
  return {...seed,checked_at:attempted,verified_at:attempted,check_status:'verified'};
 }catch(error){return {...(old||seed),checked_at:attempted,check_status:'unavailable',check_error:(error as Error).message};}
}
