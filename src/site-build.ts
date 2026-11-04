import { mkdir, readFile, writeFile,copyFile } from "node:fs/promises";
import { reportHtml } from "./ranking-report.ts";
import { stripTypeScriptTypes } from "node:module";
import {MARKETS,assertMarketSnapshot} from './markets.ts';
import {createHash} from 'node:crypto';

// Cloudflare builds only the committed snapshot; no browser sessions or local AI needed.
const root = new URL("../", import.meta.url);
const pricingReference = JSON.parse(await readFile(new URL("site/pricing-reference.json", root), "utf8"));
const output = new URL("dist/", root);
await mkdir(output, { recursive: true });
await mkdir(new URL('reference-sources/',output),{recursive:true});
const copiedSources=new Set<string>();
for(const market of MARKETS){
 let card;try{card=JSON.parse(await readFile(new URL(`../data/${market.slug}-freight-rate.json`,import.meta.url),'utf8'));}catch{continue;}
 if(!/^reference-sources\/tiktok-sea-\d{8}\.xlsx$/.test(card.source_file||''))continue;
 const source=new URL('../assets/'+card.source_file,import.meta.url),bytes=await readFile(source);
 if(createHash('sha256').update(bytes).digest('hex')!==card.sha256)throw new Error(market.name+'官方原表 SHA256 不一致，停止发布。');
 if(!copiedSources.has(card.source_file)){await copyFile(source,new URL(card.source_file,output));copiedSources.add(card.source_file);}
}
for(const market of MARKETS){
 const report=JSON.parse(await readFile(new URL(market.code==='SG'?'site/report.json':`site/markets/${market.code}/report.json`,root),'utf8'));
 assertMarketSnapshot(report,market.code);
 const html=reportHtml(report,{staticSite:true,pricingReference});
 if(Buffer.byteLength(html)>24*1024*1024)throw new Error(`${market.name}页面过大，需要先拆分图片资源。`);
 const dir=market.code==='SG'?output:new URL(market.slug+'/',output);
 await mkdir(dir,{recursive:true});
 await writeFile(new URL('index.html',dir),html);
 await writeFile(new URL('latest.html',dir),html);
 console.log(`${market.name}静态页已生成；采集日 ${report.report_date}，7/30 天各 ${report.boards.map((b:{products:unknown[]})=>b.products.length).join('/')} 条。`);
}
await writeFile(new URL("login.html",output),await readFile(new URL("src/login.html",root),"utf8"));
await writeFile(new URL("_worker.js",output),stripTypeScriptTypes(await readFile(new URL("src/auth-worker.ts",root),"utf8")));
await writeFile(new URL("_routes.json",output),JSON.stringify({version:1,include:["/*"],exclude:[]}));
await writeFile(new URL("_headers", output), "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/index.html\n  Cache-Control: no-cache\n/latest.html\n  Cache-Control: no-cache\n");
console.log('五国静态网站已生成：dist/；所有页面共用服务端登录保护。');
