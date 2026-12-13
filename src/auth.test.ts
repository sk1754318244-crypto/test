import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{passwordHash,tokenHash,type AuthEnv} from './auth-worker.ts';
import {sqliteAuth} from './auth-local.ts';
import {AUTH_SCHEMA} from './auth-schema.ts';
const username='yq_abcdefghjkmn',password='Test-Password-not-real-29';
const thumbnail='/product-thumbnails/'+'a'.repeat(64)+'.webp';
async function setup(){
 const db=new DatabaseSync(':memory:');db.exec(AUTH_SCHEMA);
 db.prepare('INSERT INTO auth_users VALUES(?,?,?,?,1)').run(username,'1'.repeat(32),await passwordHash(password,'1'.repeat(32)),100000);
 let assetCalls=0;
 const env:AuthEnv={AUTH_DB:sqliteAuth(db),ASSETS:{async fetch(request){assetCalls++;return new Response(new URL(request.url).pathname==='/login.html'?'登录页面':'PRIVATE REPORT',{headers:{'Content-Type':'text/html'}});}}};
 const send=(path:string,init?:RequestInit)=>worker.fetch(new Request('https://site.test'+path,init),env);
 const login=(pw=password,origin='https://site.test')=>send('/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'},body:JSON.stringify({username,password:pw})});
 return {db,env,send,login,assetCalls:()=>assetCalls};
}
test('未登录时根路径、备用HTML、JSON、POST和伪造Cookie都无法读取私密资产，缺数据库关闭访问',async()=>{
 const h=await setup();
 for(const path of ['/','/latest.html','/index.html','/latest.json','/site/report.json','/other',thumbnail]){
  const response=await h.send(path,{headers:{Cookie:'__Host-yq_session='+'a'.repeat(64)}});
  assert.equal(response.status,303);assert.equal(response.headers.get('location'),'/login');assert.ok(!(await response.text()).includes('PRIVATE REPORT'));
 }
 assert.equal(h.assetCalls(),0);assert.equal((await h.send('/api/data')).status,401);
 assert.equal((await h.send('/latest.html',{method:'POST'})).status,401);
 const missing=await worker.fetch(new Request('https://site.test/'),{ASSETS:h.env.ASSETS});assert.equal(missing.status,503);assert.equal(h.assetCalls(),0);
 assert.equal((await h.send('/login')).status,200);assert.equal(h.assetCalls(),1);
 const font=await h.send('/fonts/instrument.woff2');assert.equal(font.status,200);assert.match(font.headers.get('cache-control')!,/immutable/);
 assert.equal((await h.send('/fonts/instrument.woff2',{method:'POST'})).status,405);
 h.db.close();
});
test('密码校验、CSRF、随机会话摘要、退出和账号停用均在服务端生效，所有响应禁止缓存',async()=>{
 const h=await setup();
 assert.equal((await h.login(password,'https://evil.test')).status,403);
 assert.equal((await h.login('wrong')).status,401);
 const success=await h.login();assert.equal(success.status,200);
 const setCookie=success.headers.get('set-cookie')!;assert.match(setCookie,/HttpOnly; Secure; SameSite=Strict/);assert.match(setCookie,/Max-Age=43200/);
 const cookie=setCookie.split(';')[0]!,token=cookie.split('=')[1]!;
 const stored=h.db.prepare('SELECT token_hash FROM auth_sessions').get() as {token_hash:string};assert.equal(stored.token_hash,await tokenHash(token));assert.notEqual(stored.token_hash,token);
 const report=await h.send('/',{headers:{Cookie:cookie}});assert.equal(await report.text(),'PRIVATE REPORT');assert.match(report.headers.get('cache-control')!,/no-store/);
 assert.equal((await h.send(thumbnail,{headers:{Cookie:cookie}})).status,200);
 assert.equal((await h.send('/private/auth-import.sql',{headers:{Cookie:cookie}})).status,404);
 assert.equal((await h.send('/',{headers:{Cookie:cookie+'; '+cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=0').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=1').run();
 const logout=await h.send('/api/auth/logout',{method:'POST',headers:{Origin:'https://site.test',Cookie:cookie}});assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie')!,/Max-Age=0/);
 assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 assert.equal((await h.send(thumbnail,{headers:{Cookie:cookie}})).status,303);h.db.close();
});
test('过期会话和账号暴力尝试会被阻止，登录请求体有上限',async()=>{
 const h=await setup();const login=await h.login(),cookie=login.headers.get('set-cookie')!.split(';')[0]!;
 h.db.prepare('UPDATE auth_sessions SET expires_at=0').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 for(let i=0;i<9;i++)assert.equal((await h.login('wrong')).status,401);
 const limited=await h.login();assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'900');
 const oversized=await h.send('/api/auth/login',{method:'POST',headers:{Origin:'https://site.test','Content-Type':'application/json'},body:JSON.stringify({username,password:'x'.repeat(5000)})});assert.equal(oversized.status,400);h.db.close();
});
test('管理员身份仅由数据库授予，长期会话按日续期且退出即撤销，普通账号不能自选长期登录',async()=>{
 const h=await setup();
 const spoof=await h.send('/api/auth/login',{method:'POST',headers:{Origin:'https://site.test','Content-Type':'application/json'},body:JSON.stringify({username,password,role:'admin',persistent:true})});
 assert.match(spoof.headers.get('set-cookie')!,/Max-Age=43200/);
 const viewerCookie=spoof.headers.get('set-cookie')!.split(';')[0]!;
 assert.deepEqual(await (await h.send('/api/auth/session',{headers:{Cookie:viewerCookie}})).json(),{username,role:'viewer',persistent:false});
 const admin='yq_admin_abcdefghjkmn';
 h.db.prepare('INSERT INTO auth_users SELECT ?,salt,password_hash,iterations,enabled FROM auth_users WHERE username=?').run(admin,username);
 h.db.prepare('INSERT INTO auth_admins VALUES(?)').run(admin);
 const login=await h.send('/api/auth/login',{method:'POST',headers:{Origin:'https://site.test','Content-Type':'application/json'},body:JSON.stringify({username:admin,password})});
 assert.equal(login.status,200);assert.match(login.headers.get('set-cookie')!,/Max-Age=34560000/);
 const cookie=login.headers.get('set-cookie')!.split(';')[0]!;
 assert.equal((h.db.prepare('SELECT COUNT(*) AS n FROM auth_admin_sessions').get() as {n:number}).n,1);
 const fresh=await h.send('/api/auth/session',{headers:{Cookie:cookie}});assert.equal(fresh.headers.get('set-cookie'),null);
 assert.deepEqual(await fresh.json(),{username:admin,role:'admin',persistent:true});
 const now=Math.floor(Date.now()/1000);
 h.db.prepare('UPDATE auth_admin_sessions SET expires_at=?').run(now+398*86400);
 const renewed=await h.send('/api/auth/session',{headers:{Cookie:cookie}});assert.match(renewed.headers.get('set-cookie')!,/Max-Age=34560000/);
 assert.ok((h.db.prepare('SELECT expires_at FROM auth_admin_sessions').get() as {expires_at:number}).expires_at>=now+400*86400);
 await h.send('/api/auth/logout',{method:'POST',headers:{Origin:'https://site.test',Cookie:cookie}});
 assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 assert.equal((h.db.prepare('SELECT COUNT(*) AS n FROM auth_admin_sessions').get() as {n:number}).n,0);h.db.close();
});
test('管理员长期会话不能绕过停用、撤销身份或过期检查，服务重启后正常会话仍可读取',async()=>{
 const h=await setup();h.db.prepare('INSERT INTO auth_admins VALUES(?)').run(username);
 const login=await h.login(),cookie=login.headers.get('set-cookie')!.split(';')[0]!;
 const request=()=>new Request('https://site.test/',{headers:{Cookie:cookie}});
 // 新的 Worker/绑定对象读取同一持久数据库，无需重复登录。
 assert.equal((await worker.fetch(request(),{...h.env,AUTH_DB:sqliteAuth(h.db)})).status,200);
 h.db.prepare('UPDATE auth_users SET enabled=0').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=1').run();h.db.prepare('DELETE FROM auth_admins').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 h.db.prepare('INSERT INTO auth_admins VALUES(?)').run(username);h.db.prepare('UPDATE auth_admin_sessions SET expires_at=0').run();
 const expired=await h.send('/api/auth/session',{headers:{Cookie:cookie}});assert.equal(expired.status,401);assert.equal(expired.headers.get('set-cookie'),null);h.db.close();
});

test('一次鉴权同时返回当前国家版本，禁用或退出后不能读取版本或商品图',async()=>{
 const h=await setup(),cookie=(await h.login()).headers.get('set-cookie')!.split(';')[0]!;
 const assets:string[]=[];
 h.env.ASSETS.fetch=async request=>{assets.push(new URL(request.url).pathname);return Response.json({market:'MY'});};
 const status=()=>h.send('/api/auth/session?market=MY',{headers:{Cookie:cookie}});
 assert.equal((await (await status()).json()).version.market,'MY');assert.deepEqual(assets,['/my/version.json']);
 h.db.prepare('UPDATE auth_users SET enabled=0').run();assert.equal((await status()).status,401);
 assert.equal((await h.send(thumbnail,{headers:{Cookie:cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=1').run();await h.send('/api/auth/logout',{method:'POST',headers:{Origin:'https://site.test',Cookie:cookie}});
 assert.equal((await status()).status,401);assert.deepEqual(assets,['/my/version.json']);h.db.close();
});

test('只有按内容命名的界面代码可在浏览器复用，版本、榜单和图片均禁止持久缓存',async()=>{
 const h=await setup(),cookie=(await h.login()).headers.get('set-cookie')!.split(';')[0]!;
 h.env.ASSETS.fetch=async request=>new Response('fixture',{headers:{'Content-Type':request.url.endsWith('.js')?'text/javascript':'application/json'}});
 const cache=async(path:string)=>(await h.send(path,{headers:{Cookie:cookie}})).headers.get('cache-control')!;
 const digest='a'.repeat(64);
 assert.match(await cache('/assets/dashboard-'+digest+'.js'),/private, max-age=.*immutable/);
 for(const path of ['/assets/pricing-'+digest+'.json','/assets/sg-30d-'+digest+'.json','/assets/other.js',thumbnail,'/version.json'])assert.match(await cache(path),/no-store/);
 assert.equal((await h.send('/assets/dashboard-'+digest+'.js')).status,303);
 h.db.close();
});
