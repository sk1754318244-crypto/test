import {spawn} from 'node:child_process';
import {appendFile,mkdir,readFile,unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {activeProfiles,chooseProfile} from './browser.ts';
import {ollamaEndpoint} from './daily-summary.ts';
import {MARKETS,marketFromArgs,marketOutput,assertMarketSnapshot,rankingsRoot} from './markets.ts';
import {acquireRunLock} from './run-lock.ts';
import {atomicJson} from './pricing-reference.ts';
import {deploymentUrl,freshSnapshots,publicationDecision,type AutomationState} from './automation-model.ts';

async function main(){
const root=fileURLToPath(new URL('../',import.meta.url)),args=process.argv.slice(2);
const config=JSON.parse(await readFile(join(root,'automation.config.json'),'utf8'));
const ranking=JSON.parse(await readFile(join(root,'ranking.config.json'),'utf8'));
const statePath=new URL('automation-status.json',rankingsRoot);
const wrangler=join(root,'node_modules/wrangler/bin/wrangler.js');
const command=args[0]==='status'?'status':args[0]==='check'?'check':'run';
const publish=args.includes('--local-only')?false:config.publish===true;
const selected=args.some(a=>a==='--market'||a.startsWith('--market='));
const markets=selected?[marketFromArgs(args)]:MARKETS.filter(m=>(ranking.markets||['SG']).includes(m.code)).map(m=>m.code);
const allowed=['--local-only','--publish-only','--no-enrichment','--market'];
for(let i=command==='run'?0:1;i<args.length;i++){
  if(args[i]==='--market'){i++;continue;}
  if(!allowed.includes(args[i]!)&&!args[i]!.startsWith('--market='))throw new Error('不支持的选项：'+args[i]);
}
if(!markets.length)throw new Error('未配置采集国家。');
if(!/^[a-z0-9-]+$/.test(config.projectName)||!/^[a-f0-9]{32}$/.test(config.accountId)||config.branch!=='main')throw new Error('自动发布目标配置无效，请核对 automation.config.json。');

async function reports(){return await Promise.all(MARKETS.map(async m=>{try{return JSON.parse(await readFile(new URL('latest.json',marketOutput(m.code)),'utf8'));}catch{return {market:m.code};}}));}
if(command==='status'){
  try{
    const state:AutomationState=JSON.parse(await readFile(statePath,'utf8'));let active=false;
    if(!state.completed_at){try{process.kill(state.pid,0);active=true;}catch{}}
    console.log(JSON.stringify({...state,running:active,...(!state.completed_at&&!active?{notice:'上次进程已退出，请查看日志；再次启动会回收旧锁。'}:{})},null,2));
  }catch{console.log('自动化脚本尚未运行。');}
  for(const m of MARKETS){try{const s=JSON.parse(await readFile(new URL('refresh-status.json',marketOutput(m.code)),'utf8'));console.log(`${m.name}：${s.step}（${s.updated_at}）`);}catch{console.log(m.name+'：暂无采集进度。');}}
  process.exit(0);
}

let logFile='',interrupted=false,currentChild:ReturnType<typeof spawn>|undefined;
function stopChild(){if(currentChild?.pid){try{if(process.platform==='win32')currentChild.kill('SIGTERM');else process.kill(-currentChild.pid,'SIGTERM');}catch{}}}
function stop(){interrupted=true;stopChild();}
process.once('SIGINT',stop);process.once('SIGTERM',stop);
const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_ACCOUNT_ID:config.accountId};
async function run(file:string,parameters:string[]=[],timeout=4*3600_000,quiet=false){
  if(interrupted)throw new Error('任务已停止。');
  return await new Promise<{code:number;output:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,['--env-file-if-exists=.env.local',file,...parameters],{cwd:root,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});currentChild=child;
    let output='',timedOut=false,writes=Promise.resolve(),forceTimer:ReturnType<typeof setTimeout>|undefined;
    const timer=setTimeout(()=>{timedOut=true;stopChild();forceTimer=setTimeout(()=>{if(child.pid){try{if(process.platform==='win32')child.kill('SIGKILL');else process.kill(-child.pid,'SIGKILL');}catch{}}},10000);forceTimer.unref();},timeout);timer.unref();
    const consume=(chunk:Buffer)=>{const value=chunk.toString();if(!quiet)process.stdout.write(value);output=(output+value).slice(-200_000);if(logFile)writes=writes.then(()=>appendFile(logFile,value));};
    child.stdout!.on('data',consume);child.stderr!.on('data',consume);
    child.once('error',error=>{clearTimeout(timer);currentChild=undefined;reject(error);});
    child.once('close',async(code)=>{clearTimeout(timer);clearTimeout(forceTimer);currentChild=undefined;try{await writes;if(interrupted)throw new Error('任务已停止；此前有效数据保留。');if(timedOut)throw new Error('此步骤超过最长运行时间，已停止；此前有效数据保留。');resolve({code:code??1,output});}catch(error){reject(error);}});
  });
}
async function requireSuccess(file:string,parameters:string[]=[],timeout?:number){const r=await run(file,parameters,timeout);if(r.code!==0)throw new Error('步骤失败：'+file+'（退出码 '+r.code+'），详见日志。');return r;}
async function preflight(collection:boolean){
  if(collection){chooseProfile(await activeProfiles());console.log('AdsPower：目标已启动环境可连接。');
    const endpoint=ollamaEndpoint(process.env.OLLAMA_BASE_URL||'http://127.0.0.1:11434'),model=process.env.OLLAMA_MODEL||'deepseek-r1:8b';
    if(/:cloud(?:$|[-/])/i.test(model))throw new Error('自动任务仅使用本机模型，不能使用 :cloud 模型。');
    try{const r=await fetch(new URL('/api/tags',endpoint),{signal:AbortSignal.timeout(5000),redirect:'error'});const data=await r.json() as {models?:{name:string;model:string}[]};if(!r.ok||!data.models?.some(m=>m.name===model||m.model===model))throw new Error('未找到所选本机模型');console.log('Ollama：所选本机模型可用。');}catch{console.warn('Ollama 暂不可用：仍会采集榜单，AI 缺失会如实标注，不调用云端模型。');}
  }
  if(publish){const check=await run(wrangler,['pages','deployment','list','--project-name',config.projectName,'--json'],60000,true);if(check.code!==0)throw new Error('Cloudflare 发布授权检查失败，请在本机终端运行 npx wrangler login 恢复授权。');console.log('Cloudflare：现有发布授权可用。');}
}
if(command==='check'){
  try{await preflight(!args.includes('--publish-only'));console.log('检查通过；执行 npm run auto 即可采集'+(publish?'并发布线上网站。':'并更新本机网页。'));}catch(error){console.error((error as Error).message);process.exitCode=1;}
}else{
  await mkdir(new URL('logs/',rankingsRoot),{recursive:true});
  const lockPath=new URL('.automation.lock',rankingsRoot),lock=await acquireRunLock(lockPath);
  const started=new Date().toISOString();logFile=fileURLToPath(new URL('logs/auto-'+started.replaceAll(/[:.]/g,'-')+'.log',rankingsRoot));
  let state:AutomationState={run_id:started,pid:process.pid,started_at:started,updated_at:started,phase:'checking',step:'检查本机采集与发布条件',log_file:logFile,markets,publish};
  const update=async(patch:Partial<AutomationState>)=>{state={...state,...patch,updated_at:new Date().toISOString()};await atomicJson(statePath,state);await appendFile(logFile,'\n['+state.updated_at+'] '+state.step+'\n');console.log(state.step);};
  try{
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:started}));await update({});
    await preflight(!args.includes('--publish-only'));
    let partial=false;
    if(!args.includes('--publish-only')){
      await update({phase:'collecting',step:'Playwright 正在自动采集；各国进度见 npm run auto:status 和日志。'});
      const options=selected?['--market='+markets[0]]:[];if(args.includes('--no-enrichment'))options.push('--no-enrichment');
      const result=await run('src/daily-run.ts',options);
      const fresh=freshSnapshots(await reports(),markets,started),decision=publicationDecision(result.code,fresh,markets,publish);partial=decision.partial;
      await update({collection_exit_code:result.code,fresh_markets:fresh,step:decision.reason});
      if(!fresh.length)throw new Error(decision.reason);
    }
    if(publish){
      // 冻结准备/构建/上传期间的数据；与手动采集共用浏览器报告锁。
      const publicationLockPath=new URL('.daily.lock',rankingsRoot),publicationLock=await acquireRunLock(publicationLockPath);
      try{
      await publicationLock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
      for(const report of await reports())assertMarketSnapshot(report,report.market);
      await update({phase:'preparing',step:'准备各国有效快照，保留失败国家的上次有效数据。'});
      await requireSuccess('scripts/prepare-site.mjs');
      await update({phase:'building',step:'构建包含登录保护的线上网页。'});await requireSuccess('src/site-build.ts');
      await update({phase:'publishing',step:'通过 Wrangler 发布到现有 Cloudflare 网站。'});
      const result=await requireSuccess(wrangler,['pages','deploy','dist','--project-name',config.projectName,'--branch',config.branch,'--commit-dirty=true','--commit-message','Scheduled local collector '+started],10*60_000);
      const url=deploymentUrl(result.output,config.projectName);if(!url)throw new Error('上传步骤未返回部署地址，请检查日志及 Cloudflare 发布状态。');
      await update({deployment_url:url});
      }finally{await publicationLock.close();await unlink(publicationLockPath);}
    }
    await update({phase:partial?'partial':'complete',step:publish?'有效数据已发布：https://'+config.projectName+'.pages.dev/':'本机数据已更新。',completed_at:new Date().toISOString()});
    process.exitCode=partial?2:0;
  }catch(error){await update({phase:'failed',step:'自动任务未全部完成，已保留此前有效数据。',error:(error as Error).message,completed_at:new Date().toISOString()});console.error((error as Error).message);process.exitCode=1;}
  finally{await lock.close();await unlink(lockPath);}
}
}
await main().catch(error=>{console.error(error instanceof Error?error.message:'自动任务未能启动。');process.exitCode=1;});
