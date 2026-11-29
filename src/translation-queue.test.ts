import test from 'node:test';
import assert from 'node:assert/strict';
import {fillTranslationCache,isCoolingDown,recordTranslationFailure,clearTranslationFailure,type TranslationFailure} from './translation-queue.ts';
import {isCollectorBusy,shouldResumeTranslationQueue,translationBatchNote} from './translation-refresh.ts';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {titleKey} from './product-details.ts';
import type {Translation,DetailCache} from './product-details.ts';
const record=(name:string):Translation=>({name,zh:'商品 '+name,model:'local',generated_at:'now'});
test('补译队列去重、复用有效缓存，每批保存；缺失项缩小重试，逐条失败不丢其他译名',async()=>{
 const cache:DetailCache<Translation>={version:1,entries:{[titleKey('Toy 1')]:record('Toy 1')}};
 const batches:string[][]=[];let saved=0;
 const result=await fillTranslationCache(['Toy 1','Toy 2','Toy 2','Toy 3','Toy 4'],cache,{
  translate:async names=>{batches.push(names);if(names.length>1)return [record('Toy 2')];if(names[0]==='Toy 4')throw new Error('model unavailable');return names.map(record);},
  checkpoint:async()=>{saved++;}
 });
 assert.equal(result.total,4);assert.equal(result.completed,3);assert.deepEqual(result.remaining,['Toy 4']);
 assert.ok(batches.every(b=>!b.includes('Toy 1')));assert.ok(cache.entries[titleKey('Toy 3')]);assert.equal(saved,batches.length);
});
test('数字改错、空白译名、另一标题不能进入缓存；重启时只补未完成标题',async()=>{
 const cache:DetailCache<Translation>={version:1,entries:{[titleKey('Toy 2')]:{...record('Toy 2'),zh:'玩具3'}}};let calls=0;
 const result=await fillTranslationCache(['Toy 2'],cache,{translate:async()=>{calls++;return calls===1?[record('Wrong 2')]:calls===2?[{...record('Toy 2'),zh:''}]:[record('Toy 2')];},checkpoint:async()=>{}});
 assert.equal(result.remaining.length,0);assert.equal(calls,3);
 await fillTranslationCache(['Toy 2'],cache,{translate:async()=>{throw new Error('must not call');},checkpoint:async()=>{throw new Error('must not checkpoint');}});
});
test('达到单轮预算时保留已保存译名，返回剩余项供发布后续补，不重复请求',async()=>{
 const cache:DetailCache<Translation>={version:1,entries:{}};let calls=0,saved=0;
 const result=await fillTranslationCache(['Toy 1','Toy 2'],cache,{translate:async names=>{calls++;return names.map(record);},checkpoint:async()=>{saved++;},shouldStop:()=>calls>=1},[1]);
 assert.equal(result.interrupted,true);assert.equal(saved,1);assert.equal(result.completed,1);assert.deepEqual(result.remaining,['Toy 2']);assert.ok(cache.entries[titleKey('Toy 1')]);
});
test('发布失败不阻断剩余译名续补，仅在已完成或无进展防死循环时停止续列',()=>{
 assert.equal(shouldResumeTranslationQueue({interrupted:true,remainingCount:100,gained:5,specSafe:false}),true);
 assert.equal(shouldResumeTranslationQueue({interrupted:true,remainingCount:100,gained:0,specSafe:false}),true);
 assert.equal(shouldResumeTranslationQueue({interrupted:true,remainingCount:100,gained:0,specSafe:true}),false);
 assert.equal(shouldResumeTranslationQueue({interrupted:false,remainingCount:0,gained:5,specSafe:false}),false);
});
test('未新增译名时跳过发布不得误报已发布；单条连续失败记录原因并进入冷却',async()=>{
 assert.equal(translationBatchNote({canPublish:true,gained:0,publishCode:0}),'本轮未新增有效译名，已跳过发布，继续后台补译。');
 assert.equal(translationBatchNote({canPublish:true,gained:2,publishCode:0}),'本批已发布；剩余译名将自动续补。');
 assert.equal(translationBatchNote({canPublish:true,gained:2,publishCode:1}),'本轮发布未完成，但已保留本地译名并继续后台补译。');
 const cache:DetailCache<Translation>={version:1,entries:{}},failures:DetailCache<TranslationFailure>={version:1,entries:{}};
 for(let attempt=1;attempt<=3;attempt++){
  await fillTranslationCache(['Stubborn 1'],cache,{
   translate:async()=>[],
   checkpoint:async()=>{},
   onItemFailed:(name,reason,finalPass)=>{if(finalPass)recordTranslationFailure(failures,name,reason,{now:1000});}
  },[1]);
 }
 const f=failures.entries[titleKey('Stubborn 1')];
 assert.ok(f&&f.attempts===3&&f.cooldown_until);
 assert.equal(isCoolingDown(f,'Stubborn 1',2000),true);
 clearTranslationFailure(failures,'Stubborn 1');
 assert.equal(isCoolingDown(failures.entries[titleKey('Stubborn 1')],'Stubborn 1',2000),false);
});

test('isCollectorBusy 同时识别 automation、daily 批次锁与单国报告锁，已退出进程不阻塞',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yq-busy-')),root=pathToFileURL(dir+'/');
 try{
  assert.equal(await isCollectorBusy(root,['SG','VN']),false);
  await writeFile(new URL('.batch.lock',root),JSON.stringify({pid:process.pid}));
  assert.equal(await isCollectorBusy(root,['SG','VN']),true);
  await writeFile(new URL('.batch.lock',root),JSON.stringify({pid:99999999}));
  assert.equal(await isCollectorBusy(root,['SG','VN']),false);
  await writeFile(new URL('.report-VN.lock',root),JSON.stringify({pid:process.pid}));
  assert.equal(await isCollectorBusy(root,['SG','VN']),true);
  await rm(new URL('.report-VN.lock',root));
  await writeFile(new URL('automation-status.json',root),JSON.stringify({pid:process.pid}));
  assert.equal(await isCollectorBusy(root,['SG','VN']),true);
  await writeFile(new URL('automation-status.json',root),JSON.stringify({pid:process.pid,completed_at:'2026-11-29T00:00:00Z'}));
  assert.equal(await isCollectorBusy(root,['SG','VN']),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
