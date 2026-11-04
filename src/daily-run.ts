import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {readFile,mkdir,unlink} from 'node:fs/promises';
import {marketFromArgs,marketInfo,marketOutput,rankingsRoot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {shouldRetryCollection} from './automation-model.ts';
import {setTimeout as delay} from 'node:timers/promises';
const root=new URL("../",import.meta.url);
async function run(file:string,args:string[]=[]) {
  return await new Promise<number>((resolve,reject)=>{
    const child=spawn(process.execPath,["--env-file-if-exists=.env.local",file,...args],{cwd:fileURLToPath(root),stdio:"inherit"});
    child.on("error",reject);child.on("exit",code=>resolve(code??1));
  });
}
// 汇率先刷新且与卖家中心登录无关；汇率异常不会阻止原榜单任务。
const args=process.argv.slice(2),config=JSON.parse(await readFile(new URL('ranking.config.json',root),'utf8'));
const selected=args.some(a=>a==='--market'||a.startsWith('--market=')) || args.some(a=>a.startsWith('--resume')||a==='--details-only');
const markets=selected?[marketFromArgs(args)]:(config.markets || ['SG']).map((code:string)=>marketInfo(code).code);
await mkdir(rankingsRoot,{recursive:true});
const path=new URL('.batch.lock',rankingsRoot),lock=await acquireRunLock(path);
try{
 await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
 let status=await run('src/pricing-refresh.ts');
 let detailsQueue=Promise.resolve();
 const collected:string[]=[];
 for(const market of markets){
  console.log(`开始刷新${marketInfo(market).name}榜单。`);
  const nextArgs=args.filter((a,i)=>a!=='--market'&&!a.startsWith('--market=')&&args[i-1]!=='--market'&&a!=='--no-enrichment');
  let ranking=await run('src/daily.ts',[...nextArgs,`--market=${market}`]);
  if(ranking===1){
   let error='';try{error=JSON.parse(await readFile(new URL('refresh-status.json',marketOutput(market)),'utf8')).error || '';}catch{}
   if(shouldRetryCollection(ranking,error)){
    console.warn(`${marketInfo(market).name}遇到临时连接或加载异常，等待 5 秒后只重试一次。`);await delay(5000);
    ranking=await run('src/daily.ts',[...nextArgs,`--market=${market}`]);
   }
  }
  status=status || ranking;
  if(ranking===0 || ranking===2){
   collected.push(market);
   // 图片和译名只读已保存的快照，在独立缓存队列中运行，不占用下一国家的浏览器锁。
   if(!args.includes('--no-enrichment'))detailsQueue=detailsQueue.then(async()=>{
    try{const code=await run('src/product-enrichment.ts',['--daily','--cache-only','--from-snapshot',`--market=${market}`]);status=status || code;}
    catch(error){status=status || 1;console.warn(`${marketInfo(market).name}商品资料补充未完成：`+(error as Error).message);}
   });
  }
 }
 await detailsQueue;
 // 全部源站操作结束后，持锁合并缓存，避免覆盖正在写入的国家报告。
 for(const market of collected){const code=await run('src/product-enrichment.ts',['--daily','--apply-only',`--market=${market}`]);status=status || code;}
 process.exitCode=status;
}finally{await lock.close();await unlink(path);}
