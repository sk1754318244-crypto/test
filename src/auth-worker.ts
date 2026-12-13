// 同一校验用于本地 HTTP 服务和 Cloudflare Pages。没有数据库时关闭访问，绝不退回公开静态站。
export interface AuthStatement {
 bind(...values:(string|number|null)[]):AuthStatement;
 first<T=Record<string,unknown>>():Promise<T|null>;
 run():Promise<unknown>;
}
export interface AuthDatabase {
 prepare(sql:string):AuthStatement;
 batch(statements:AuthStatement[]):Promise<{results:Record<string,unknown>[]}[]>;
}
export interface AuthEnv { LOCAL_REPORTS?:boolean; LOCAL_DEV?:boolean|string; AUTH_DB?:AuthDatabase; ASSETS:{fetch(request:Request):Promise<Response>}; }
const SESSION_SECONDS=12*60*60, COOKIE='__Host-yq_session';
// Chrome 的持久 Cookie 最长 400 天；管理员每次回访时检查并按日续期。
const ADMIN_SESSION_SECONDS=400*24*60*60, ADMIN_RENEW_AFTER=24*60*60;
const encoder=new TextEncoder();
export const hex=(bytes:ArrayBuffer|Uint8Array)=>Array.from(new Uint8Array(bytes instanceof Uint8Array?bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength):bytes),b=>b.toString(16).padStart(2,'0')).join('');
export async function passwordHash(password:string,salt:string,iterations=100000){
 const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
 const saltBytes=Uint8Array.from(salt.match(/../g) || [],part=>Number.parseInt(part,16));
 return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:saltBytes,iterations,hash:'SHA-256'},key,256));
}
export async function tokenHash(token:string){return hex(await crypto.subtle.digest('SHA-256',encoder.encode(token)));}
export function secured(response:Response){
 const headers=new Headers(response.headers);
 headers.set('Cache-Control','private, no-store, max-age=0');headers.set('Vary','Cookie');
 headers.set('X-Content-Type-Options','nosniff');headers.set('Referrer-Policy','same-origin');
 headers.set('X-Frame-Options','DENY');headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
 headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
const json=(status:number,data:unknown,headers:HeadersInit={})=>secured(Response.json(data,{status,headers}));
function cookieValue(request:Request,local=false){
 const name=local?'yq_local_session':COOKIE;
 // 重复或格式异常的 Cookie 不能被当作有效会话。
 const values=(request.headers.get('cookie') || '').split(';').map(c=>c.trim()).filter(c=>c.startsWith(name+'='));
 const value=values.length===1?values[0]!.slice(name.length+1):'';
 return /^[a-f0-9]{64}$/.test(value)?value:'';
}
const cookie=(value:string,maxAge:number,local=false)=>`${local?'yq_local_session':COOKIE}=${value}; Path=/; HttpOnly; ${local?'':'Secure; '}SameSite=Strict; Max-Age=${maxAge}`;
async function session(request:Request,db:AuthDatabase,now:number,local=false){
 const token=cookieValue(request,local);if(!token)return null;
 const hash=await tokenHash(token);
 // 长期会话必须始终关联有效管理员身份；移除管理员身份后不能退回普通会话继续访问。
 return db.prepare(`SELECT s.username,s.expires_at,0 AS is_admin FROM auth_sessions s JOIN auth_users u ON u.username=s.username WHERE s.token_hash=? AND s.expires_at>? AND u.enabled=1
 UNION ALL SELECT s.username,s.expires_at,1 AS is_admin FROM auth_admin_sessions s JOIN auth_users u ON u.username=s.username JOIN auth_admins a ON a.username=s.username WHERE s.token_hash=? AND s.expires_at>? AND u.enabled=1`).bind(hash,now,hash,now).first<{username:string;expires_at:number;is_admin:number}>();
}
async function revokeSession(db:AuthDatabase,token:string){
 const hash=await tokenHash(token);
 await db.batch([db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').bind(hash),db.prepare('DELETE FROM auth_admin_sessions WHERE token_hash=?').bind(hash)]);
}
async function limited(db:AuthDatabase,username:string,ip:string,now:number){
 const slot=Math.floor(now/900),expires=(slot+1)*900;
 const buckets=[['ip:'+await tokenHash(ip)+':'+slot,30],['user:'+await tokenHash(username)+':'+slot,10]] as const;
 const results=await db.batch(buckets.map(([key])=>db.prepare('INSERT INTO auth_limits(bucket,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(key,expires)));
 return results.some((r,i)=>Number(r.results[0]?.attempts)>buckets[i]![1]);
}
async function readLogin(request:Request){
 if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return null;
 const reader=request.body?.getReader();if(!reader)return null;
 let size=0;const chunks:Uint8Array[]=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();return null;}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{return JSON.parse(new TextDecoder().decode(bytes));}catch{return null;}
}
// 只允许读取已知市场的状态文件，复用本次已完成的会话校验。
async function statusAsset(env:AuthEnv,url:URL,path:string) {
 try {
  const response=await env.ASSETS.fetch(new Request(new URL(path,url)));
  return response.ok && response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : null;
 } catch { return null; }
}
export async function authGate(request:Request,env:AuthEnv):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname,now=Math.floor(Date.now()/1000);
 const local=(env.LOCAL_DEV===true || env.LOCAL_DEV==='true') && ['localhost','127.0.0.1'].includes(url.hostname);
 if(url.protocol!=='https:' && !local){url.protocol='https:';return secured(new Response(null,{status:308,headers:{Location:url.href}}));}
 const db=env.AUTH_DB;
 if(!db)return json(503,{error:'登录服务尚未配置，请联系网站管理员。'});
 if(path==='/api/auth/login' || path==='/api/auth/logout'){
  if(request.method!=='POST')return json(405,{error:'请求方式不支持。'},{Allow:'POST'});
  if(request.headers.get('origin')!==url.origin)return json(403,{error:'请从本站登录页面发起请求。'});
  if(path==='/api/auth/logout'){
   const token=cookieValue(request,local);if(token)await revokeSession(db,token);
   return json(200,{ok:true},{'Set-Cookie':cookie('',0,local)});
  }
  const input=await readLogin(request);
  if(!input || typeof input.username!=='string' || typeof input.password!=='string' || input.password.length>128 || input.password.length<1 || !/^yq_(?:admin_)?[a-z2-9]{12}$/.test(input.username.trim()))return json(400,{error:'请填写有效的账号和密码。'});
  const username=input.username.trim();
  if(await limited(db,username,request.headers.get('CF-Connecting-IP') || 'local',now))return json(429,{error:'尝试次数较多，请在 15 分钟后重试。'},{'Retry-After':'900'});
  const user=await db.prepare('SELECT u.username,u.salt,u.password_hash,u.iterations,u.enabled,CASE WHEN a.username IS NOT NULL THEN 1 ELSE 0 END AS is_admin FROM auth_users u LEFT JOIN auth_admins a ON a.username=u.username WHERE u.username=?').bind(username).first<{username:string;salt:string;password_hash:string;iterations:number;enabled:number;is_admin:number}>();
  const computed=await passwordHash(input.password,user?.salt || '0'.repeat(32),100000);
  const expected=user?.password_hash || '0'.repeat(64);
  let difference=computed.length^expected.length;for(let i=0;i<64;i++)difference|=(computed.charCodeAt(i)||0)^(expected.charCodeAt(i)||0);
  if(!user || user.enabled!==1 || user.iterations!==100000 || difference!==0)return json(401,{error:'账号或密码不正确。'});
  // 登录轮换 token，并移除当前浏览器旧 token。服务器只保存 token 的 SHA-256 摘要。
  const previous=cookieValue(request,local);if(previous)await revokeSession(db,previous);
  const token=hex(crypto.getRandomValues(new Uint8Array(32)));
  const admin=user.is_admin===1,seconds=admin?ADMIN_SESSION_SECONDS:SESSION_SECONDS;
  await db.batch([
   db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?').bind(now),
   db.prepare('DELETE FROM auth_admin_sessions WHERE expires_at<=?').bind(now),
   db.prepare('DELETE FROM auth_limits WHERE expires_at<=?').bind(now),
   // 表名仅由服务器核对过的管理员身份决定，不接受客户端指定。
   db.prepare(admin?'INSERT INTO auth_admin_sessions(token_hash,username,expires_at) VALUES(?,?,?)':'INSERT INTO auth_sessions(token_hash,username,expires_at) VALUES(?,?,?)').bind(await tokenHash(token),username,now+seconds),
  ]);
  return json(200,{ok:true},{'Set-Cookie':cookie(token,seconds,local)});
 }
 if(path==='/login' || path==='/login.html'){
  if(!['GET','HEAD'].includes(request.method))return json(405,{error:'请求方式不支持。'});
  if(await session(request,db,now,local))return secured(new Response(null,{status:303,headers:{Location:'/'}}));
  return secured(await env.ASSETS.fetch(new Request(new URL('/login.html',url),{method:request.method})));
 }
 if(path==='/fonts/instrument.woff2' || path==='/fonts/geistmono.woff2'){
  if(!['GET','HEAD'].includes(request.method))return json(405,{error:'请求方式不支持。'},{Allow:'GET, HEAD'});
  const font=secured(await env.ASSETS.fetch(new Request(new URL(path,url),{method:request.method})));
  if(font.status===200)font.headers.set('Cache-Control','public, max-age=31536000, immutable');
  return font;
 }
 const user=await session(request,db,now,local);
 if(path==='/api/auth/session'){
  if(!user)return json(401,{error:'请先登录。'});
  const headers:Record<string,string>={};
  if(user.is_admin===1 && user.expires_at<=now+ADMIN_SESSION_SECONDS-ADMIN_RENEW_AFTER){
   const token=cookieValue(request,local);
   await db.prepare('UPDATE auth_admin_sessions SET expires_at=? WHERE token_hash=? AND expires_at>?').bind(now+ADMIN_SESSION_SECONDS,await tokenHash(token),now).run();
   headers['Set-Cookie']=cookie(token,ADMIN_SESSION_SECONDS,local);
  }
  const account={username:user.username,role:user.is_admin===1?'admin':'viewer',persistent:user.is_admin===1};
  const market=url.searchParams.get('market');
  if(market===null)return json(200,account,headers);
  if(!['SG','MY','VN','TH','PH'].includes(market))return json(400,{error:'未知市场。'});
  const localReports=local && env.LOCAL_REPORTS===true;
  const prefix=market==='SG'?'/':localReports?'/markets/'+market+'/':'/'+market.toLowerCase()+'/';
  const [version,state]=await Promise.all([statusAsset(env,url,prefix+'version.json'),localReports?statusAsset(env,url,prefix+'refresh-status.json'):null]);
  return json(200,{...account,version,state},headers);
 }
 if(!user){
  if(path.startsWith('/api/') || !['GET','HEAD'].includes(request.method))return json(401,{error:'请先登录。'});
  return secured(new Response(null,{status:303,headers:{Location:'/login'}}));
 }
 if(path.startsWith('/api/auth/'))return json(404,{error:'接口不存在。'});
 if(path.startsWith('/private/') || path.startsWith('/site/') || path.split('/').some(p=>p.startsWith('.') || p.startsWith('_')) || /\.(sql|sqlite|db|map)$/i.test(path))return json(404,{error:'文件不存在。'});
 return null;
}
export default {
 async fetch(request:Request,env:AuthEnv){
  try{
   const gate=await authGate(request,env);
   if(gate)return gate;
   const url=new URL(request.url);
   if(/^\/(?:my\/|ph\/|th\/|vn\/)?latest(?:\.html)?$/.test(url.pathname)){
    url.pathname=url.pathname.slice(0,url.pathname.lastIndexOf('/')+1);
    return secured(await env.ASSETS.fetch(new Request(url,request)));
   }
   const asset=secured(await env.ASSETS.fetch(request));
   // 仅公共界面代码和样式包含在此白名单中，账号和报告数据始终单独返回。
   const path=new URL(request.url).pathname;
   if(asset.status===200 && /^\/assets\/dashboard-[a-f0-9]{64}\.(css|js)$/.test(path) && /^(text\/css|(?:application|text)\/javascript)\b/i.test(asset.headers.get('Content-Type')||'')){
    asset.headers.set('Cache-Control','private, max-age=31536000, immutable');
   }
   return asset;
  }
  catch{return json(503,{error:'登录服务暂时不可用，请稍后重试。'});}
 }
};
