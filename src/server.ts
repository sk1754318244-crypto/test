import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";
import { freightResearch } from "./freight-research.ts";
import { atomicJson } from "./atomic-file.ts";
import { Readable } from "node:stream";
import { authGate, secured } from "./auth-worker.ts";
import { localAuth } from "./auth-local.ts";
import {marketInfo} from './markets.ts';

const output=new URL("../output/rankings/",import.meta.url),root=fileURLToPath(output).replace(/\/$/,"");
const port=8765;
const authDb=localAuth();
let job:{status:string;step:string;market?:string;question?:string;result?:unknown;error?:string;started_at?:string;completed_at?:string}={status:"idle",step:"等待联网检索"};
try{const saved=JSON.parse(await readFile(new URL("freight-research.json",output),"utf8"));if(saved.status==="ok"&&saved.result?.model&&!String(saved.result.model).includes(":cloud"))job=saved;}catch{}
const types:Record<string,string>={".html":"text/html; charset=utf-8",".json":"application/json; charset=utf-8",".jpg":"image/jpeg",".png":"image/png",".webp":"image/webp",".woff2":"font/woff2",".csv":"text/csv; charset=utf-8",".md":"text/plain; charset=utf-8",".xlsx":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
const server=createServer(async(req,res)=>{
  const json=(status:number,data:unknown)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(data));};
  try {
    if(!["127.0.0.1:8765","localhost:8765"].includes(req.headers.host||""))return json(403,{error:"仅允许本机访问"});
    const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join('; '):value);
    const method=req.method || 'GET';
    const authRequest=new Request('http://'+req.headers.host+(req.url || '/'),{method,headers,...(req.url==='/api/auth/login' && method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})} as RequestInit);
    const gate=await authGate(authRequest,{AUTH_DB:authDb,LOCAL_DEV:true,LOCAL_REPORTS:true,ASSETS:{fetch:async request=>{
      const path=new URL(request.url).pathname;
      if(path==='/login.html')return new Response(request.method==='HEAD'?null:await readFile(new URL('./login.html',import.meta.url),'utf8'),{headers:{'Content-Type':'text/html; charset=utf-8'}});
      if(path==='/fonts/instrument.woff2'||path==='/fonts/geistmono.woff2')return new Response(request.method==='HEAD'?null:await readFile(new URL('../assets'+path,import.meta.url)),{headers:{'Content-Type':'font/woff2'}});
      if(!/^\/(?:markets\/(?:MY|VN|TH|PH)\/)?(?:version|refresh-status)\.json$/.test(path))return new Response(null,{status:404});
      return new Response(await readFile(new URL(path.slice(1),output),'utf8'),{headers:{'Content-Type':'application/json'}});
    }}});
    if(gate){res.writeHead(gate.status,Object.fromEntries(gate.headers));res.end(Buffer.from(await gate.arrayBuffer()));return;}
    // 对本机已登录页面也禁用缓存，避免退出后浏览器复用旧响应。
    const security=secured(new Response(null));for(const [key,value] of security.headers)res.setHeader(key,value);
    const path=new URL(req.url||"/","http://127.0.0.1:8765").pathname;
    if(path==="/api/health" && req.method==="GET")return json(200,{service:"sg-daily",local_ai:true});
    if(path==="/api/freight-research"){
      if(req.method==="GET")return json(200,job);
      if(req.method!=="POST")return json(405,{error:"方法不支持"});
      if(!["http://127.0.0.1:8765","http://localhost:8765"].includes(req.headers.origin||"") || req.headers["content-type"]?.split(";")[0]!=="application/json")return json(403,{error:"请从本机网页发起请求"});
      if(job.status==="running")return json(409,job);
      let body="";for await(const chunk of req){body+=chunk;if(body.length>4096)return json(413,{error:"问题过长"});}
      const input=JSON.parse(body||"{}");if(typeof input.question!=="string"||!input.question.trim()||input.question.length>180)return json(400,{error:"请输入不超过180字的物流问题"});
      let market:string;try{market=marketInfo(input.market??'SG').code;}catch{return json(400,{error:'请选择有效站点'});}
      const question=input.question.trim();job={status:"running",step:"准备联网检索",market,question,started_at:new Date().toISOString()};json(202,job);
      void freightResearch(question,{market,onStep:step=>{job={...job,step};}}).then(async result=>{job={...job,status:"ok",step:"联网检索与本机解读已完成",result,completed_at:new Date().toISOString()};await atomicJson(new URL("freight-research.json",output),job);}).catch(error=>{job={...job,status:"failed",step:"本次解读未完成",error:error instanceof Error?error.message:"未知错误",completed_at:new Date().toISOString()};});return;
    }
    if(!["GET","HEAD"].includes(req.method||""))return json(405,{error:"方法不支持"});
    const relative=decodeURIComponent(path==="/"?"/latest.html":path);
    if(relative.split("/").some(p=>p.startsWith(".")||p==="logs") || !types[extname(relative)])return json(404,{error:"文件不存在"});
    const file=await realpath(resolve(root,"."+relative));if(!file.startsWith(root+sep))return json(403,{error:"路径无效"});
    const bytes=await readFile(file);res.writeHead(200,{"Content-Type":types[extname(file)]!,"Content-Length":bytes.length,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(req.method==="HEAD"?undefined:bytes);
  }catch(error){json((error as NodeJS.ErrnoException).code==="ENOENT"?404:400,{error:"请求失败，请检查输入或本地文件"});}
});
server.listen(port,"127.0.0.1",()=>console.log(`本地网页与 DeepSeek 联网入口：http://127.0.0.1:${port}/latest.html#pricing`));
