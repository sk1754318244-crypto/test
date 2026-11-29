import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {EventEmitter} from 'node:events';
import {categoryCheckpoint} from './category-checkpoint.ts';
import {OfficialRankSource} from './ranking-source.ts';
import type {OfficialBoard,RankedProduct} from './ranking-model.ts';
import type {Page} from 'playwright';

test('验证中断后仅续读剩余类目，检查点不能跨国家、窗口、榜单或类目表复用',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'category-checkpoint-')),output=pathToFileURL(directory+'/');
 const board={period_days:7,start_date:'2026-11-12',end_date:'2026-11-18',products:[{key:'one',category:null},{key:'two',category:null}]} as OfficialBoard;
 const categories=[{id:'a',name:'类目甲'},{id:'b',name:'类目乙'}],source='2026-11-20T01:00:00Z';
 const rank=new OfficialRankSource(new EventEmitter() as unknown as Page),selected:string[]=[];
 try{
  const checkpoint=await categoryCheckpoint(output,'SG',source,board,categories,true);
  rank.category=async id=>{if(id)selected.push(id);};
  let calls=0;
  rank.collect=async()=>{if(calls++)throw new Error('验证拦截');return {products:[{key:'one'} as RankedProduct],expectedCount:1,complete:true};};
  await assert.rejects(rank.classify(board,categories,checkpoint.matches,checkpoint),/验证拦截/);
  assert.deepEqual(board.products.map(p=>p.category),[null,null]);
  const resumed=await categoryCheckpoint(output,'SG',source,board,categories,true);
  assert.deepEqual([...resumed.completed],['a']);selected.length=0;
  rank.collect=async()=>({products:[{key:'two'} as RankedProduct],expectedCount:1,complete:true});
  await rank.classify(board,categories,resumed.matches,resumed);
  assert.deepEqual(selected,['b']);assert.deepEqual(board.products.map(p=>p.category),['类目甲','类目乙']);
  for(const [market,version,current,groups] of [
   ['MY',source,board,categories],['SG','2026-11-20T02:00:00Z',board,categories],
   ['SG',source,{...board,end_date:'2026-11-19'},categories],
   ['SG',source,{...board,products:[{key:'different'}]},categories],
   ['SG',source,board,[{id:'a',name:'更名类目'}]],
  ] as const){assert.equal((await categoryCheckpoint(output,market,version,current as OfficialBoard,[...groups],true)).completed.size,0);}
 }finally{await rm(directory,{recursive:true,force:true});}
});
