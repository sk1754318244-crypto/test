import { readFile,writeFile,rename,unlink,mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { attachProductDetails,detailCache,safeImageUrl,titleKey,translateBatch,imageCacheFile } from './product-details.ts';
import type { Translation,ProductImage } from './product-details.ts';
import type { RankingReport } from './dashboard-data.ts';
import { acquireRunLock } from './run-lock.ts';
import { reportHtml } from './ranking-report.ts';
import {marketFromArgs,marketOutput,rankingsRoot} from './markets.ts';
const market=marketFromArgs(),snapshotOnly=process.argv.includes('--from-snapshot');
const root=new URL('../',import.meta.url),output=marketOutput(market),dataDir=new URL('data/',root);
async function atomic(file:URL,data:unknown) {const temp=new URL(file.href+'.tmp');await writeFile(temp,JSON.stringify(data,null,2)+'\n');await rename(temp,file);}
async function translations(report:RankingReport) {
  const file=new URL('product-translations.json',dataDir),lockPath=new URL('.product-translations.lock',dataDir),lock=await acquireRunLock(lockPath);
  await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
  try {
    const cache=await detailCache<Translation>('product-translations.json');
    const names=[...new Set(report.boards.flatMap(b=>b.products.map(p=>p.name)))];
    const pending=names.filter(name=>cache.entries[titleKey(name)]?.name!==name);
    console.log(`中文译名缓存 ${names.length-pending.length}/${names.length}，准备翻译 ${pending.length} 条。`);
    // 多语种长标题用较小批次，减少型号、数量在翻译中遗漏后反复重试。
    for(let start=0;start<pending.length;start+=4) {
      const batch=pending.slice(start,start+4);
      let records:Translation[]=[];
      try {records=await translateBatch(batch);} catch(error) {console.warn('本批翻译待重试：'+(error as Error).message);}
      for(const record of records)cache.entries[titleKey(record.name)]=record;
      await atomic(file,cache);
      console.log(`中文译名已缓存 ${names.filter(name=>cache.entries[titleKey(name)]?.name===name).length}/${names.length}。`);
    }
    for(const name of names.filter(name=>!cache.entries[titleKey(name)])) {
      try { for(const record of await translateBatch([name]))cache.entries[titleKey(name)]=record;await atomic(file,cache); }
      catch(error){console.warn('该标题暂未取得中文翻译：'+(error as Error).message);}
    }
    console.log(`中文译名完成 ${names.filter(name=>cache.entries[titleKey(name)]?.name===name).length}/${names.length}。`);
  }finally {await lock.close();await unlink(lockPath);}
}
async function images(report:RankingReport) {
  const {OfficialRankSource,openRankSource}=await import('./ranking-source.ts');
  const cacheFile=imageCacheFile(report.market),file=new URL(cacheFile,dataDir),lockPath=new URL(`.product-images-${report.market}.lock`,dataDir),lock=await acquireRunLock(lockPath);
  await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
  try {
  const cache=await detailCache<ProductImage>(cacheFile);
  const targets=new Map(report.boards.flatMap(b=>b.products).map(p=>[p.key,p]));
  const urls=new Map(report.boards.flatMap(b=>b.products).filter(p=>safeImageUrl(p.image_url)).map(p=>[p.key,p.image_url!]));
  const identity=(p:{name:string;shop:string})=>JSON.stringify([p.name,p.shop]);
  function remember(products:RankingReport['boards'][number]['products']) {
    const counts=new Map<string,number>(),oldIdentities=new Map<string,string[]>();
    for(const p of products)counts.set(identity(p),(counts.get(identity(p))||0)+1);
    for(const [key,p] of targets)oldIdentities.set(identity(p),[...(oldIdentities.get(identity(p))||[]),key]);
    for(const p of products) {
      if(!safeImageUrl(p.image_url) || counts.get(identity(p))!==1)continue;
      const matches=oldIdentities.get(identity(p))||[];
      const key=targets.has(p.key)?p.key:matches.length===1?matches[0]:null;
      if(key)urls.set(key,p.image_url!);
    }
  }
  if(!snapshotOnly && !process.argv.includes('--daily') && [...targets.keys()].some(key=>!cache.entries[key] && !urls.has(key))) {
    const connection=await openRankSource(report.market);
    try {
      const source=new OfficialRankSource(connection.page,3000,report.market);
      for(const days of [7,30]) {
        const board=await source.board(days,200,undefined,false);
        remember(board.products);
      }
      const missing=()=>[...targets.values()].filter(p=>!cache.entries[p.key] && !urls.has(p.key));
      if(missing().length){
        for(const days of [30,7]){
          if(!missing().length)break;
          await source.resetCategory();await source.range(days);await source.pageSize();
          const categories=await source.categories();
          for(const name of new Set(missing().map(p=>p.category).filter(Boolean))){
            const category=categories.find(c=>c.name===name);if(!category)continue;
            await source.category(category.id);
            const result=await source.collect(200,false);remember(result.products);
            console.log(days+'天图片类别补读：'+name+'，仍缺来源 '+missing().length+' 件。');
            if(!missing().length)break;
          }
          await source.category(null);
        }
      }
    }finally {await connection.close();}
  }
  let done=0;
  for(const [key,p] of targets) {
    if(cache.entries[key]?.name===p.name && cache.entries[key]?.shop===p.shop && cache.entries[key]?.price_range===p.price_range){done++;continue;}
    const url=safeImageUrl(urls.get(key));if(!url)continue;
    cache.entries[key]={name:p.name,shop:p.shop,price_range:p.price_range,image_url:url,image_data:'',collected_at:new Date().toISOString()};
    try {
      const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
      const type=response.headers.get('content-type')?.split(';')[0];
      if(!response.ok || !['image/jpeg','image/png','image/webp'].includes(type||''))continue;
      if(Number(response.headers.get('content-length'))>290000)continue;
      const reader=response.body?.getReader();if(!reader)continue;
      const chunks:Uint8Array[]=[];let size=0;
      while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>290000){await reader.cancel();break;}chunks.push(part.value);}
      if(size>290000)continue;
      cache.entries[key]={name:p.name,shop:p.shop,price_range:p.price_range,image_url:url,image_data:`data:${type};base64,${Buffer.concat(chunks).toString('base64')}`,collected_at:new Date().toISOString()};
      done++;if(done%20===0){await atomic(file,cache);console.log(`商品图片已缓存 ${done}/${targets.size}。`);}
    }catch{/* 单张图片失败保持缺失，不能替换成其他商品。 */}
  }
  await atomic(file,cache);console.log(`商品图片完成 ${done}/${targets.size}；未取得的图片保留明确占位。`);
  }finally{await lock.close();await unlink(lockPath);}
}
async function apply() {
  const report=await attachProductDetails(JSON.parse(await readFile(new URL('latest.json',output),'utf8')));
  if(report.market!==market)throw new Error('快照国家不匹配，停止合并。');
  const html=reportHtml(report);
  await atomic(new URL('latest.json',output),report);
  const temp=new URL('latest-html.tmp',output);
  await writeFile(temp,html,'utf8');await rename(temp,new URL('latest.html',output));
  console.log('图片与中文译名已合并到当前网页，原始采集日期及统计数值保持不变。');
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  await mkdir(dataDir,{recursive:true});
  const lockPath=new URL('.daily.lock',rankingsRoot);
  const requiresLock=!process.argv.includes('--cache-only') || (!process.argv.includes('--translations-only') && !snapshotOnly);
  const lock=requiresLock?await acquireRunLock(lockPath):null;
  if(lock)await lock.writeFile(JSON.stringify({pid:process.pid,started_at:new Date().toISOString()}));
  try {
    const report=JSON.parse(await readFile(new URL('latest.json',output),'utf8')) as RankingReport;
    if(report.market!==market)throw new Error('快照国家不匹配，停止补充商品资料。');
    if(process.argv.includes('--daily') && report.report_date!==new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())){console.log('今日没有新榜单，跳过商品详情补充。');}
    else {
      if(!process.argv.includes('--apply-only')) {
        if(!process.argv.includes('--images-only'))await translations(report);
        if(!process.argv.includes('--translations-only'))await images(report);
      }
      if(!process.argv.includes('--cache-only'))await apply();
    }
  }finally {if(lock){await lock.close();await unlink(lockPath);}}
}
