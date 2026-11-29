import {mkdir,readFile,unlink} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {MARKETS,marketOutput,rankingsRoot,assertMarketSnapshot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {acquireReportLocks} from './report-lock.ts';
import {translationCache,translateBatch,translateTitleParts,attachProductDetails,titleKey,usableTranslation,safeImageUrl,safeImageData} from './product-details.ts';
import type {Translation} from './product-details.ts';
import {fillTranslationCache} from './translation-queue.ts';
import {atomicJson} from './atomic-file.ts';
import {saveLatestReport} from './refresh-report.ts';
import {runProjectTask,spawnProjectTask} from './project-task.ts';

export function shouldResumeTranslationQueue(options:{interrupted:boolean;remainingCount:number;gained:number;specSafe:boolean}){
 return !!(options.interrupted&&options.remainingCount>0&&(options.gained>0||!options.specSafe));
}

async function waitForCollector(){
 for(let i=0;i<720;i++){
  let active=false;try{const s=JSON.parse(await readFile(new URL('automation-status.json',rankingsRoot),'utf8'));if(!s.completed_at){try{process.kill(s.pid,0);active=true;}catch{}}}catch{}
  if(!active)return;await delay(5000);
 }
 throw new Error('采集任务仍在运行，译名队列稍后重试，不抢占每日 AI 总结。');
}
async function main(){
 await mkdir(rankingsRoot,{recursive:true});const lockPath=new URL('.translation-refresh.lock',rankingsRoot);
 let lock;try{lock=await acquireRunLock(lockPath);}catch(error){if(/仍在运行/.test((error as Error).message)){console.log('已有后台补译队列，沿用现有任务。');return;}throw error;}
 const started=new Date().toISOString();await lock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));
 let state:Record<string,unknown>={pid:process.pid,started_at:started,phase:'translating',completed:0,total:0};
 const status=async(patch:Record<string,unknown>)=>{state={...state,...patch,updated_at:new Date().toISOString()};await atomicJson(new URL('translation-status.json',rankingsRoot),state);};
 try{
  async function currentNames(){const names:string[]=[];for(const m of MARKETS){const r=JSON.parse(await readFile(new URL('latest.json',marketOutput(m.code)),'utf8'));assertMarketSnapshot(r,m.code);names.push(...r.boards.flatMap((b:{products:{name:string}[]})=>b.products.map(p=>p.name)));}return [...new Set(names)];}
  await waitForCollector();
  const config=JSON.parse(await readFile(new URL('../automation.config.json',import.meta.url),'utf8'));
  const canPublish=config.publish===true&&!process.argv.includes('--local-only');
  if(!process.argv.includes('--translations-only')){
   let imagesGained=0;
   for(const m of MARKETS){
    const output=marketOutput(m.code);
    let report;try{report=JSON.parse(await readFile(new URL('latest.json',output),'utf8'));assertMarketSnapshot(report,m.code);}catch{continue;}
    const needsImages=report.boards.some((b:{products:{image_data?:unknown;image_url?:unknown}[]})=>b.products.some(p=>!safeImageData(p.image_data)&&safeImageUrl(p.image_url)));
    if(!needsImages)continue;
    await status({phase:'images',market:m.code});
    await runProjectTask('src/product-enrichment.ts',['--images-only','--from-snapshot','--cache-only','--market='+m.code,'--budget-ms=45000']).done;
    const reportLock=await acquireReportLocks([m.code]);
    try{
     const latest=JSON.parse(await readFile(new URL('latest.json',output),'utf8'));
     assertMarketSnapshot(latest,m.code);
     const updated=await attachProductDetails(latest);
     if(updated.product_details_version!==latest.product_details_version){
      await saveLatestReport(output,updated);
      imagesGained++;
     }
    }finally{await reportLock.close();}
   }
   if(imagesGained>0&&canPublish){
    await waitForCollector();
    await status({phase:'publishing-images',images_updated_markets:imagesGained});
    await runProjectTask('src/automation.ts',['--publish-only']).done;
   }
  }
  await waitForCollector();let names=await currentNames();
  await status({phase:'translating',total:names.length});
  const cachePath=new URL('../data/product-translations.json',import.meta.url),cacheLockPath=new URL('../data/.product-translations.lock',import.meta.url),cacheLock=await acquireRunLock(cacheLockPath);
  await cacheLock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));let result,interrupted=false,gained=0;
  try{
   const cache=await translationCache();
   const validCount=()=>Object.values(cache.entries).filter(t=>typeof t?.name==='string'&&usableTranslation(t.name,t)).length;
   const initialValid=validCount(),configured=Number(process.env.TRANSLATION_RUN_BUDGET_MS||900000),budget=Number.isFinite(configured)?Math.min(3600000,Math.max(60000,configured)):900000,deadline=Date.now()+budget;
   let progress={completed:0,total:names.length};const attempted=new Set<string>();let pending=names;
   while(pending.length){
   for(const name of pending)attempted.add(name);
   const round=await fillTranslationCache(pending,cache,{
    shouldStop:()=>Date.now()>=deadline,
    translate:async(batch,pass)=>{
     await waitForCollector();
     if(Date.now()>=deadline)return [];
     await status({pass:pass+1,batch_size:batch.length});
     if(pass===2||process.argv.includes('--spec-safe')){const records:Translation[]=[];for(const name of batch){const r=await translateTitleParts(name);if(r)records.push(r);}return records;}
     return translateBatch(batch);
    },
    checkpoint:async()=>{await atomicJson(cachePath,cache);await status({...progress,remaining:progress.total-progress.completed,phase:'translating'});},
    progress:()=>{progress={completed:names.filter(name=>usableTranslation(name,cache.entries[titleKey(name)])).length,total:names.length};console.log(`中文译名：${progress.completed}/${progress.total}。`);},
    error:message=>console.warn('本批待缩小重试：'+message)
   },process.argv.includes('--spec-safe')?[1,1]:undefined);
   if(round.interrupted){interrupted=true;break;}
   // 队列暂停期间若每日任务换了榜单，把新标题一起补上，避免重复启动被合并后漏掉新增商品。
   await waitForCollector();names=await currentNames();pending=names.filter(name=>!attempted.has(name));
   }
   const remaining=names.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)]));result={total:names.length,completed:names.length-remaining.length,remaining};
   gained=validCount()-initialValid;
   await status({completed:result.completed,total:result.total,remaining:result.remaining.length});
  }finally{await cacheLock.close();await unlink(cacheLockPath);}
  await waitForCollector();await status({phase:'applying'});
  for(const m of MARKETS){const reportLock=await acquireReportLocks([m.code]);
   try{
    const output=marketOutput(m.code),report=JSON.parse(await readFile(new URL('latest.json',output),'utf8'));
    assertMarketSnapshot(report,m.code);
    await saveLatestReport(output,await attachProductDetails(report));
   }
   finally{await reportLock.close();}
  }
  let publishCode=0;
  if(canPublish&&gained>0){
   await status({phase:'publishing'});
   publishCode=await runProjectTask('src/automation.ts',['--publish-only']).done;
  }
  const resume=shouldResumeTranslationQueue({interrupted,remainingCount:result.remaining.length,gained,specSafe:process.argv.includes('--spec-safe')});
  await status({phase:resume?'queued':result.remaining.length||publishCode?'partial':'complete',remaining:result.remaining.length,completed_at:new Date().toISOString(),publish_exit_code:publishCode});
  if(resume){const args=process.argv.slice(2).filter(a=>!a.startsWith('--after-ms='));if(!gained&&!args.includes('--spec-safe'))args.push('--spec-safe');const child=spawnProjectTask('src/translation-refresh.ts',[...args,'--after-ms=5000'],{stdio:'inherit',detached:process.platform!=='win32'});child.on('error',e=>console.error('补译续队列未能启动：'+e.message));child.unref();console.log(publishCode?'本轮发布未完成，但已保留本地译名并继续后台补译。':'本批已发布；剩余译名将自动续补。');}
  console.log(`译名已补齐 ${result.completed}/${result.total}；剩余 ${result.remaining.length}；发布退出码 ${publishCode}。`);
  if(!resume&&(result.remaining.length||publishCode))process.exitCode=2;
 }catch(error){await status({phase:'failed',error:(error as Error).message,completed_at:new Date().toISOString()});throw error;}
 finally{await lock.close();await unlink(lockPath);}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const after=Number(process.argv.find(a=>a.startsWith('--after-ms='))?.slice('--after-ms='.length)||0);
 if(!Number.isFinite(after)||after<0||after>60000)throw new Error('补译延迟参数无效。');
 if(after)await delay(after);
 await main().catch(error=>{console.error((error as Error).message);process.exitCode=1;});
}
