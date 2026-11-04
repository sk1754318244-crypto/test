import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type {ShopCurrency} from './freight-model.ts';

export const fxSourceUrl="https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json";
export const multiFxSourceUrl='https://api.frankfurter.dev/v2/rates?base=CNY&quotes=SGD,MYR,VND,THB,PHP';
export const fxCurrencies:ShopCurrency[]=['SGD','MYR','VND','THB','PHP'];
export type FxRate={base:"CNY";quote:ShopCurrency;rate:number;inverse:number;rate_date:string;fetched_at:string;source:string;source_url:string};
export type PricingReference={fx?:FxRate;rates?:Partial<Record<ShopCurrency,FxRate>>;checked_at?:string;fx_error?:string;fx_errors?:Partial<Record<ShopCurrency,string>>};
export async function atomicJson(path:URL,value:unknown) {
  const temporary=new URL(path.href+"."+randomUUID()+".tmp");
  await writeFile(temporary,JSON.stringify(value,null,2),"utf8");await rename(temporary,path);
}
export function parseChinaMoneyFx(raw:unknown,now=new Date()):FxRate {
  const data=raw as {data?:{lastDate?:string};records?:{vrtEName?:string;price?:string}[]};
  const pair=data.records?.filter(r=>r.vrtEName==="SGD/CNY");
  const inverse=Number(pair?.[0]?.price), date=data.data?.lastDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
  if (pair?.length!==1 || !Number.isFinite(inverse) || inverse<1 || inverse>20 || !date || date>today || !Number.isFinite(Date.parse(date)) || Date.parse(today)-Date.parse(date)>14*86400000) throw new Error("中国货币网汇率缺失、过期或币种方向不符，保留旧值。");
  return {base:"CNY",quote:"SGD",rate:1/inverse,inverse,rate_date:date,fetched_at:now.toISOString(),source:"中国货币网 · 人民币汇率中间价",source_url:fxSourceUrl};
}
export function parseFrankfurterFx(raw:unknown,quote:ShopCurrency,now=new Date()):FxRate{
  const rows=Array.isArray(raw)?raw.filter(r=>r?.quote===quote):[];
  const row=rows[0],rate=row?.rate,date=row?.date;
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const validDate=typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date && date<=today && Date.parse(today)-Date.parse(date)<=14*86400000;
  if(!fxCurrencies.includes(quote)||rows.length!==1||row.base!=='CNY'||typeof rate!=='number'||!Number.isFinite(rate)||rate<=1e-8||rate>=1e8||!validDate)throw new Error(quote+' 参考汇率缺失、重复、过期或方向不符，保留旧值。');
  return {base:'CNY',quote,rate,inverse:1/rate,rate_date:date,fetched_at:now.toISOString(),source:'Frankfurter · 多来源参考汇率',source_url:multiFxSourceUrl};
}
export async function refreshPricingReference(output:URL,fetcher:typeof fetch=fetch) {
  await mkdir(output,{recursive:true});const path=new URL("pricing-reference.json",output);
  let previous:PricingReference={};try{previous=JSON.parse(await readFile(path,"utf8"));}catch{}
  const result:PricingReference={...previous,rates:{...previous.rates},fx_errors:{},checked_at:new Date().toISOString()};
  if(previous.fx?.quote==='SGD'&&!result.rates!.SGD)result.rates!.SGD=previous.fx;
  const get=async(url:string)=>{const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(20000)});if(!response.ok)throw new Error('汇率源 HTTP '+response.status);return response.json();};
  const [china,multi]=await Promise.allSettled([get(fxSourceUrl),get(multiFxSourceUrl)]);
  for(const quote of fxCurrencies){
    try{
      let rate:FxRate|undefined;
      if(quote==='SGD'&&china.status==='fulfilled'){try{rate=parseChinaMoneyFx(china.value);}catch{}}
      if(!rate){if(multi.status==='rejected')throw multi.reason;rate=parseFrankfurterFx(multi.value,quote);}
      result.rates![quote]=rate;
    }catch(error){result.fx_errors![quote]=error instanceof Error?error.message:'汇率更新失败';}
  }
  result.fx=result.rates!.SGD;
  if(result.fx_errors!.SGD)result.fx_error=result.fx_errors!.SGD;else delete result.fx_error;
  await atomicJson(path,result);return result;
}
