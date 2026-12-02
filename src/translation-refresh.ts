import {mkdir,readFile,unlink} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {MARKETS,marketOutput,rankingsRoot,assertMarketSnapshot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {acquireReportLocks} from './report-lock.ts';
import {translationCache,detailCache,translateBatch,translateTitleParts,attachProductDetails,titleKey,usableTranslation,safeImageUrl,safeImageData} from './product-details.ts';
import type {Translation} from './product-details.ts';
import {fillTranslationCache,isCoolingDown,recordTranslationFailure,clearTranslationFailure,type TranslationFailure} from './translation-queue.ts';
import {atomicJson} from './atomic-file.ts';
import {saveLatestReport} from './refresh-report.ts';
import {runProjectTask,spawnProjectTask} from './project-task.ts';

export function shouldResumeTranslationQueue(options:{interrupted:boolean;remainingCount:number;gained:number;specSafe:boolean}){
 return !!(options.interrupted&&options.remainingCount>0&&(options.gained>0||!options.specSafe));
}
export function translationBatchNote(options:{canPublish:boolean;gained:number;publishCode:number}){
 if(!options.canPublish)return '已保留本机译名，继续后台补译（未发布线上）。';
 if(options.gained<=0)return '本轮未新增有效译名，已跳过发布，继续后台补译。';
 return options.publishCode?'本轮发布未完成，但已保留本地译名并继续后台补译。':'本批已发布；剩余译名将自动续补。';
}

async function isLockActive(lockPath: URL): Promise<boolean> {
 try {
  const pid = JSON.parse(await readFile(lockPath, 'utf8')).pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
 } catch {
  return false;
 }
}
export async function isCollectorBusy(root = rankingsRoot, markets = MARKETS.map(m => m.code)): Promise<boolean> {
 try {
  const s = JSON.parse(await readFile(new URL('automation-status.json', root), 'utf8'));
  if (!s?.completed_at && Number.isSafeInteger(s?.pid) && s.pid > 0) {
   try { process.kill(s.pid, 0); return true; }
   catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true; }
  }
 } catch {}
 if (await isLockActive(new URL('.batch.lock', root))) return true;
 for (const code of markets) {
  if (await isLockActive(new URL(`.report-${code}.lock`, root))) return true;
 }
 return false;
}
async function waitForCollector(){
 for(let i=0;i<720;i++){
  if(!await isCollectorBusy())return;
  await delay(5000);
 }
 throw new Error('采集任务仍在运行，译名队列稍后重试，不抢占每日 AI 总结。');
}
async function withDeferredReportLock<T>(code:string,fn:()=>Promise<T>):Promise<T>{
 for(let attempt=0;;attempt++){
  await waitForCollector();
  try{
   const lock=await acquireReportLocks([code]);
   try{return await fn();}finally{await lock.close();}
  }catch(error){
   const message=error instanceof Error?error.message:'';
   if(attempt<12&&/仍在运行|正在变化/.test(message)){await delay(5000);continue;}
   throw error;
  }
 }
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
    await withDeferredReportLock(m.code,async()=>{
     const latest=JSON.parse(await readFile(new URL('latest.json',output),'utf8'));
     assertMarketSnapshot(latest,m.code);
     const updated=await attachProductDetails(latest);
     if(updated.product_details_version!==latest.product_details_version){
      await saveLatestReport(output,updated);
      imagesGained++;
     }
    });
   }
   if(imagesGained>0&&canPublish){
    await waitForCollector();
    await status({phase:'publishing-images',images_updated_markets:imagesGained});
    await runProjectTask('src/automation.ts',['--publish-only']).done;
   }
  }
  await waitForCollector();let names=await currentNames();
  await status({phase:'translating',total:names.length});
  const cachePath=new URL('../data/product-translations.json',import.meta.url),failurePath=new URL('../data/product-translation-failures.json',import.meta.url),cacheLockPath=new URL('../data/.product-translations.lock',import.meta.url),cacheLock=await acquireRunLock(cacheLockPath);
  await cacheLock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));let result,interrupted=false,gained=0;
  const retryFailed=process.argv.includes('--retry-failed');
  let failures=await detailCache<TranslationFailure>('product-translation-failures.json');
  try{
   const cache=await translationCache();
   for(const name of names)if(usableTranslation(name,cache.entries[titleKey(name)]))clearTranslationFailure(failures,name);
   const validCount=()=>Object.values(cache.entries).filter(t=>typeof t?.name==='string'&&usableTranslation(t.name,t)).length;
   const initialValid=validCount(),configured=Number(process.env.TRANSLATION_RUN_BUDGET_MS||900000),budget=Number.isFinite(configured)?Math.min(3600000,Math.max(60000,configured)):900000,deadline=Date.now()+budget;
   let progress={completed:validCount(),total:names.length},lastLoggedDone=-1,lastRejectReason='';
   const attempted=new Set<string>();
   const coolingInitial=names.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)])&&!retryFailed&&isCoolingDown(failures.entries[titleKey(name)],name));
   if(coolingInitial.length)console.log(`跳过冷却中难译标题 ${coolingInitial.length} 条（记录见 data/product-translation-failures.json，可在 data/product-translation-reviews.json 人工补录或加 --retry-failed 重试）。`);
   let pending=names.filter(name=>retryFailed||!isCoolingDown(failures.entries[titleKey(name)],name));
   while(pending.length){
   for(const name of pending)attempted.add(name);
   const round=await fillTranslationCache(pending,cache,{
    shouldStop:()=>Date.now()>=deadline,
    translate:async(batch,pass)=>{
     await waitForCollector();
     if(Date.now()>=deadline)return [];
     await status({pass:pass+1,batch_size:batch.length});
     lastRejectReason='';
     if(pass===2||process.argv.includes('--spec-safe')){const records:Translation[]=[];for(const name of batch){const r=await translateTitleParts(name,{onFailure:reason=>{lastRejectReason=reason;}});if(r)records.push(r);}return records;}
     return translateBatch(batch);
    },
    onItemSuccess:name=>clearTranslationFailure(failures,name),
    onItemFailed:(name,reason,finalPass)=>{
     const detail=lastRejectReason||reason;lastRejectReason='';
     if(!finalPass)return;
     const entry=recordTranslationFailure(failures,name,detail);
     console.warn(entry.cooldown_until?`[译名冷却] ${name.slice(0,60)}：${entry.last_error}（连续失败 ${entry.attempts} 次，暂停 24 小时）`:`[译名待核对] ${name.slice(0,60)}：${entry.last_error}（第 ${entry.attempts}/3 次）`);
    },
    checkpoint:async()=>{
     await Promise.all([atomicJson(cachePath,cache),atomicJson(failurePath,failures)]);
     const coolingCount=names.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)])&&isCoolingDown(failures.entries[titleKey(name)],name)).length;
     await status({...progress,remaining:progress.total-progress.completed,cooling_down:coolingCount,phase:'translating'});
    },
    progress:()=>{
     const doneCount=names.filter(name=>usableTranslation(name,cache.entries[titleKey(name)])).length;
     progress={completed:doneCount,total:names.length};
     if(doneCount!==lastLoggedDone){lastLoggedDone=doneCount;console.log(`中文译名：${progress.completed}/${progress.total}。`);}
    },
    error:message=>console.warn('本批待缩小重试：'+message)
   },process.argv.includes('--spec-safe')?[1,1]:undefined);
   if(round.interrupted){interrupted=true;break;}
   // 队列暂停期间若每日任务换了榜单，把新标题一起补上，避免重复启动被合并后漏掉新增商品。
   await waitForCollector();names=await currentNames();pending=names.filter(name=>!attempted.has(name)&&(retryFailed||!isCoolingDown(failures.entries[titleKey(name)],name)));
   }
   await atomicJson(failurePath,failures);
   const remaining=names.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)]));result={total:names.length,completed:names.length-remaining.length,remaining};
   gained=validCount()-initialValid;
   const coolingNow=remaining.filter(name=>!retryFailed&&isCoolingDown(failures.entries[titleKey(name)],name)).length;
   await status({completed:result.completed,total:result.total,remaining:result.remaining.length,cooling_down:coolingNow});
  }finally{await cacheLock.close();await unlink(cacheLockPath);}
  await waitForCollector();await status({phase:'applying'});
  for(const m of MARKETS){await withDeferredReportLock(m.code,async()=>{
    const output=marketOutput(m.code),report=JSON.parse(await readFile(new URL('latest.json',output),'utf8'));
    assertMarketSnapshot(report,m.code);
    await saveLatestReport(output,await attachProductDetails(report));
   });
  }
  let publishCode=0;
  if(canPublish&&gained>0){
   await status({phase:'publishing'});
   publishCode=await runProjectTask('src/automation.ts',['--publish-only']).done;
  }
  const activeRemaining=result.remaining.filter(name=>retryFailed||!isCoolingDown(failures.entries[titleKey(name)],name));
  const coolingDownCount=result.remaining.length-activeRemaining.length;
  const resume=shouldResumeTranslationQueue({interrupted,remainingCount:activeRemaining.length,gained,specSafe:process.argv.includes('--spec-safe')});
  await status({phase:resume?'queued':result.remaining.length||publishCode?'partial':'complete',remaining:result.remaining.length,cooling_down:coolingDownCount,completed_at:new Date().toISOString(),publish_exit_code:publishCode});
  if(resume){const args=process.argv.slice(2).filter(a=>!a.startsWith('--after-ms='));if(!gained&&!args.includes('--spec-safe'))args.push('--spec-safe');const child=spawnProjectTask('src/translation-refresh.ts',[...args,'--after-ms=5000'],{stdio:'inherit',detached:process.platform!=='win32'});child.on('error',e=>console.error('补译续队列未能启动：'+e.message));child.unref();console.log(translationBatchNote({canPublish,gained,publishCode}));}
  console.log(`译名已补齐 ${result.completed}/${result.total}；剩余 ${result.remaining.length}${coolingDownCount?`（其中 ${coolingDownCount} 条进入冷却待人工核对）`:''}；发布退出码 ${publishCode}。`);
  if(!resume&&(activeRemaining.length||publishCode))process.exitCode=2;
 }catch(error){await status({phase:'failed',error:(error as Error).message,completed_at:new Date().toISOString()});throw error;}
 finally{await lock.close();await unlink(lockPath);}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const after=Number(process.argv.find(a=>a.startsWith('--after-ms='))?.slice('--after-ms='.length)||0);
 if(!Number.isFinite(after)||after<0||after>60000)throw new Error('补译延迟参数无效。');
 if(after)await delay(after);
 await main().catch(error=>{console.error((error as Error).message);process.exitCode=1;});
}
