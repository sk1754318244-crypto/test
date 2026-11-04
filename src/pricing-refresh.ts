import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { refreshPricingReference,fxCurrencies } from "./pricing-reference.ts";
import {MARKETS,marketOutput} from './markets.ts';
import { reportHtml } from "./ranking-report.ts";
import { acquireRunLock } from "./run-lock.ts";
import { unlink } from "node:fs/promises";
const output=new URL("../output/rankings/",import.meta.url);
const result=await refreshPricingReference(output);
for(const code of fxCurrencies){const fx=result.rates?.[code],error=result.fx_errors?.[code];console.log(error?code+' 汇率刷新失败，保留上次有效值：'+error:fx?`汇率已更新：1 CNY = ${fx.rate} ${code}；源日期 ${fx.rate_date}`:code+' 暂无参考汇率');}
// 只刷新嵌入的参考数据，不改榜单采集时间或触发 AI 日报。
try {
  const lockPath=new URL(".daily.lock",output),lock=await acquireRunLock(lockPath);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
    for(const market of MARKETS){
      const dir=marketOutput(market.code);let report;
      try{report=JSON.parse(await readFile(new URL('latest.json',dir),'utf8'));}catch{continue;}
      if(report.market!==market.code)throw new Error('报告国家不匹配，停止刷新页面。');
      const temporary=new URL('latest-'+randomUUID()+'.tmp',dir);await writeFile(temporary,reportHtml(report));await rename(temporary,new URL('latest.html',dir));
    }
  }finally{await lock.close();await unlink(lockPath);}
}catch(error){console.warn("静态页面尚未重建："+(error instanceof Error?error.message:"未知错误"));}
if(Object.keys(result.fx_errors||{}).length)process.exitCode=2;
