import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {marketGMVEstimate,refreshMarketReference,validateMarketReference,type MarketGMVReference} from './market-gmv.ts';
import {MARKETS} from './markets.ts';
const seed=JSON.parse(await readFile(new URL('../data/market-gmv-reference.json',import.meta.url),'utf8')) as MarketGMVReference;
const now=new Date('2026-11-06T01:00:00Z');

test('五国全市场基准按两个报告期各自日均折算，不用 Top200 放大，不累加半年总量',()=>{
 validateMarketReference(seed);
 for(const m of MARKETS){
  const seven=marketGMVEstimate(seed,m.code,7,now),thirty=marketGMVEstimate(seed,m.code,30,now);
  assert.equal(seven.status,'estimated');assert.equal(thirty.status,'estimated');
  assert.ok(seven.low!>0&&seven.high!>=seven.low!);assert.ok(Math.abs(thirty.low!/seven.low!-30/7)<1e-9);
  assert.equal(seven.low,seed.periods[0]!.gmv_usd[m.code]!/181*7);
  assert.equal(seven.high,seed.periods[1]!.gmv_usd[m.code]!/181*7);
  if(seven.status==='estimated'){assert.equal(seven.currency,'USD');assert.match(seven.limitations.join(''),/不是统计置信区间/);assert.equal(seven.source.published_at,'2026-08-06');}
 }
});
test('坏数据、缺少该国总量、无效日期或报告过旧时显示不可用，不能填零或拿邻国代替',()=>{
 assert.equal(marketGMVEstimate(null,'SG',7,now).status,'unavailable');
 for(const invalid of [NaN,0,-1,undefined]){const data=structuredClone(seed);data.periods[1]!.gmv_usd.SG=invalid as number;assert.equal(marketGMVEstimate(data,'SG',7,now).status,'unavailable');}
 const dates=structuredClone(seed);dates.periods[0]!.end_date='2025-02-30';assert.throws(()=>validateMarketReference(dates));
 assert.equal(marketGMVEstimate(seed,'SG',28,now).status,'unavailable');
 assert.equal(marketGMVEstimate(seed,'XX',7,now).status,'unavailable');
 assert.equal(marketGMVEstimate(seed,'SG',7,new Date('2026-08-01')).status,'unavailable');
 assert.equal(marketGMVEstimate(seed,'SG',7,new Date('2028-01-01')).status,'unavailable');
});
test('报告周期按实际天数折算，覆盖闰年；区间不依赖报告数组顺序',()=>{
 const data=structuredClone(seed);data.periods[0]!.start_date='2024-01-01';data.periods[0]!.end_date='2024-06-30';data.periods.reverse();
 const result=marketGMVEstimate(data,'SG',7,now);assert.equal(result.low,100000000/182*7);assert.equal(result.high,500000000/181*7);
});
test('每日脚本只核验受信机构的汇总图表，成功缓存按北京时间自然日复用',async()=>{
 const bytes=new TextEncoder().encode('reviewed chart'),data=structuredClone(seed);data.source.chart_sha256=createHash('sha256').update(bytes).digest('hex');let requests=0;
 const fetcher:typeof fetch=async(url,options)=>{requests++;assert.equal(new URL(String(url)).hostname,'thelowdown.momentum.asia');assert.equal(options?.redirect,'error');return new Response(bytes,{headers:{'content-type':'image/png'}});};
 const first=await refreshMarketReference(data,null,fetcher,new Date('2026-11-05T23:30:00Z'));
 assert.equal(first.check_status,'verified');
 const again=await refreshMarketReference(data,first,fetcher,new Date('2026-11-06T10:30:00Z'));
 assert.equal(requests,1);assert.equal(again.verified_at,first.verified_at);
 await refreshMarketReference(data,first,fetcher,new Date('2026-11-06T16:01:00Z'));assert.equal(requests,2);
});
test('来源变化、错误响应或无法访问时保留原基准及成功核验时间，不伪造更新',async()=>{
 const old={...seed,check_status:'verified' as const,verified_at:'2026-11-05T01:00:00Z'};
 const changed=await refreshMarketReference(seed,old,async()=>new Response('changed',{headers:{'content-type':'image/png'}}),now);
 assert.equal(changed.check_status,'source_changed');assert.equal(changed.verified_at,old.verified_at);assert.deepEqual(changed.periods,old.periods);
 const unavailable=await refreshMarketReference(seed,old,async()=>new Response('Forbidden',{status:403}),now);
 assert.equal(unavailable.check_status,'unavailable');assert.equal(unavailable.verified_at,old.verified_at);
 const xss=structuredClone(seed);xss.source.chart_url='http://127.0.0.1:11434/private';let called=false;
 await assert.rejects(refreshMarketReference(xss,old,async()=>{called=true;return new Response('secret');},now),/HTTPS/);assert.equal(called,false);
});
