import {acquireRunLock} from './run-lock.ts';
import {refreshOfficialPolicies} from './policy-refresh.ts';
import { mkdir,unlink } from "node:fs/promises";
import { refreshPricingReference,fxCurrencies } from "./pricing-reference.ts";
import { atomicJson } from "./atomic-file.ts";
import { refreshReferencePages } from "./refresh-report.ts";
const output=new URL("../output/rankings/",import.meta.url);
await mkdir(output,{recursive:true});
const referenceLockPath=new URL('.pricing-reference.lock',output),referenceLock=await acquireRunLock(referenceLockPath);await referenceLock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
let result;
try{const fx=await refreshPricingReference(output,fetch,{persist:false});const policies=await refreshOfficialPolicies(fx,output);result={...fx,...policies,checked_at:new Date().toISOString()};await atomicJson(new URL('pricing-reference.json',output),result);}
finally{await referenceLock.close();await unlink(referenceLockPath);}
for(const code of fxCurrencies){const fx=result.rates?.[code],error=result.fx_errors?.[code];console.log(error?code+' 汇率刷新失败，保留上次有效值：'+error:fx?`汇率已更新：1 CNY = ${fx.rate} ${code}；源日期 ${fx.rate_date}`:code+' 暂无参考汇率');}
// 只刷新嵌入的参考数据，不改榜单采集时间或触发 AI 日报。
try {
  await refreshReferencePages();
}catch(error){console.warn("静态页面尚未重建："+(error instanceof Error?error.message:"未知错误"));}
if(Object.keys(result.fx_errors||{}).length||Object.values(result.freight_checks||{}).some(c=>c.status!=='verified')||Object.values(result.tax_checks||{}).some(c=>c.goods.status!=='verified'||c.service.status!=='verified'))process.exitCode=2;
