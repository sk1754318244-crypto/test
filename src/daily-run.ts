import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const root=new URL("../",import.meta.url);
async function run(file:string,args:string[]=[]) {
  return await new Promise<number>((resolve,reject)=>{
    const child=spawn(process.execPath,["--env-file-if-exists=.env.local",file,...args],{cwd:fileURLToPath(root),stdio:"inherit"});
    child.on("error",reject);child.on("exit",code=>resolve(code??1));
  });
}
// 汇率先刷新且与卖家中心登录无关；汇率异常不会阻止原榜单任务。
const fx=await run("src/pricing-refresh.ts");
const ranking=await run("src/daily.ts",process.argv.slice(2));
const details=(ranking===0 || ranking===2)?await run("src/product-enrichment.ts",["--daily"]):0;
process.exitCode=ranking||fx||details;
