import {fileURLToPath} from 'node:url';
import {readFile,mkdir,unlink} from 'node:fs/promises';
import {MARKETS,assertMarketSnapshot,marketFromArgs,marketInfo,marketOutput,rankingsRoot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {shouldRetryCollection,freshSnapshots} from './automation-model.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {dailyPipeline} from './daily-pipeline.ts';
import {resolveSunBrowserProfile,pinnedSunBrowserEnvironment,usesPinnedSunBrowser} from './browser.ts';
import {atomicJson} from './atomic-file.ts';
import {prepareRankTabs} from './ranking-source.ts';
import {runProjectTask} from './project-task.ts';
import {beijingDay,validateMarketReference} from './market-gmv.ts';
import {fxCurrencies} from './pricing-reference.ts';
import {dateKey} from './ranking-model.ts';

export async function shouldSkipReferenceChecks(args:string[],root=rankingsRoot,now=new Date()):Promise<boolean>{
 if(args.includes('--rankings-only')||args.includes('--skip-reference'))return true;
 if(!args.includes('--resume-categories')&&!args.includes('--resume-today'))return false;
 const today=beijingDay(now);
 try{
  const gmv=JSON.parse(await readFile(new URL('market-gmv-reference.json',root),'utf8'));
  validateMarketReference(gmv);
  if(gmv.check_status!=='verified'||!gmv.verified_at||beijingDay(new Date(gmv.verified_at))!==today)return false;
  const pricing=JSON.parse(await readFile(new URL('pricing-reference.json',root),'utf8'));
  if(!pricing?.checked_at||dateKey(new Date(pricing.checked_at))!==today)return false;
  if(Object.keys(pricing.fx_errors||{}).length)return false;
  for(const code of fxCurrencies)if(!pricing.rates?.[code]?.rate)return false;
  if(MARKETS.some(m=>pricing.freight_checks?.[m.code]?.status!=='verified'))return false;
  if(MARKETS.some(m=>pricing.tax_checks?.[m.code]?.goods?.status!=='verified'||pricing.tax_checks?.[m.code]?.service?.status!=='verified'))return false;
  return true;
 }catch{return false;}
}

export function resolveRunMarkets(args:string[],config:{markets?:string[]}){
 const detailsMode=args.includes('--details-only')||args.includes('--resume-details');
 const selected=args.some(a=>a==='--market'||a.startsWith('--market='));
 return selected?[marketFromArgs(args)]:detailsMode?['SG']:(config.markets||['SG']).map((code:string)=>marketInfo(code).code);
}

async function main(){
 const root=new URL('../',import.meta.url),args=process.argv.slice(2),config=JSON.parse(await readFile(new URL('ranking.config.json',root),'utf8'));
 const rankingsOnly=args.includes('--rankings-only');
 if(rankingsOnly&&args.some(arg=>arg==='--resume-categories'||arg==='--resume-details'||arg==='--details-only'))throw new Error('仅采总榜模式不能与补采模式一起使用。');
 const markets=resolveRunMarkets(args,config);
 const concurrency=config.collectionConcurrency??5;
 if(!Number.isInteger(concurrency)||concurrency<1||concurrency>5||new Set(markets).size!==markets.length||config.dataSource!=='seller_center_only')throw new Error('并行采集仅支持五国固定标签、卖家中心来源及 1–5 的并行数。');
 await mkdir(rankingsRoot,{recursive:true});
 const path=new URL('.batch.lock',rankingsRoot),lock=await acquireRunLock(path),started=new Date().toISOString();
 await lock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));
 try{
  const profile=usesPinnedSunBrowser()?await resolveSunBrowserProfile():(await prepareRankTabs(markets)).profile;
  const env={...process.env,...pinnedSunBrowserEnvironment(profile)};
  const logDir=new URL('logs/parallel-'+started.replaceAll(/[:.]/g,'-')+'/',rankingsRoot);await mkdir(logDir,{recursive:true});
  function run(file:string,parameters:string[]=[],market?:string){
   return runProjectTask(file,parameters,{
    env,log:market?new URL(market+'.log',logDir):undefined,
    onOutput:chunk=>process.stdout.write(market?chunk.replace(/^(?=.)/gm,'['+market+'] '):chunk),
   }).done;
  }
  let marketReferenceCode=0,referenceCode=0;
  const skipReference=await shouldSkipReferenceChecks(args,rankingsRoot);
  if(skipReference){
   if(!rankingsOnly)console.log('今日全市场 GMV、汇率、头程与税费基准已核验，续采跳过重复刷新。');
  }else{
   console.log('先核对全市场 GMV 报告基准、五国汇率、官方头程与税费，再采集商品榜单。');
   marketReferenceCode=await run('src/market-gmv-refresh.ts');
   if(marketReferenceCode!==0)console.warn('全市场 GMV 资料未完成新核验，将保留原报告基准并显示状态。');
   referenceCode=await run('src/pricing-refresh.ts');
  }
  const nextArgs=args.filter((a,i)=>a!=='--market'&&!a.startsWith('--market=')&&args[i-1]!=='--market'&&!['--no-enrichment','--defer-ai','--rankings-only','--skip-reference','--publish','--force-categories'].includes(a));
  if(rankingsOnly)nextArgs.push('--skip-categories');
  let statusWrites=Promise.resolve();
  let startedMarkets=0;
  const skippedResumeMarkets=new Set<string>();
  const states=await dailyPipeline(markets,{
   collect:async market=>{
    if(args.includes('--resume-categories')&&!args.includes('--force-categories')){
     try{
      const existing=JSON.parse(await readFile(new URL('latest.json',marketOutput(market)),'utf8'));
      if(existing?.report_date===beijingDay()&&!existing.failure&&existing.coverage?.official_boards_complete&&existing.coverage?.categories_complete){
       assertMarketSnapshot(existing,market);
       skippedResumeMarkets.add(market);
       console.log('['+market+'] 今日总榜与全部类目已完整，跳过重复续采。');
       return {code:existing.status==='complete'?0:2,sourceGeneratedAt:existing.generated_at};
      }
     }catch{}
    }
    if(concurrency===1&&startedMarkets++>0){console.log('['+market+'] 串行错峰等待 5 秒后再切换下一国家采集，降低风控概率。');await delay(5000);}
    const began=new Date().toISOString(),parameters=[...nextArgs,'--defer-ai','--market='+market];
    let code=await run('src/daily.ts',parameters,market);
    if(code===1){
     let error='';try{error=JSON.parse(await readFile(new URL('refresh-status.json',marketOutput(market)),'utf8')).error||'';}catch{}
     if(shouldRetryCollection(code,error)){console.warn('['+market+'] 临时加载异常，等待 5 秒后重试一次（保留今日已完成分榜）。');await delay(5000);const retryParameters=parameters.includes('--resume-today')||args.includes('--resume-categories')?parameters:[...parameters,'--resume-today'];code=await run('src/daily.ts',retryParameters,market);}
    }
    let report;try{report=JSON.parse(await readFile(new URL('latest.json',marketOutput(market)),'utf8'));}catch{}
    let state;try{state=JSON.parse(await readFile(new URL('refresh-status.json',marketOutput(market)),'utf8'));}catch{}
    const error=state?.error;
    if(args.includes('--resume-categories') && [0,2].includes(code) && state?.run_id>=began && state.source_generated_at===report?.generated_at){
     assertMarketSnapshot(report,market);
     return {code:report.status==='partial'?2:code,error,sourceGeneratedAt:report.generated_at};
    }
    if(!rankingsOnly&&code===0&&report?.status==='partial')code=2;
    return {code,error,sourceGeneratedAt:freshSnapshots([report],[market],began).length?report.generated_at:undefined};
   },
   ...(!rankingsOnly?{summarize:async(market:string,source:string)=>{
    if(skippedResumeMarkets.has(market)){
     try{const r=JSON.parse(await readFile(new URL('latest.json',marketOutput(market)),'utf8'));if(r?.daily_summary?.status==='ok'&&r.daily_summary.source_generated_at===source)return 0;}catch{}
    }
    console.log('['+market+'] 进入本机 DeepSeek 单一总结队列。');
    return run('src/dashboard.ts',['--market='+market,'--force-ai','--expected-source='+source],market);
   }}:{}),
   ...(!rankingsOnly&&!args.includes('--no-enrichment')?{enrich:async(market:string,source:string)=>skippedResumeMarkets.has(market)?0:run('src/product-enrichment.ts',['--daily','--from-snapshot','--market='+market,'--expected-source='+source],market)}:{}),
   progress:states=>{const snapshot={started_at:started,updated_at:new Date().toISOString(),pid:process.pid,concurrency,log_directory:fileURLToPath(logDir),markets:states};statusWrites=statusWrites.then(()=>atomicJson(new URL('parallel-status.json',rankingsRoot),snapshot));}
  },concurrency);
  await statusWrites;
  for(const state of states)console.log(`${state.market}：${state.phase}${state.error?'（'+state.error+'）':''}`);
  await atomicJson(new URL('parallel-status.json',rankingsRoot),{started_at:started,updated_at:new Date().toISOString(),completed_at:new Date().toISOString(),pid:process.pid,concurrency,log_directory:fileURLToPath(logDir),markets:states});
  let publishCode=0;
  if(args.includes('--publish')&&states.some(s=>s.phase!=='failed')){
   console.log('采集完成，按 --publish 参数发布至 Cloudflare 并同步本地网页…');
   publishCode=await run('src/automation.ts',['--publish-only']);
   if(publishCode===0)await run('src/refresh-report.ts');
  }
  const completedPhase=rankingsOnly?'rankings-ready':'complete';
  process.exitCode=states.every(s=>s.phase==='failed')?1:states.every(s=>s.phase===completedPhase)&&referenceCode===0&&marketReferenceCode===0&&publishCode===0?0:2;
 }finally{await lock.close();await unlink(path);}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 await main().catch(error=>{console.error(error instanceof Error?error.message:'并行任务未完成。');process.exitCode=1;});
}
