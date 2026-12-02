import test from 'node:test';
import assert from 'node:assert/strict';
import {freshSnapshots,publicationDecision,deploymentUrl,shouldRetryCollection,websiteDataStatus,automationCompletion,classifyWranglerCheckError} from './automation-model.ts';
import {publicationManifest} from './publication-model.ts';
import {MARKETS,marketSource} from './markets.ts';
import {shouldSkipReferenceChecks,resolveRunMarkets} from './daily-run.ts';
import {fxCurrencies} from './pricing-reference.ts';
import {parseScheduleInstallOptions} from './schedule.ts';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

function snapshot(market:string,generated_at='2026-11-04T02:00:00Z'){
 return {schema_version:1,market,generated_at,report_date:'2026-11-04',source:marketSource(market),data_scope:'seller_center_only',failure:null,coverage:{official_boards_complete:true},boards:[7,30].map(days=>({period_days:days,complete:true,expected_count:1,products:[{}],start_date:days===7?'2026-10-28':'2026-10-05',end_date:'2026-11-03'}))};
}
test('自动发布只把本次生成且国家、日期窗口和完整性正确的快照视为新采集',()=>{
 const sg=snapshot('SG'),my=snapshot('MY','2026-11-03T02:00:00Z'),vn={...snapshot('VN'),source:marketSource('SG')},th={...snapshot('TH'),failure:'验证'},ph=snapshot('PH');
 ph.boards[0]!.complete=false;
 assert.deepEqual(freshSnapshots([sg,my,vn,th,ph],['SG','MY','VN','TH','PH'],'2026-11-04T01:00:00Z'),['SG']);
 assert.throws(()=>freshSnapshots([],['SG'],'invalid'));
});
test('全失败不得发布旧数据冒充更新；部分失败保留其他国家而允许发布成功的新快照',()=>{
 assert.equal(publicationDecision(1,[],['SG','MY'],true).publish,false);
 assert.deepEqual(publicationDecision(1,['MY'],['SG','MY'],true),{publish:true,partial:true,reason:'部分任务未完成；有效的新快照可发布，其他国家保留上次结果。'});
 assert.equal(publicationDecision(0,['SG'],['SG'],true).partial,false);
 assert.equal(publicationDecision(2,['SG'],['SG'],true).partial,true);
 assert.equal(publicationDecision(0,['SG'],['SG'],false).publish,false);
});
test('部署回执必须包含当前项目的部署域名，不能将其他站点或错误文字算作成功',()=>{
 assert.equal(deploymentUrl('Success! https://abc123.yuanqing888.pages.dev','yuanqing888'),'https://abc123.yuanqing888.pages.dev');
 assert.equal(deploymentUrl('https://abc123.yuan-qing.pages.dev','yuanqing888'),undefined);
 assert.equal(deploymentUrl('Upload failed https://yuanqing888.pages.dev','yuanqing888'),undefined);
});
test('仅为临时加载故障重试，不重复请求登录、验证或限流页面',()=>{
 assert.equal(shouldRetryCollection(1,'page.goto: Timeout 45000ms exceeded.'),true);
 assert.equal(shouldRetryCollection(1,'热卖榜没有在 30 秒内稳定加载'),true);
 for(const error of ['检测到验证或访问限制','请登录后重试','HTTP 429 timeout','verify to continue','CAPTCHA timeout','没有可用的榜单'])assert.equal(shouldRetryCollection(1,error),false);
 assert.equal(shouldRetryCollection(2,'timeout'),false);
});

test('本机已采集但未上传时显示待发布，不能把旧网站回执当成新数据',()=>{
 const old=snapshot('SG','2026-11-03T02:00:00Z'),latest=snapshot('SG');
 const receipt={deployed_at:'2026-11-03T03:00:00Z',snapshots:[publicationManifest(old,'old','2026-11-03T02:30:00Z')]};
 assert.equal(websiteDataStatus([latest],receipt,['SG'])[0]!.state,'pending');
 const updated={deployed_at:'2026-11-04T03:00:00Z',snapshots:[publicationManifest(latest,'new','2026-11-04T02:30:00Z')]};
 assert.equal(websiteDataStatus([latest],updated,['SG'])[0]!.state,'current');
 const changed={...latest,daily_summary:{status:'ok',generated_at:'2026-11-04T03:01:00Z',input_hash:'new-summary',report_date:latest.report_date,source_generated_at:latest.generated_at,market:'SG'}};
 assert.equal(websiteDataStatus([changed],updated,['SG'])[0]!.state,'pending');
});

test('发布回执缺失、损坏、重复国家及无效本机报告不会被视为网站已更新',()=>{
 const latest=snapshot('SG'),manifest=publicationManifest(latest,'new','2026-11-04T02:30:00Z');
 for(const receipt of [null,{}, {deployed_at:'invalid',snapshots:[manifest]}, {deployed_at:'2026-11-04T03:00:00Z',snapshots:[null]}, {deployed_at:'2026-11-04T03:00:00Z',snapshots:[{...manifest,report_date:'invalid'}]}, {deployed_at:'2026-11-04T03:00:00Z',snapshots:[{...manifest,market:'MY'}]}, {deployed_at:'2026-11-04T03:00:00Z',snapshots:[manifest,manifest]}])assert.equal(websiteDataStatus([latest],receipt,['SG'])[0]!.state,'unknown');
 assert.equal(websiteDataStatus([{...latest,failure:'验证'}],null,['SG'])[0]!.state,'local-unavailable');
});

test('仅参考资料发布与本机模式的完成提示不能声称商品榜或网站已刷新',()=>{
 const reference=automationCompletion(true,true,true,'https://example.com/');
 assert.match(reference,/参考资料已发布/);assert.match(reference,/商品榜未更新/);
 assert.match(automationCompletion(false,false,false,''),/未发布网站/);
 assert.match(automationCompletion(true,true,false,'https://example.com/'),/部分国家、字段或总结未完成/);
});

test('区分 Cloudflare DNS/断网刷新/超时与真实未登录授权错误',()=>{
 const dns=classifyWranglerCheckError('Unable to resolve Cloudflare\'s API hostname (api.cloudflare.com or dash.cloudflare.com).');
 assert.equal(dns.kind,'network');assert.equal(dns.retryable,true);assert.ok(!dns.message.includes('wrangler login'));
 const tokenNetwork=classifyWranglerCheckError('Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached. This is usually a network problem (connectivity, proxy, or IPv6), not an invalid login: your stored credentials were left unchanged.');
 assert.equal(tokenNetwork.kind,'network');assert.equal(tokenNetwork.retryable,true);assert.ok(!tokenNetwork.message.includes('wrangler login'));
 const timeout=classifyWranglerCheckError('Cloudflare pages deployment list 超过最长运行时间，已停止；此前有效数据保留。',true);
 assert.equal(timeout.kind,'timeout');assert.equal(timeout.retryable,true);
 const auth=classifyWranglerCheckError('Error: You are not logged in. Please run `npx wrangler login`.');
 assert.equal(auth.kind,'auth');assert.equal(auth.retryable,false);assert.match(auth.message,/wrangler login/);
});

test('shouldSkipReferenceChecks 仅在当日五国基准完整核验后为续采跳过重复刷新',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yq-ref-skip-')),root=pathToFileURL(dir+'/');
 try{
  const now=new Date('2026-11-29T06:00:00Z');
  assert.equal(await shouldSkipReferenceChecks(['--skip-reference'],root,now),true);
  assert.equal(await shouldSkipReferenceChecks(['--resume-categories'],root,now),false);
  const seed=JSON.parse(await readFile(new URL('../data/market-gmv-reference.json',import.meta.url),'utf8'));
  await writeFile(new URL('market-gmv-reference.json',root),JSON.stringify({...seed,check_status:'verified',verified_at:'2026-11-29T04:00:00Z'}));
  const rates=Object.fromEntries(fxCurrencies.map(c=>[c,{rate:1}]));
  const freight_checks=Object.fromEntries(MARKETS.map(m=>[m.code,{status:'verified'}]));
  const tax_checks=Object.fromEntries(MARKETS.map(m=>[m.code,{goods:{status:'verified'},service:{status:'verified'}}]));
  await writeFile(new URL('pricing-reference.json',root),JSON.stringify({checked_at:'2026-11-29T04:00:00Z',rates,fx_errors:{},freight_checks,tax_checks}));
  assert.equal(await shouldSkipReferenceChecks(['--resume-categories'],root,now),true);
  assert.equal(await shouldSkipReferenceChecks(['--resume-today'],root,now),true);
  assert.equal(await shouldSkipReferenceChecks(['--market=VN'],root,now),false);
  // 跨日后（北京时间 2026-11-30）必须重新核验。
  assert.equal(await shouldSkipReferenceChecks(['--resume-categories'],root,new Date('2026-11-29T17:00:00Z')),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('parseScheduleInstallOptions 解析时间与总榜优先模式并校验互斥参数',()=>{
 const parsed=parseScheduleInstallOptions(['node','src/schedule.ts','install','--time=08:15','--skip-categories']);
 assert.deepEqual(parsed.customTime,{hour:8,minute:15});
 assert.deepEqual(parsed.extraFlags,['--skip-categories']);
 assert.match(parsed.modeLabel,/--skip-categories/);
 assert.throws(()=>parseScheduleInstallOptions(['node','src/schedule.ts','install','--rankings-only','--skip-categories']),/不能同时指定/);
 assert.throws(()=>parseScheduleInstallOptions(['node','src/schedule.ts','install','--time=25:00']),/--time=HH:MM/);
});

test('freshSnapshots 在 --resume-categories 模式下认可本轮新续采的类目和 AI 时间戳',()=>{
 const sg=snapshot('SG','2026-12-02T00:04:00Z');
 const started='2026-12-02T01:30:00Z';
 assert.deepEqual(freshSnapshots([sg],['SG'],started),[]);
 assert.deepEqual(freshSnapshots([sg],['SG'],started,{acceptCategoryResume:true}),[]);
 const resumed={...sg,categories_updated_at:'2026-12-02T01:35:00Z'};
 assert.deepEqual(freshSnapshots([resumed],['SG'],started,{acceptCategoryResume:true}),['SG']);
 assert.deepEqual(freshSnapshots([resumed],['SG'],started),[]);
});

test('resolveRunMarkets 支持五国批量续采类目，同时保留详情仅新加坡与单国覆盖',()=>{
 const cfg={markets:['SG','MY','VN','TH','PH']};
 assert.deepEqual(resolveRunMarkets(['--resume-categories'],cfg),['SG','MY','VN','TH','PH']);
 assert.deepEqual(resolveRunMarkets(['--resume-today'],cfg),['SG','MY','VN','TH','PH']);
 assert.deepEqual(resolveRunMarkets(['--resume-categories','--market=VN'],cfg),['VN']);
 assert.deepEqual(resolveRunMarkets(['--details-only'],cfg),['SG']);
});
