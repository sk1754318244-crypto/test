import { mkdir, readFile, readdir, rm, unlink, writeFile,copyFile } from "node:fs/promises";
import { versionedReportPage,dashboardResources,pricingPayload } from "./ranking-report.ts";
import type { RankingReport } from "./dashboard-data.ts";
import { compressProductImage, thumbnailSheet } from "./product-thumbnails.ts";
import { stripTypeScriptTypes } from "node:module";
import {MARKETS,assertMarketSnapshot} from './markets.ts';
import {createHash,randomUUID} from 'node:crypto';
import {publicationManifest} from './publication-model.ts';
import {acquireRunLock} from './run-lock.ts';

// Cloudflare builds only the committed snapshot; no browser sessions or local AI needed.
const root = new URL("../", import.meta.url);
const pricingReference = JSON.parse(await readFile(new URL("site/pricing-reference.json", root), "utf8"));
let marketGMVReference;
try{marketGMVReference=JSON.parse(await readFile(new URL('site/market-gmv-reference.json',root),'utf8'));}catch{marketGMVReference=JSON.parse(await readFile(new URL('data/market-gmv-reference.json',root),'utf8'));}
const output = new URL("dist/", root);
const imageDirectory = new URL('product-thumbnails/', output);
const fontDirectory = new URL('fonts/', output);
const buildId=randomUUID(),builtAt=new Date().toISOString();
await mkdir(output, { recursive: true });
const lockPath=new URL('.build.lock',output);
const lock=await acquireRunLock(lockPath);
try {
await lock.writeFile(JSON.stringify({pid:process.pid,started_at:builtAt}));
await mkdir(imageDirectory, { recursive: true });
await mkdir(fontDirectory, { recursive: true });
await mkdir(new URL('reference-sources/',output),{recursive:true});
for (const font of ['instrument.woff2', 'geistmono.woff2']) {
  await copyFile(new URL(`../assets/fonts/${font}`, import.meta.url), new URL(font, fontDirectory));
}
const copiedSources=new Set<string>();
for(const market of MARKETS){
 let card;try{card=pricingReference.freights?.[market.code]||JSON.parse(await readFile(new URL(`../data/${market.slug}-freight-rate.json`,import.meta.url),'utf8'));}catch{continue;}
 if(!/^reference-sources\/tiktok-sea-\d{8}(?:-[a-f0-9]{12})?\.xlsx$/.test(card.source_file||''))continue;
 const source=new URL('../assets/'+card.source_file,import.meta.url),bytes=await readFile(source);
 if(createHash('sha256').update(bytes).digest('hex')!==card.sha256)throw new Error(market.name+'官方原表 SHA256 不一致，停止发布。');
 if(!copiedSources.has(card.source_file)){await copyFile(source,new URL(card.source_file,output));copiedSources.add(card.source_file);}
}
const assetDir=new URL('assets/',output);
await mkdir(assetDir,{recursive:true});
const publishedAssets=new Set<string>();
async function asset(label:string,extension:string,content:string){
 const hash=createHash('sha256').update(content).digest('hex');
 const name=`${label}-${hash}.${extension}`;
 await writeFile(new URL(name,assetDir),content);
 publishedAssets.add(name);
 return '/assets/'+name;
}
const resources=dashboardResources();
const css=await asset('dashboard','css',resources.css),script=await asset('dashboard','js',resources.script);
const pricing=await asset('pricing','json',JSON.stringify(pricingPayload(pricingReference)));
const publishedImages=new Set<string>();
for(const market of MARKETS){
 const report:RankingReport=JSON.parse(await readFile(new URL(market.code==='SG'?'site/report.json':`site/markets/${market.code}/report.json`,root),'utf8'));
 assertMarketSnapshot(report,market.code);
 const publication=publicationManifest(report,buildId,builtAt);
 const thumbnails=new Map<string,string|null>();
 let unavailableImages=0;
 const uniqueOriginals:string[]=[];
 for(const board of report.boards)for(const product of board.products){
   const original=product.image_data;
   if(original && !thumbnails.has(original)){thumbnails.set(original,null);uniqueOriginals.push(original);}
 }
 let cursor=0;
 await Promise.all(Array.from({length:Math.min(4,uniqueOriginals.length||1)},async()=>{
   while(cursor<uniqueOriginals.length){
     const original=uniqueOriginals[cursor++]!;
     const thumbnail=await compressProductImage(original);
     let name:string|null=null;
     if(thumbnail){
       const bytes=Buffer.from(thumbnail.slice(thumbnail.indexOf(',')+1),'base64');
       name=createHash('sha256').update(bytes).digest('hex')+'.webp';
       if(!publishedImages.has(name)){
         publishedImages.add(name);
         await writeFile(new URL(name,imageDirectory),bytes);
       }
     }else unavailableImages++;
     thumbnails.set(original,name);
   }
 }));
 for(const board of report.boards)for(const product of board.products){
   const original=product.image_data;
   delete product.image_data;
   delete product.image_thumbnail;
   if(!original)continue;
   const name=thumbnails.get(original);
   if(name){
     product.image_thumbnail='/product-thumbnails/'+name;
     delete product.image_url;
   }
 }
 for(const board of report.boards){
   board.thumbnail_sheets=[];
   for(let start=0;start<board.products.length;start+=20){
     const files=board.products.slice(start,start+20).map(p=>p.image_thumbnail);
     const sheet=await thumbnailSheet(await Promise.all(files.map(file=>file?readFile(new URL(file.slice(1),output)):null)));
     if(!sheet){board.thumbnail_sheets.push(null);continue;}
     const name=createHash('sha256').update(sheet).digest('hex')+'.webp';
     if(!publishedImages.has(name)){await writeFile(new URL(name,imageDirectory),sheet);publishedImages.add(name);}
     board.thumbnail_sheets.push('/product-thumbnails/'+name);
   }
 }
 if(unavailableImages)console.warn(`${market.name}有 ${unavailableImages} 张旧图片无法压缩，使用可用的源图链接或占位。`);
 const board30=await asset(market.slug+'-30d','json',JSON.stringify({market:market.code,generated_at:report.generated_at,board:report.boards.find(b=>b.period_days===30)}));
 const initialReport={...report,boards:report.boards.filter(b=>b.period_days===7)};
 const {html,contentId}=versionedReportPage(initialReport,{staticSite:true,marketGMVReference,assets:{css,script,pricing,board30}});
 if(Buffer.byteLength(html)>24*1024*1024)throw new Error(`${market.name}页面过大，需要先拆分图片资源。`);
 const dir=market.code==='SG'?output:new URL(market.slug+'/',output);
 await mkdir(dir,{recursive:true});
 await writeFile(new URL('index.html',dir),html);
 await rm(new URL('latest.html',dir),{force:true});
 await writeFile(new URL('version.json',dir),JSON.stringify({...publication,content_id:contentId}));
 console.log(`${market.name}静态页已生成；采集日 ${report.report_date}，7/30 天各 ${report.boards.map((b:{products:unknown[]})=>b.products.length).join('/')} 条。`);
}
await writeFile(new URL('pricing-reference.json',output),JSON.stringify(pricingReference));
await writeFile(new URL("login.html",output),await readFile(new URL("src/login.html",root),"utf8"));
await writeFile(new URL("_worker.js",output),stripTypeScriptTypes(await readFile(new URL("src/auth-worker.ts",root),"utf8")));
await writeFile(new URL("_routes.json",output),JSON.stringify({version:1,include:["/*"],exclude:[]}));
await writeFile(new URL("_headers", output), "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Cache-Control: no-cache\n");
for(const file of await readdir(assetDir)){
 if(/^(?:dashboard|pricing|(?:sg|my|th|ph|vn)-30d)-[a-f0-9]{64}\.(?:css|js|json)$/.test(file)&&!publishedAssets.has(file))await unlink(new URL(file,assetDir));
}
for(const file of await readdir(imageDirectory)){
 if(/^[a-f0-9]{64}\.webp$/.test(file)&&!publishedImages.has(file))await unlink(new URL(file,imageDirectory));
}
console.log('五国静态网站已生成：dist/；所有页面共用服务端登录保护。');
} finally {
 await lock.close();
 await unlink(lockPath);
}
