import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';

export type ActiveProfile={user_id:string;ws:{puppeteer:string}};
const debugProtocols=['ws:','wss:','http:','https:'];
const defaultApi='http://127.0.0.1:50325';
const runFile=promisify(execFile);
class AdsPowerConnectionError extends Error {}

export function localEndpoint(input:string,protocols=['http:','https:']){
 const url=new URL(input);
 if(!protocols.includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password)throw new Error('AdsPower 接口和调试地址必须是本机回环地址。');
 return url.href;
}

async function adsPowerApi(url:URL,apiKey:string,request:typeof fetch,timeout:number){
 localEndpoint(url.href);
 const response=await request(url,{
  headers:apiKey?{Authorization:`Bearer ${apiKey}`}:{},signal:AbortSignal.timeout(timeout),redirect:'error',
 }).catch(()=>{throw new AdsPowerConnectionError('无法连接 AdsPower Local API，请检查客户端登录和 .env.local 中的本机接口地址。');});
 if(!response.ok)throw new Error(`AdsPower 接口 HTTP ${response.status}，请检查接口认证配置。`);
 const data=await response.json().catch(()=>null);
 if(!data||typeof data.code!=='number')throw new Error('AdsPower Local API 返回格式异常。');
 return data;
}

export async function activeProfiles(apiBase=process.env.ADSPOWER_API_BASE||defaultApi,apiKey=process.env.ADSPOWER_API_KEY||'',request:typeof fetch=fetch):Promise<ActiveProfile[]>{
 const data=await adsPowerApi(new URL('/api/v1/browser/local-active',localEndpoint(apiBase)),apiKey,request,8000);
 if(data.code!==0){
  if(/api.?key|unauthori[sz]ed/i.test(String(data.msg)))throw new Error(apiKey?'AdsPower Local API Key 验证未通过，请核对 .env.local 中的 ADSPOWER_API_KEY，不要发到聊天里。':'AdsPower 要求 API Key。请在本机 .env.local 填写 ADSPOWER_API_KEY，不要发到聊天里。');
  throw new Error('AdsPower 未返回成功状态，请在客户端检查 Local API 权限和状态。');
 }
 if(!Array.isArray(data.data?.list))throw new Error('AdsPower 返回的已启动环境列表格式异常。');
 return data.data.list.filter((p:ActiveProfile)=>typeof p?.user_id==='string'&&p.user_id.length>0&&typeof p?.ws?.puppeteer==='string');
}

export function chooseProfile(profiles:ActiveProfile[],id=process.env.ADSPOWER_PROFILE_ID){
 const candidates=id?profiles.filter(p=>p.user_id===id):profiles;
 if(candidates.length!==1)throw new Error(candidates.length===0?'未找到目标已启动环境，请先在 AdsPower 打开它。':'有多个已启动环境，请在 .env.local 填写 ADSPOWER_PROFILE_ID；npm run browsers 可查看 ID。');
 return candidates[0]!;
}

export function pinnedSunBrowserEnvironment(profile:ActiveProfile){
 if(!profile.user_id)throw new Error('AdsPower 环境 ID 不能为空。');
 return {RANKING_BROWSER_PROVIDER:'adspower',RANKING_CDP_ENDPOINT:localEndpoint(profile.ws.puppeteer,debugProtocols),RANKING_PROFILE_ID:profile.user_id};
}

type BrowserStartup={openApp?:()=>Promise<void>;wait?:(ms:number)=>Promise<void>;maxWaitAttempts?:number};
export function usesPinnedSunBrowser(env:NodeJS.ProcessEnv=process.env){
 return env.RANKING_BROWSER_PROVIDER==='adspower'&&!!env.RANKING_CDP_ENDPOINT;
}

async function openAdsPower(){
 if(process.platform!=='darwin')throw new Error('请先启动 AdsPower 客户端，当前系统仅在 macOS 支持自动打开客户端。');
 try{await runFile('/usr/bin/open',['-a','AdsPower Global'],{timeout:8000});}
 catch{throw new Error('macOS 未能打开 AdsPower Global，请检查客户端是否已安装并可正常启动。');}
}

export async function resolveSunBrowserProfile(env:NodeJS.ProcessEnv=process.env,request:typeof fetch=fetch,startup?:BrowserStartup):Promise<ActiveProfile>{
 // Only the current AdsPower batch may supply a pinned endpoint. Old Chrome
 // settings and its leftover proxy endpoint cannot redirect daily workers.
 if(usesPinnedSunBrowser(env)){
  if(!env.RANKING_PROFILE_ID||!env.RANKING_CDP_ENDPOINT)throw new Error('批次缺少 AdsPower 环境 ID 或调试地址，请重新启动采集。');
  return {user_id:env.RANKING_PROFILE_ID,ws:{puppeteer:localEndpoint(env.RANKING_CDP_ENDPOINT,debugProtocols)}};
 }
 const base=env.ADSPOWER_API_BASE||defaultApi,key=env.ADSPOWER_API_KEY||'',id=env.ADSPOWER_PROFILE_ID?.trim()||'';
 const wait=startup?.wait||delay;
 const query=()=>activeProfiles(base,key,request);
 let profiles:ActiveProfile[];
 try{profiles=await query();}
 catch(error){
  if(!startup||!(error instanceof AdsPowerConnectionError))throw error;
  await (startup.openApp||openAdsPower)();
  profiles=await waitForAdsPower(query,wait,startup.maxWaitAttempts);
 }
 if(startup&&id&&!profiles.some(profile=>profile.user_id===id)){
  // Local API requests can be rate-limited. Leave a gap after checking active profiles.
  await wait(1200);
  const url=new URL('/api/v1/browser/start',localEndpoint(base));
  url.searchParams.set('user_id',id);
  url.searchParams.set('ip_tab','0');
  const result=await adsPowerApi(url,key,request,45000);
  if(result.code!==0)throw new Error('AdsPower 未能启动指定环境，请检查环境 ID、账号权限和客户端状态。');
  const endpoint=result.data?.ws?.puppeteer;
  if(typeof endpoint!=='string')throw new Error('AdsPower 启动响应缺少 SunBrowser 调试地址。');
  return {user_id:id,ws:{puppeteer:localEndpoint(endpoint,debugProtocols)}};
 }
 if(startup&&!id&&!profiles.length)throw new Error('没有已启动的 AdsPower 环境。请在 .env.local 配置 ADSPOWER_PROFILE_ID 以便自动启动。');
 const profile=chooseProfile(profiles,id);
 return {user_id:profile.user_id,ws:{puppeteer:localEndpoint(profile.ws.puppeteer,debugProtocols)}};
}

async function waitForAdsPower(query:()=>Promise<ActiveProfile[]>,wait:(ms:number)=>Promise<void>,maxAttempts=70){
 const deadline=Date.now()+Math.max(1500,maxAttempts*1500);
 for(let attempt=0;attempt<maxAttempts&&Date.now()<deadline;attempt++){
  await wait(1500);
  try{return await query();}
  catch(error){if(!(error instanceof AdsPowerConnectionError))throw error;}
 }
 throw new Error('AdsPower 已尝试打开，但 Local API 尚未就绪。请在客户端确认登录以及自动化 → API 的连接状态。');
}

export async function connectSunBrowser(profile?:ActiveProfile,options?:{wait?:(ms:number)=>Promise<void>;connect?:typeof chromium.connectOverCDP}){
 profile??=await resolveSunBrowserProfile(process.env,fetch,{});
 const endpoint=localEndpoint(profile.ws.puppeteer,debugProtocols);
 const wait=options?.wait||delay,connect=options?.connect||chromium.connectOverCDP.bind(chromium);
 let lastError:unknown;
 for(let attempt=1;attempt<=3;attempt++){
  try{
   const browser=await connect(endpoint,{noDefaults:true,timeout:15000});
   return {browser,profile};
  }catch(error){
   lastError=error;
   if(attempt<3)await wait(1500);
  }
 }
 throw new Error('无法连接 SunBrowser，请在 AdsPower 确认目标环境的窗口已打开。'+(lastError instanceof Error?`（${lastError.message.split('\n')[0]}）`:''));
}

export async function openCollectorBrowser(currentOnly:boolean){
 const {browser}=await connectSunBrowser();
 try{
  const context=browser.contexts()[0];if(!context)throw new Error('SunBrowser 没有可用的现有浏览器会话。');
  const products=context.pages().filter(page=>{
   try{const u=new URL(page.url());return ['www.tiktok.com','tiktok.com','shop.tiktok.com'].includes(u.hostname)&&/\/view\/product\/\d+|\/pdp\//.test(u.pathname);}catch{return false;}
  });
  if(currentOnly&&products.length!==1)throw new Error('当前页模式需要此环境恰好打开一个商品详情标签，请保留目标商品后重试。');
  const page=currentOnly?products[0]!:await context.newPage();
  return {page,description:'已连接现有 SunBrowser，'+(currentOnly?'读取当前商品，不刷新页面。':'使用新的商品采集标签。'),close:async()=>{
   try{if(!currentOnly&&!page.isClosed())await page.close();}finally{await browser.close();}
  }};
 }catch(error){await browser.close();throw error;}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 try{const profiles=await activeProfiles();console.log(profiles.length?profiles.map(p=>'已启动环境 ID：'+p.user_id).join('\n'):'没有已启动环境。');}
 catch(error){console.error(error instanceof Error?error.message:'查询失败。');process.exitCode=1;}
}
