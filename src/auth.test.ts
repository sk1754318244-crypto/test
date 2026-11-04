import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{passwordHash,tokenHash,type AuthEnv} from './auth-worker.ts';
import {sqliteAuth} from './auth-local.ts';
import {AUTH_SCHEMA} from './auth-schema.ts';
const username='yq_abcdefghjkmn',password='Test-Password-not-real-29';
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
 for(const path of ['/','/latest.html','/index.html','/latest.json','/site/report.json','/other']){
  const response=await h.send(path,{headers:{Cookie:'__Host-yq_session='+'a'.repeat(64)}});
  assert.equal(response.status,303);assert.equal(response.headers.get('location'),'/login');assert.ok(!(await response.text()).includes('PRIVATE REPORT'));
 }
 assert.equal(h.assetCalls(),0);assert.equal((await h.send('/api/data')).status,401);
 assert.equal((await h.send('/latest.html',{method:'POST'})).status,401);
 const missing=await worker.fetch(new Request('https://site.test/'),{ASSETS:h.env.ASSETS});assert.equal(missing.status,503);assert.equal(h.assetCalls(),0);
 assert.equal((await h.send('/login')).status,200);assert.equal(h.assetCalls(),1);h.db.close();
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
 assert.equal((await h.send('/private/auth-import.sql',{headers:{Cookie:cookie}})).status,404);
 assert.equal((await h.send('/',{headers:{Cookie:cookie+'; '+cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=0').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 h.db.prepare('UPDATE auth_users SET enabled=1').run();
 const logout=await h.send('/api/auth/logout',{method:'POST',headers:{Origin:'https://site.test',Cookie:cookie}});assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie')!,/Max-Age=0/);
 assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);h.db.close();
});
test('过期会话和账号暴力尝试会被阻止，登录请求体有上限',async()=>{
 const h=await setup();const login=await h.login(),cookie=login.headers.get('set-cookie')!.split(';')[0]!;
 h.db.prepare('UPDATE auth_sessions SET expires_at=0').run();assert.equal((await h.send('/',{headers:{Cookie:cookie}})).status,303);
 for(let i=0;i<9;i++)assert.equal((await h.login('wrong')).status,401);
 const limited=await h.login();assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'900');
 const oversized=await h.send('/api/auth/login',{method:'POST',headers:{Origin:'https://site.test','Content-Type':'application/json'},body:JSON.stringify({username,password:'x'.repeat(5000)})});assert.equal(oversized.status,400);h.db.close();
});
