import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {dailyPipeline} from './daily-pipeline.ts';
import {acquireReportLocks} from './report-lock.ts';
import {openCountryRankTab,refreshRankPage} from './ranking-source.ts';
import type {Page} from 'playwright';
import {marketSource} from './markets.ts';

const markets=['SG','MY','VN','TH','PH'];
function gate(){let resolve!:()=>void;const promise=new Promise<void>(done=>resolve=done);return {promise,resolve};}

test('五国同时采集；已完成国家先总结，但总结始终单线程且绑定自己的新快照',async()=>{
 const gates=markets.map(gate),started:string[]=[],summaries:string[]=[],events:string[]=[];
 const firstSummary=gate();let active=0,maxActive=0;
 const task=dailyPipeline(markets,{
  collect:async market=>{started.push(market);await gates[markets.indexOf(market)]!.promise;events.push('collected:'+market);return {code:0,sourceGeneratedAt:'source-'+market};},
  summarize:async(market,source)=>{assert.equal(source,'source-'+market);active++;maxActive=Math.max(active,maxActive);summaries.push(market);events.push('summary:'+market);if(market==='SG')await firstSummary.promise;active--;return 0;},
  enrich:async market=>{assert.equal(summaries.length,5);assert.equal(active,0);events.push('enrich:'+market);return 0;}
 });
 assert.deepEqual(started,markets);
 gates[0]!.resolve();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(summaries,['SG']);assert.ok(!events.includes('collected:PH'));
 for(const g of gates.slice(1))g.resolve();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(summaries,['SG']);firstSummary.resolve();
 const states=await task;
 assert.equal(maxActive,1);assert.equal(summaries.length,5);assert.ok(states.every(s=>s.phase==='complete'));
 assert.ok(events.indexOf('enrich:SG')>events.indexOf('summary:PH'));
});

test('一个国家失败、旧快照或 AI 失败不阻断其他国家；不分析缺少本次快照的国家',async()=>{
 const analyzed:string[]=[];
 const states=await dailyPipeline(markets,{
  collect:async market=>{if(market==='MY')throw new Error('需要登录');return {code:market==='VN'?1:market==='TH'?2:0,...(market!=='PH'?{sourceGeneratedAt:'new-'+market}:{})};},
  summarize:async market=>{analyzed.push(market);if(market==='SG')throw new Error('模型暂不可用');return 0;}
 });
 assert.deepEqual(analyzed,['SG','TH']);
 assert.deepEqual(states.map(s=>s.phase),['partial','failed','failed','partial','failed']);
 assert.equal(states[1]!.error,'需要登录');
});

test('仅采总榜时单独标记新的有效榜单，并继续采集其他市场',async()=>{
 const states=await dailyPipeline(['SG','MY','VN'],{
  collect:async market=>market==='MY'?{code:1,error:'需要登录'}:{code:0,sourceGeneratedAt:'new-'+market},
 },2);
 assert.deepEqual(states.map(s=>s.phase),['rankings-ready','failed','rankings-ready']);
 assert.equal(states[1]?.error,'需要登录');
});

test('配置较低并行数时不超额启动，拒绝空列表、重复国家及非法并行数',async()=>{
 let active=0,max=0;
 await dailyPipeline(markets,{collect:async market=>{active++;max=Math.max(max,active);await new Promise(resolve=>setImmediate(resolve));active--;return {code:0,sourceGeneratedAt:market};},summarize:async()=>0},2);
 assert.equal(max,2);
 for(const [list,count] of [[[],5],[['SG','SG'],5],[markets,0],[markets,6]] as [string[],number][])
  await assert.rejects(dailyPipeline(list,{collect:async()=>({code:0}),summarize:async()=>0},count),/无效/);
});

test('尚未轮到的国家显示等待采集，不误报为五国同时采集中',async()=>{
 const gates=markets.map(gate);let latest:{market:string;phase:string}[]=[];
 const task=dailyPipeline(markets,{
  collect:async market=>{await gates[markets.indexOf(market)]!.promise;return {code:0,sourceGeneratedAt:market};},
  summarize:async()=>0,
  progress:states=>{latest=states;}
 },2);
 assert.deepEqual(latest.map(s=>s.phase),['collecting','collecting','pending','pending','pending']);
 for(const g of gates)g.resolve();await task;
 assert.ok(latest.every(s=>s.phase==='complete'));
});

test('不同国家可同时写入，同国互斥；整站加锁失败时释放已取得的国家锁',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yq-country-lock-')),root=pathToFileURL(dir+'/');
 try{
  const sg=await acquireReportLocks(['SG'],root),my=await acquireReportLocks(['MY'],root);
  await assert.rejects(acquireReportLocks(['SG'],root),/仍在运行/);
  await my.close();await sg.close();
  const ph=await acquireReportLocks(['PH'],root);
  await assert.rejects(acquireReportLocks(['SG','PH','MY'],root),/仍在运行/);
  assert.deepEqual(await readdir(dir),['.report-PH.lock']);
  await ph.close();const all=await acquireReportLocks(markets,root);assert.equal((await readdir(dir)).length,5);await all.close();await all.close();
  assert.deepEqual(await readdir(dir),[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('只刷新指定国家的现有官方标签，错误国家或错误来源不会触发刷新',async()=>{
 const calls:unknown[]=[];
 const page={url:()=>marketSource('SG'),reload:async(options:unknown)=>{calls.push(options);return null;}};
 await refreshRankPage(page,'SG');assert.deepEqual(calls,[{waitUntil:'domcontentloaded',timeout:45000}]);
 await assert.rejects(refreshRankPage(page,'MY'),/停止刷新/);
 await assert.rejects(refreshRankPage({...page,url:()=>marketSource('SG').replace('seller.tiktokshopglobalselling.com','example.com')},'SG'),/停止刷新/);
 assert.equal(calls.length,1);
});

test('启动时复用最后打开的本国榜单，只新建缺失国家且不修改其他页',async()=>{
 const wrongPage={url:()=>marketSource('TH').replace('top-selling-products','top-selling-products-other')} as Page;
 const sg={url:()=>marketSource('SG')} as Page;
 const latestSg={url:()=>marketSource('SG')+'#latest'} as Page;
 const pages=[sg,wrongPage,latestSg];
 const opened:string[]=[],prepared:string[]=[];
 const context={pages:()=>pages,async newPage(){
  let url='about:blank';
  const page={
   url:()=>url,
   addInitScript:async(_script:unknown,market:string)=>{prepared.push(market);},
   goto:async(target:string)=>{opened.push(target);url=target;return null;},
  } as unknown as Page;
  pages.push(page);
  return page;
 }};
 assert.equal((await openCountryRankTab(context,'SG',true)).page,latestSg);
 await assert.rejects(openCountryRankTab(context,'TH',false),/未找到/);
 assert.equal((await openCountryRankTab(context,'TH',true)).opened,true);
 assert.equal((await openCountryRankTab(context,'TH',true)).opened,false);
 assert.deepEqual(prepared,['TH']);
 assert.deepEqual(opened,[marketSource('TH')]);
 assert.match(wrongPage.url(),/top-selling-products-other/);
});

test('新开的榜单跳转到登录时不作为就绪榜单，也保留该标签供用户处理',async()=>{
 let closed=false;
 const loginPage={
  url:()=>new URL('/login',marketSource('VN')).href,
  addInitScript:async()=>{},
  goto:async()=>null,
  isClosed:()=>false,
  close:async()=>{closed=true;},
 } as unknown as Page;
 await assert.rejects(openCountryRankTab({pages:()=>[],newPage:async()=>loginPage},'VN',true),/登录状态/);
 assert.equal(closed,false);
});
