import { readFile,unlink,mkdir } from 'node:fs/promises';
import { attachProductDetails,detailCache,safeImageUrl,translateBatch,imageCacheFile,translationCache,matchesProductImage } from './product-details.ts';
import type { DetailCache,ProductImage } from './product-details.ts';
import type { RankingReport } from './dashboard-data.ts';
import { dateKey, type RankedProduct } from './ranking-model.ts';
import { compressProductImage, downloadProductImage } from './product-thumbnails.ts';
import { acquireRunLock } from './run-lock.ts';
import { acquireReportLocks } from './report-lock.ts';
import { saveLatestReport } from './refresh-report.ts';
import {marketFromArgs,marketOutput} from './markets.ts';
import {atomicJson} from './atomic-file.ts';
import {fillTranslationCache} from './translation-queue.ts';
const market=marketFromArgs(),snapshotOnly=process.argv.includes('--from-snapshot');
const root=new URL('../',import.meta.url),output=marketOutput(market),dataDir=new URL('data/',root);
async function translations(report:RankingReport) {
  const file=new URL('product-translations.json',dataDir),lockPath=new URL('.product-translations.lock',dataDir),lock=await acquireRunLock(lockPath);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
    const cache=await translationCache();
    const names=report.boards.flatMap(board=>board.products.map(product=>product.name));
    const result=await fillTranslationCache(names,cache,{
      translate:batch=>translateBatch(batch),
      checkpoint:()=>atomicJson(file,cache),
      progress:(done,total)=>console.log(`中文译名已缓存 ${done}/${total}。`),
      error:message=>console.warn('本批译名未完成：'+message),
    },[4,1]);
    console.log(`中文译名完成 ${result.completed}/${result.total}。`);
  }finally {await lock.close();await unlink(lockPath);}
}
async function withImageCache(work:(cache:DetailCache<ProductImage>,save:()=>Promise<void>)=>Promise<void>) {
  const name=imageCacheFile(market),file=new URL(name,dataDir),lockPath=new URL(`.product-images-${market}.lock`,dataDir);
  const lock=await acquireRunLock(lockPath);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
    const cache=await detailCache<ProductImage>(name);
    await work(cache,()=>atomicJson(file,cache));
  } finally {await lock.close();await unlink(lockPath);}
}

async function compressImageCache() {
  await withImageCache(async (cache,save)=>{
    let changed=0,unreadable=0,before=0,after=0;
    for(const entry of Object.values(cache.entries)) {
      if(!entry?.image_data)continue;
      before+=entry.image_data.length;
      const thumbnail=await compressProductImage(entry.image_data);
      if(!thumbnail)unreadable++;
      else if(thumbnail!==entry.image_data){entry.image_data=thumbnail;changed++;}
      after+=entry.image_data.length;
    }
    if(changed)await save();
    console.log(`${market} 图片缓存：压缩 ${changed} 张；Base64 ${before} → ${after} 字节；保留原缓存的不可读图片 ${unreadable} 张。`);
  });
}

async function recoverImageUrls(targets:Map<string,RankedProduct>,urls:Map<string,string>,hasImage:(product:RankedProduct)=>boolean) {
  const {OfficialRankSource,openRankSource}=await import('./ranking-source.ts');
  const identity=(p:{name:string;shop:string})=>JSON.stringify([p.name,p.shop]);
  const oldIdentities=new Map<string,string[]>();
  for(const [key,p] of targets)oldIdentities.set(identity(p),[...(oldIdentities.get(identity(p))||[]),key]);
  function remember(products:RankedProduct[]) {
    const counts=new Map<string,number>();
    for(const p of products)counts.set(identity(p),(counts.get(identity(p))||0)+1);
    for(const p of products) {
      const url=safeImageUrl(p.image_url);
      if(!url || counts.get(identity(p))!==1)continue;
      const matches=oldIdentities.get(identity(p))||[];
      const key=targets.has(p.key)?p.key:matches.length===1?matches[0]:null;
      if(key)urls.set(key,url);
    }
  }
  const connection=await openRankSource(market);
  try {
    const source=new OfficialRankSource(connection.page,3000,market);
    for(const days of [7,30]){
      const board=await source.board(days,200,undefined,false);
      remember(board.products);
    }
    const missing=()=>[...targets.values()].filter(p=>!hasImage(p)&&!urls.has(p.key));
    for(const days of [30,7]){
      if(!missing().length)break;
      await source.resetCategory();
      await source.range(days);
      await source.pageSize();
      const categories=await source.categories();
      for(const name of new Set(missing().map(p=>p.category).filter(Boolean))){
        const category=categories.find(c=>c.name===name);
        if(!category)continue;
        await source.category(category.id);
        const result=await source.collect(200,false);
        remember(result.products);
        console.log(days+'天图片类别补读：'+name+'，仍缺来源 '+missing().length+' 件。');
        if(!missing().length)break;
      }
      await source.category(null);
    }
  }finally {await connection.close();}
}

async function images(report:RankingReport,daily:boolean) {
  await withImageCache(async (cache,save)=>{
    const targets=new Map<string,RankedProduct>(),urls=new Map<string,string>();
    for(const board of report.boards)for(const product of board.products){
      if(!targets.has(product.key))targets.set(product.key,product);
      const url=safeImageUrl(product.image_url);
      if(url&&!urls.has(product.key))urls.set(product.key,url);
    }
    const available=new Set<string>();
    let unsaved=0;
    for(const p of targets.values()){
      const entry=cache.entries[p.key];
      if(!matchesProductImage(p,entry))continue;
      const thumbnail=await compressProductImage(entry.image_data);
      if(!thumbnail)continue;
      available.add(p.key);
      if(thumbnail!==entry.image_data){entry.image_data=thumbnail;unsaved++;}
    }
    if(unsaved){await save();unsaved=0;}
    const hasImage=(p:RankedProduct)=>available.has(p.key);
    if(!daily&&!snapshotOnly&&[...targets.values()].some(p=>!hasImage(p)&&!urls.has(p.key))){
      await recoverImageUrls(targets,urls,hasImage);
    }
    const pending=[...targets.values()].filter(p=>!hasImage(p)&&urls.has(p.key));
    const downloads=new Map<string,Promise<string|null>>();
    const budgetArg=Number(process.argv.find(a=>a.startsWith('--budget-ms='))?.slice('--budget-ms='.length)||0);
    const configuredDaily=Number(process.env.IMAGE_DAILY_TIMEOUT_MS||45_000);
    const budgetMs=budgetArg>0?Math.min(300_000,Math.max(5_000,budgetArg)):daily?Math.min(180_000,Math.max(5_000,Number.isFinite(configuredDaily)?configuredDaily:45_000)):0;
    const deadline=budgetMs>0?AbortSignal.timeout(budgetMs):undefined;
    let added=0;
    for(let start=0;start<pending.length&&!deadline?.aborted;start+=8){
      await Promise.all(pending.slice(start,start+8).map(async p=>{
        const url=urls.get(p.key)!;
        let request=downloads.get(url);
        if(!request){
          const timeout=AbortSignal.timeout(10_000);
          request=downloadProductImage(url,deadline?AbortSignal.any([deadline,timeout]):timeout);
          downloads.set(url,request);
        }
        const thumbnail=await request;
        if(!thumbnail)return;
        cache.entries[p.key]={name:p.name,shop:p.shop,price_range:p.price_range,image_url:url,image_data:thumbnail,collected_at:new Date().toISOString()};
        available.add(p.key);
        added++;
        unsaved++;
      }));
      if(unsaved>=24){await save();unsaved=0;}
    }
    if(unsaved)await save();
    console.log(`商品图片缓存 ${available.size}/${targets.size}（本轮新增 ${added} 张）；缺失或下载失败的图片下次可重试${deadline?.aborted?'（已达到本轮下载时限）':''}。`);
  });
}
async function apply(snapshot:RankingReport) {
  const report=await attachProductDetails(snapshot);
  await saveLatestReport(output,report);
  console.log('图片与中文译名已合并到当前网页，原始采集日期及统计数值保持不变。');
}

async function main(){
  await mkdir(dataDir,{recursive:true});
  if(process.argv.includes('--compress-image-cache'))return compressImageCache();
  const daily=process.argv.includes('--daily');
  const cacheOnly=process.argv.includes('--cache-only');
  const translationsOnly=process.argv.includes('--translations-only');
  const requiresLock=!cacheOnly || (!translationsOnly && !snapshotOnly);
  const lock=requiresLock?await acquireReportLocks([market]):null;
  try {
    const report=JSON.parse(await readFile(new URL('latest.json',output),'utf8')) as RankingReport;
    if(report.market!==market)throw new Error('快照国家不匹配，停止补充商品资料。');
    const expected=process.argv.find(arg=>arg.startsWith('--expected-source='))?.slice('--expected-source='.length);
    if(expected&&report.generated_at!==expected)throw new Error('快照已被更新，停止旧任务补充资料。');
    if(daily&&report.report_date!==dateKey()){
      console.log('今日没有新榜单，跳过商品详情补充。');
      return;
    }
    if(!process.argv.includes('--apply-only')){
      if(!daily&&!process.argv.includes('--images-only'))await translations(report);
      if(!translationsOnly)await images(report,daily);
    }
    if(daily)console.log('每日发布合并已有译名和已压缩的图片，不等待新标题翻译。');
    if(!cacheOnly)await apply(report);
  }finally {if(lock)await lock.close();}
}

await main();
