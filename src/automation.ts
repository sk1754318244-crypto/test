import {appendFile,mkdir,readFile,unlink,open} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {pinnedSunBrowserEnvironment} from './browser.ts';
import {ollamaEndpoint} from './daily-summary.ts';
import {MARKETS,marketFromArgs,marketOutput,assertMarketSnapshot,rankingsRoot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {acquireReportLocks} from './report-lock.ts';
import {prepareRankTabs} from './ranking-source.ts';
import {atomicJson} from './atomic-file.ts';
import {deploymentUrl,freshSnapshots,publicationDecision,hasFreshPricingReference,websiteDataStatus,automationCompletion,classifyWranglerCheckError,type AutomationState} from './automation-model.ts';
import {beijingTimestamp} from './publication-model.ts';
import {dateKey} from './ranking-model.ts';
import {runProjectTask,spawnProjectTask} from './project-task.ts';
import {pruneAllRankings} from './report-cleanup.ts';

async function main(){
const root=fileURLToPath(new URL('../',import.meta.url)),args=process.argv.slice(2);
const config=JSON.parse(await readFile(join(root,'automation.config.json'),'utf8'));
const ranking=JSON.parse(await readFile(join(root,'ranking.config.json'),'utf8'));
const statePath=new URL('automation-status.json',rankingsRoot);
const wrangler=join(root,'node_modules/wrangler/bin/wrangler.js');
const command=args[0]==='status'?'status':args[0]==='check'?'check':'run';
const publish=args.includes('--local-only')?false:config.publish===true;
const rankingsOnly=args.includes('--rankings-only');
const resumeCategories=args.includes('--resume-categories');
const resumeToday=args.includes('--resume-today');
const skipCategories=rankingsOnly||args.includes('--skip-categories');
const selected=args.some(a=>a==='--market'||a.startsWith('--market='));
const markets=selected?[marketFromArgs(args)]:MARKETS.filter(m=>(ranking.markets||['SG']).includes(m.code)).map(m=>m.code);
const allowed=['--local-only','--publish-only','--no-enrichment','--rankings-only','--skip-categories','--resume-categories','--resume-today','--force-categories','--market'];
for(let i=command==='run'?0:1;i<args.length;i++){
  if(args[i]==='--market'){i++;continue;}
  if(!allowed.includes(args[i]!)&&!args[i]!.startsWith('--market='))throw new Error('不支持的选项：'+args[i]);
}
if(!markets.length)throw new Error('未配置采集国家。');
if(rankingsOnly&&args.includes('--publish-only'))throw new Error('仅采总榜模式不能与仅发布模式一起使用。');
if(args.includes('--skip-categories')&&args.includes('--publish-only'))throw new Error('跳过类目模式不能与仅发布模式一起使用。');
if(resumeCategories&&(rankingsOnly||args.includes('--skip-categories')||args.includes('--publish-only')))throw new Error('类目续采模式不能与跳过类目或仅发布模式一起使用。');
if(resumeToday&&(args.includes('--publish-only')||resumeCategories))throw new Error('--resume-today 不能与仅发布或 --resume-categories 同时使用。');
if(!/^[a-z0-9-]+$/.test(config.projectName)||!/^[a-f0-9]{32}$/.test(config.accountId)||config.branch!=='main')throw new Error('自动发布目标配置无效，请核对 automation.config.json。');

async function reports(){return await Promise.all(MARKETS.map(async m=>{try{return JSON.parse(await readFile(new URL('latest.json',marketOutput(m.code)),'utf8'));}catch{return {market:m.code};}}));}
if(command==='status'){
  let active=false;
  let publishingThisRun=false;
  try{
    const state:AutomationState=JSON.parse(await readFile(statePath,'utf8'));
    if(!state.completed_at){try{process.kill(state.pid,0);active=true;}catch{}}
    publishingThisRun=active&&state.publish;
    console.log(JSON.stringify({...state,running:active,...(!state.completed_at&&!active?{notice:'上次进程已退出，请查看日志；再次启动会回收旧锁。'}:{})},null,2));
  }catch{console.log('自动化脚本尚未运行。');}
  try{const batch=JSON.parse(await readFile(new URL('parallel-status.json',rankingsRoot),'utf8'));const phases:Record<string,string>={pending:'等待采集',collecting:'正在采集','rankings-ready':'近7天和30天总榜已保存，类目与日报待补',queued:'本机榜单已保存，等待 AI 总结',analyzing:'本机 AI 总结中',enriching:'合并本机缓存',complete:'本机数据与总结已完成',partial:'本机有效数据已保存，部分字段或总结待完成',failed:'本轮未取得新榜单'};console.log(`最近并行批次：${beijingTimestamp(batch.started_at)}（北京时间）；并行数 ${batch.concurrency}；日志 ${batch.log_directory}`);for(const m of batch.markets)console.log(m.market+' 本机进度：'+(phases[m.phase]||m.phase)+(m.error?'（'+m.error+'）':''));}catch{}
  let receipt:{deployed_at?:string}|null=null;
  try{receipt=JSON.parse(await readFile(new URL('publication-status.json',rankingsRoot),'utf8'));}catch{}
  console.log(receipt?.deployed_at?'网站最近发布：'+beijingTimestamp(receipt.deployed_at)+'（北京时间）':'网站最近发布：暂无成功上传回执。');
  const descriptions={current:'与最近成功发布的版本一致',pending:publishingThisRun?'本机有更新，等待本轮统一发布':'本机有更新尚未发布，可运行 npm run auto -- --publish-only',unknown:'暂无可核对的发布回执', 'local-unavailable':'本机暂无有效快照'};
  for(const s of websiteDataStatus(await reports(),receipt,MARKETS.map(m=>m.code)))console.log(`${s.market} 网站数据：${descriptions[s.state]}；本机采集日 ${s.local_date||'未知'}；已发布采集日 ${s.published_date||'未知'}${s.published_date&&s.published_date!==dateKey()?'（仍为旧采集日）':''}。`);
  try{const t=JSON.parse(await readFile(new URL('translation-status.json',rankingsRoot),'utf8'));console.log(`后台译名：${t.phase}；${t.completed}/${t.total}；剩余 ${t.remaining??'处理中'}${t.cooling_down?`（含冷却待人工核对 ${t.cooling_down}）`:''}`);}catch{}
  for(const m of MARKETS){try{const s=JSON.parse(await readFile(new URL('refresh-status.json',marketOutput(m.code)),'utf8'));console.log(`${m.name}：${s.step}（${s.updated_at}）`);}catch{console.log(m.name+'：暂无采集进度。');}}
  process.exit(0);
}

let logFile='',interrupted=false,currentChild:ReturnType<typeof spawnProjectTask>|undefined;
function signalChild(signal:NodeJS.Signals){
  if(!currentChild?.pid)return;
  try{
    if(process.platform==='win32')currentChild.kill(signal);
    else process.kill(-currentChild.pid,signal);
  }catch{}
}
function stop(){interrupted=true;signalChild('SIGTERM');}
process.once('SIGINT',stop);process.once('SIGTERM',stop);
const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_ACCOUNT_ID:config.accountId};
async function run(file:string,parameters:string[]=[],timeout=4*3600_000,quiet=false){
  if(interrupted)throw new Error('任务已停止。');
  let output='',timedOut=false,forceTimer:ReturnType<typeof setTimeout>|undefined;
  const {child,done}=runProjectTask(file,parameters,{
    env,log:logFile,detached:process.platform!=='win32',
    onOutput(value){
      if(!quiet)process.stdout.write(value);
      output=(output+value).slice(-200_000);
    },
  });
  currentChild=child;
  const timer=setTimeout(()=>{
    timedOut=true;
    signalChild('SIGTERM');
    forceTimer=setTimeout(()=>signalChild('SIGKILL'),10000).unref();
  },timeout).unref();
  const clearTask=()=>{
    currentChild=undefined;
    clearTimeout(timer);
    clearTimeout(forceTimer);
  };
  child.once('close',clearTask);
  try{
    const code=await done;
    if(interrupted)throw new Error('任务已停止；此前有效数据保留。');
    if(timedOut)throw new Error(`${file.endsWith('/wrangler.js')?'Cloudflare '+parameters.slice(0,3).join(' '):file} 超过最长运行时间，已停止；此前有效数据保留。`);
    return {code,output};
  }finally{
    clearTask();
  }
}
async function requireSuccess(file:string,parameters:string[]=[],timeout?:number){const r=await run(file,parameters,timeout);if(r.code!==0)throw new Error('步骤失败：'+file+'（退出码 '+r.code+'），详见日志。');return r;}
async function preflight(collection:boolean){
  if(collection){
    let profile,tabs;
    for(let attempt=0;;attempt++){
      try{({profile,tabs}=await prepareRankTabs(markets));break;}
      catch(error){
        const msg=error instanceof Error?error.message:String(error);
        if(command==='run'&&attempt===0&&/Local API 尚未就绪|无法连接 AdsPower Local API/.test(msg)){
          console.warn('AdsPower 尚未完全就绪（可能刚从休眠唤醒），等待 30 秒后复试连接一次…');
          await delay(30000);
          continue;
        }
        throw new Error(`${msg}（ADSPOWER_API_KEY=${process.env.ADSPOWER_API_KEY?'已配置':'未配置'}，ADSPOWER_PROFILE_ID=${process.env.ADSPOWER_PROFILE_ID?'已配置':'未配置'}）`);
      }
    }
    Object.assign(env,pinnedSunBrowserEnvironment(profile));
    console.log('AdsPower：已连接目标 SunBrowser 环境。');
    if(command==='check'&&tabs.some(tab=>!tab.ready))throw new Error('部分国家榜单标签未就绪，请处理上方提示后重试；本次没有采集或发布。');
    if(rankingsOnly)return;
    const endpoint=ollamaEndpoint(process.env.OLLAMA_BASE_URL||'http://127.0.0.1:11434'),model=process.env.OLLAMA_MODEL||'deepseek-r1:8b';
    if(/:cloud(?:$|[-/])/i.test(model))throw new Error('自动任务仅使用本机模型，不能使用 :cloud 模型。');
    try{const r=await fetch(new URL('/api/tags',endpoint),{signal:AbortSignal.timeout(5000),redirect:'error'});const data=await r.json() as {models?:{name:string;model:string}[]};if(!r.ok||!data.models?.some(m=>m.name===model||m.model===model))throw new Error('未找到所选本机模型');console.log('Ollama：所选本机模型可用。');}catch{console.warn('Ollama 暂不可用：仍会采集榜单，AI 缺失会如实标注，不调用云端模型。');}
  }
}
async function checkPublication(){
  const maxAttempts=3;
  for(let attempt=1;attempt<=maxAttempts;attempt++){
    let code=1,output='',timedOut=false;
    try{
      ({code,output}=await run(wrangler,['pages','deployment','list','--project-name',config.projectName,'--json'],60000,true));
    }catch(error){
      const msg=error instanceof Error?error.message:String(error);
      if(/停止|中断/.test(msg)&&!/超过最长运行时间/.test(msg))throw error;
      output=msg;timedOut=/超过最长运行时间|timeout/i.test(msg);
    }
    if(code===0){console.log('Cloudflare：现有发布授权可用。');return;}
    const classified=classifyWranglerCheckError(output,timedOut);
    if(classified.retryable&&attempt<maxAttempts){
      console.warn(`Cloudflare 发布检查遇${classified.kind==='timeout'?'超时':'网络波动'}，3 秒后第 ${attempt+1}/${maxAttempts} 次重试（保留现有授权）…`);
      await delay(3000);
      continue;
    }
    throw new Error(classified.message);
  }
}
if(command==='check'){
  try{await preflight(!args.includes('--publish-only'));if(publish)await checkPublication();console.log('运行条件检查通过。');}catch(error){console.error((error as Error).message);process.exitCode=1;}
}else{
  await mkdir(new URL('logs/',rankingsRoot),{recursive:true});
  const lockPath=new URL('.automation.lock',rankingsRoot),lock=await acquireRunLock(lockPath);
  const started=new Date().toISOString();logFile=fileURLToPath(new URL('logs/auto-'+started.replaceAll(/[:.]/g,'-')+'.log',rankingsRoot));
  let state:AutomationState={run_id:started,pid:process.pid,started_at:started,updated_at:started,phase:'checking',step:args.includes('--publish-only')?'准备发布现有快照':'检查 AdsPower 与卖家中心榜单标签',log_file:logFile,markets,publish};
  const update=async(patch:Partial<AutomationState>)=>{state={...state,...patch,updated_at:new Date().toISOString()};await atomicJson(statePath,state);await appendFile(logFile,'\n['+state.updated_at+'] '+state.step+(patch.error?'\n错误详情：'+patch.error:'')+'\n');console.log(state.step);};
  try{
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));await update({});
    await preflight(!args.includes('--publish-only'));
    let partial=false;
    if(!args.includes('--publish-only')){
      await update({phase:'collecting',step:rankingsOnly?'正在采集近7天和30天总榜；类目和日报可后补。':resumeCategories?'正在复用今日已采总榜并批量续采缺失类目与 AI 日报…':skipCategories?'正在仅采集近7天和30天总榜并生成 AI 日报（跳过实时类目并自动回填缓存）。':'Playwright 正在自动采集；各国进度见 npm run auto:status 和日志。'});
      const options=selected?['--market='+markets[0]]:[];if(args.includes('--no-enrichment'))options.push('--no-enrichment');
      if(rankingsOnly)options.push('--rankings-only');
      else if(resumeCategories){options.push('--resume-categories');if(args.includes('--force-categories'))options.push('--force-categories');}
      else if(resumeToday)options.push('--resume-today');
      else if(skipCategories)options.push('--skip-categories');
      let result=await run('src/daily-run.ts',options);
      if(!interrupted&&!rankingsOnly&&!resumeCategories&&result.code!==0){
        const maxAutoResume=2;
        for(let retryRound=1;retryRound<=maxAutoResume&&!interrupted&&result.code!==0;retryRound++){
          let incomplete:string[]=[];
          try{
            const batch=JSON.parse(await readFile(new URL('parallel-status.json',rankingsRoot),'utf8')) as {markets?:{market:string;phase:string;error?:string}[]};
            incomplete=(batch.markets||[])
              .filter(m=>(markets as string[]).includes(m.market) && m.phase!=='complete' && !/验证|登录|限流|captcha|verify|401|403|429/i.test(m.error||''))
              .map(m=>m.market);
          }catch{}
          if(!incomplete.length)break;
          await update({phase:'collecting',step:`第 ${retryRound}/${maxAutoResume} 次自动补采未完成国家：${incomplete.join('、')}`});
          await delay(10000);
          for(const m of incomplete){
            if(interrupted)break;
            const retryOpts=['--resume-today','--market='+m];
            if(args.includes('--no-enrichment'))retryOpts.push('--no-enrichment');
            if(skipCategories)retryOpts.push('--skip-categories');
            await run('src/daily-run.ts',retryOpts);
          }
          const latestReports=await reports();
          const nowFresh=freshSnapshots(latestReports,markets,started);
          const allComplete=nowFresh.length===markets.length && latestReports.filter(r=>markets.includes(r.market)).every(r=>r.status==='complete');
          result={...result,code:allComplete?0:nowFresh.length?2:1};
        }
      }
      const fresh=freshSnapshots(await reports(),markets,started,{acceptCategoryResume:resumeCategories}),decision=publicationDecision(result.code,fresh,markets,publish);partial=decision.partial;
      await update({collection_exit_code:result.code,fresh_markets:fresh,step:decision.reason+(publish?' 正在准备网站发布，尚未完成上传。':' 仅保存本机数据。')});
      console.log('本轮取得新榜单：'+(fresh.join('、')||'无')+'。');
      const missing=markets.filter(m=>!fresh.includes(m));
      if(missing.length)console.log('本轮未取得新榜单，保留旧快照：'+missing.join('、')+'。');
      if(!fresh.length){
        let reference;try{reference=JSON.parse(await readFile(new URL('pricing-reference.json',rankingsRoot),'utf8'));}catch{}
        if(!hasFreshPricingReference(reference,started))throw new Error(decision.reason);
        partial=true;await update({reference_only:true,step:'商品榜本次未更新；仅发布新取得的汇率或已核验官方资料，商品采集时间保持原值。'});
      }
    }
    if(publish){
      await update({phase:'preparing',step:'检查 Cloudflare 发布条件，已取得的本机快照可独立使用。'});
      await checkPublication();
      // 冻结准备/构建/上传期间的数据；与手动采集共用浏览器报告锁。
      const publicationLock=await acquireReportLocks(MARKETS.map(m=>m.code));
      try{
      for(const report of await reports())assertMarketSnapshot(report,report.market);
      await update({phase:'preparing',step:'准备各国有效快照，保留失败国家的上次有效数据。'});
      await requireSuccess('scripts/prepare-site.mjs');
      await update({phase:'building',step:'构建包含登录保护的线上网页。'});await requireSuccess('src/site-build.ts');
      await update({phase:'publishing',step:'通过 Wrangler 发布到现有 Cloudflare 网站。'});
      const result=await requireSuccess(wrangler,['pages','deploy','dist','--project-name',config.projectName,'--branch',config.branch,'--commit-dirty=true','--commit-message','Scheduled local collector '+started],10*60_000);
      const url=deploymentUrl(result.output,config.projectName);if(!url)throw new Error('上传步骤未返回部署地址，请检查日志及 Cloudflare 发布状态。');
      const snapshots=await Promise.all(MARKETS.map(async m=>JSON.parse(await readFile(new URL((m.code==='SG'?'':m.slug+'/')+'version.json',new URL('../dist/',import.meta.url)),'utf8'))));
      await atomicJson(new URL('publication-status.json',rankingsRoot),{deployed_at:new Date().toISOString(),deployment_url:url,snapshots});
      await update({deployment_url:url});
      }finally{await publicationLock.close();}
      await run('src/refresh-report.ts');
    }
    const completion=automationCompletion(publish,partial,state.reference_only===true,'https://'+config.projectName+'.pages.dev/');
    await update({phase:partial?'partial':'complete',step:completion+(rankingsOnly&&!state.reference_only?' 近7天和30天总榜已保存，类目与日报待补。':skipCategories&&!rankingsOnly&&!state.reference_only?'（已跳过类目核对，总榜与 AI 日报已处理）。':''),completed_at:new Date().toISOString()});
    process.exitCode=partial?2:0;
  }catch(error){await update({phase:'failed',step:`任务中断。最后进度：${state.step}`,error:(error as Error).message,completed_at:new Date().toISOString()});console.error((error as Error).message);process.exitCode=1;}
  finally{
    try{await pruneAllRankings();}catch{}
    if(!rankingsOnly&&!args.includes('--publish-only')&&!args.includes('--no-enrichment')){
      const existing=await reports();
      if(existing.some(r=>Array.isArray(r.boards)&&r.boards.length>0)){
        const translationLog=fileURLToPath(new URL('logs/translations-'+new Date().toISOString().replaceAll(/[:.]/g,'-')+'.log',rankingsRoot)),handle=await open(translationLog,'a',0o600);
        try{
          const child=spawnProjectTask('src/translation-refresh.ts',publish?[]:['--local-only'],{env,detached:process.platform!=='win32',stdio:['ignore',handle.fd,handle.fd]});
          child.on('error',error=>console.warn('后台图片与译名补齐未能启动：'+error.message));child.unref();await update({translation_pid:child.pid,translation_log:translationLog});
          console.log('已启动后台图片缓存与译名补齐：完成后自动增量同步，不阻塞本轮流程。');
        }finally{await handle.close();}
      }
    }
    await lock.close();await unlink(lockPath);
  }
}
}
await main().catch(error=>{console.error(error instanceof Error?error.message:'自动任务未能启动。');process.exitCode=1;});
