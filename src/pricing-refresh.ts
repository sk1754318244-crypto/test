import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { refreshPricingReference } from "./pricing-reference.ts";
import { reportHtml } from "./ranking-report.ts";
import { acquireRunLock } from "./run-lock.ts";
import { unlink } from "node:fs/promises";
const output=new URL("../output/rankings/",import.meta.url);
const result=await refreshPricingReference(output);
console.log(result.fx_error?"汇率刷新失败，保留上次有效汇率："+result.fx_error:`汇率已更新：1 CNY = ${result.fx!.rate} SGD；源日期 ${result.fx!.rate_date}`);
// 只刷新嵌入的参考数据，不改榜单采集时间或触发 AI 日报。
try {
  const lockPath=new URL(".daily.lock",output),lock=await acquireRunLock(lockPath);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
    const report=JSON.parse(await readFile(new URL("latest.json",output),"utf8"));
    const temporary=new URL("latest-"+randomUUID()+".tmp",output);await writeFile(temporary,reportHtml(report));await rename(temporary,new URL("latest.html",output));
  }finally{await lock.close();await unlink(lockPath);}
}catch(error){console.warn("静态页面尚未重建："+(error instanceof Error?error.message:"未知错误"));}
if(result.fx_error)process.exitCode=2;
