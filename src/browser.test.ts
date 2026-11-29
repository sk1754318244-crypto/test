import test from 'node:test';
import assert from 'node:assert/strict';
import {activeProfiles,chooseProfile,connectSunBrowser,localEndpoint,pinnedSunBrowserEnvironment,resolveSunBrowserProfile} from './browser.ts';

const profiles=[{user_id:'a',ws:{puppeteer:'ws://127.0.0.1:50001/devtools/browser/a'}},{user_id:'b',ws:{puppeteer:'ws://127.0.0.1:50002/devtools/browser/b'}}];
test('AdsPower 多环境需明确选择，缺失环境不能猜测',()=>{
 assert.throws(()=>chooseProfile(profiles,''),/多个/);
 assert.equal(chooseProfile(profiles,'b').user_id,'b');
 assert.throws(()=>chooseProfile(profiles,'missing'),/未找到/);
});
test('Local API 密钥只发送至本机，拒绝外部地址、用户凭证和重定向',async()=>{
 let calls=0;
 const request:typeof fetch=async(url,options)=>{
  calls++;assert.equal(String(url),'http://127.0.0.1:50325/api/v1/browser/local-active');
  assert.equal((options?.headers as Record<string,string>).Authorization,'Bearer test-key');assert.equal(options?.redirect,'error');
  return Response.json({code:0,data:{list:profiles}});
 };
 assert.deepEqual(await activeProfiles('http://127.0.0.1:50325','test-key',request),profiles);
 for(const url of ['https://example.com','http://127.0.0.1.example.com','http://user:secret@localhost:50325','file:///tmp/socket'])await assert.rejects(activeProfiles(url,'test-key',request),/本机/);
 assert.equal(calls,1);
 const invalid:typeof fetch=async()=>Response.json({code:-1,msg:'Require api-key test-key'});
 await assert.rejects(activeProfiles('http://127.0.0.1:50325','test-key',invalid),error=>error instanceof Error&&/ADSPOWER_API_KEY/.test(error.message)&&!error.message.includes('test-key'));
 await assert.rejects(activeProfiles('http://127.0.0.1:50325','test-key',async()=>Response.json({code:0,data:{}})),/格式异常/);
});
test('切回 AdsPower 后忽略 Chrome 配置和旧 Chrome 批次端点',async()=>{
 let requests=0;
 const request:typeof fetch=async()=>{requests++;return Response.json({code:0,data:{list:profiles}});};
 const profile=await resolveSunBrowserProfile({ADSPOWER_PROFILE_ID:'b',CHROME_CDP_ENDPOINT:'ws://127.0.0.1:9222/old',RANKING_BROWSER_PROVIDER:'chrome',RANKING_CDP_ENDPOINT:'ws://127.0.0.1:9223/old'},request);
 assert.equal(profile.user_id,'b');assert.equal(profile.ws.puppeteer,profiles[1]!.ws.puppeteer);assert.equal(requests,1);
});
test('五国批次复用同一已固定 SunBrowser 地址，不重复查询 API 或切换环境',async()=>{
 const env=pinnedSunBrowserEnvironment(profiles[0]!);
 const request:typeof fetch=async()=>{throw new Error('固定批次不应再次查询环境');};
 const batch=await Promise.all(Array.from({length:5},()=>resolveSunBrowserProfile(env,request)));
 assert.ok(batch.every(p=>p.user_id==='a'&&p.ws.puppeteer===profiles[0]!.ws.puppeteer));
 await assert.rejects(resolveSunBrowserProfile({...env,RANKING_PROFILE_ID:''},request),/缺少/);
 await assert.rejects(resolveSunBrowserProfile({...env,RANKING_CDP_ENDPOINT:'wss://external.example/browser'},request),/本机/);
 assert.throws(()=>pinnedSunBrowserEnvironment({user_id:'a',ws:{puppeteer:'wss://external.example/browser'}}),/本机/);
 assert.throws(()=>localEndpoint('ws://0.0.0.0:9222',['ws:']),/本机/);
});
test('Local API 未就绪时打开 AdsPower 并等待，再以指定 ID 启动现有环境',async()=>{
 const calls:string[]=[];
 const request:typeof fetch=async(url,options)=>{
  const endpoint=new URL(String(url));
  calls.push(endpoint.pathname);
  assert.equal(endpoint.origin,'http://127.0.0.1:50325');
  assert.equal((options?.headers as Record<string,string>).Authorization,'Bearer test-key');
  assert.equal(options?.redirect,'error');
  if(calls.length===1)throw new TypeError('unreachable');
  if(endpoint.pathname.endsWith('/local-active'))return Response.json({code:0,data:{list:[profiles[0]]}});
  assert.equal(endpoint.searchParams.get('user_id'),'b');
  return Response.json({code:0,data:{ws:profiles[1]!.ws}});
 };
 let appLaunches=0;
 const profile=await resolveSunBrowserProfile({ADSPOWER_PROFILE_ID:'b',ADSPOWER_API_KEY:'test-key'},request,{
  openApp:async()=>{appLaunches++;},wait:async()=>{},
 });
 assert.deepEqual(profile,profiles[1]);
 assert.deepEqual(calls,['/api/v1/browser/local-active','/api/v1/browser/local-active','/api/v1/browser/start']);
 assert.equal(appLaunches,1);
});
test('自动启动复用已开的目标环境，认证失败、未指定 ID 和非本机调试地址均不继续',async()=>{
 const startup={openApp:async()=>{assert.fail('不应启动客户端');},wait:async()=>{}};
 let calls=0;
 const active:typeof fetch=async()=>{
  calls++;
  return Response.json({code:0,data:{list:profiles}});
 };
 assert.deepEqual(await resolveSunBrowserProfile({ADSPOWER_PROFILE_ID:'b'},active,startup),profiles[1]);
 assert.equal(calls,1);
 await assert.rejects(resolveSunBrowserProfile({},active,startup),/多个/);
 await assert.rejects(resolveSunBrowserProfile({ADSPOWER_PROFILE_ID:'a'},async()=>new Response(null,{status:403}),startup),/403/);
 await assert.rejects(resolveSunBrowserProfile({},async()=>Response.json({code:0,data:{list:[]}}),startup),/ADSPOWER_PROFILE_ID/);
 await assert.rejects(resolveSunBrowserProfile({ADSPOWER_PROFILE_ID:'a'},async(url)=>String(url).includes('/start?')
  ?Response.json({code:0,data:{ws:{puppeteer:'ws://example.com/debug'}}})
  :Response.json({code:0,data:{list:[]}}),startup),/本机/);
});

test('SunBrowser CDP 刚启动未绑定端口时自动重试连接，连续失败才退出',async()=>{
 let attempts=0,waits=0;
 const mockBrowser={close:async()=>{}} as Awaited<ReturnType<typeof import('playwright').chromium.connectOverCDP>>;
 const connected=await connectSunBrowser(profiles[0],{
  wait:async()=>{waits++;},
  connect:async()=>{attempts++;if(attempts<2)throw new Error('ECONNREFUSED');return mockBrowser;}
 });
 assert.equal(attempts,2);assert.equal(waits,1);assert.equal(connected.browser,mockBrowser);
 let failingAttempts=0;
 await assert.rejects(connectSunBrowser(profiles[0],{
  wait:async()=>{},
  connect:async()=>{failingAttempts++;throw new Error('connect ECONNREFUSED');}
 }),/无法连接 SunBrowser/);
 assert.equal(failingAttempts,3);
});
