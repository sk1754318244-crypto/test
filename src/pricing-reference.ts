import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";

export const fxSourceUrl="https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json";
export type FxRate={base:"CNY";quote:"SGD";rate:number;inverse:number;rate_date:string;fetched_at:string;source:string;source_url:string};
export type PricingReference={fx?:FxRate;checked_at?:string;fx_error?:string};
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
export async function refreshPricingReference(output:URL,fetcher:typeof fetch=fetch) {
  await mkdir(output,{recursive:true});const path=new URL("pricing-reference.json",output);
  let previous:PricingReference={};try{previous=JSON.parse(await readFile(path,"utf8"));}catch{}
  const result:PricingReference={...previous,checked_at:new Date().toISOString()};
  try {
    const response=await fetcher(fxSourceUrl,{redirect:"error",signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error("汇率源 HTTP "+response.status);
    result.fx=parseChinaMoneyFx(await response.json());delete result.fx_error;
  }catch(error){result.fx_error=error instanceof Error?error.message:"汇率更新失败";}
  await atomicJson(path,result);return result;
}
