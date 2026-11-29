import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Page,BrowserContext} from 'playwright';
import {OfficialRankSource, inspectSharedRankTabs, isTransientCategoryError} from './ranking-source.ts';
import type {OfficialBoard,RankedProduct} from './ranking-model.ts';
import {marketSource} from './markets.ts';

test('筛选动作等待新的榜单响应与响应体完成，不能立即读取旧结果',async()=>{
 const events=new EventEmitter(),calls:string[]=[];let resolveResponse!:(v:unknown)=>void;
 const page=Object.assign(events,{waitForResponse:()=>{calls.push('listen');return new Promise(r=>{resolveResponse=r;});}}) as unknown as Page;
 const source=new OfficialRankSource(page);source.ready=async()=>{calls.push('ready');return [];};
 const run=source.tableAction(async()=>{calls.push('click');});
 await new Promise(r=>setImmediate(r));assert.deepEqual(calls,['listen','click']);
 resolveResponse({ok:()=>true,finished:async()=>{calls.push('body');}});
 await run;assert.deepEqual(calls,['listen','click','body','ready']);
});

test('源站榜单请求失败时禁止把旧表格继续归入新类目',async()=>{
 const events=new EventEmitter();let ready=false;
 const page=Object.assign(events,{waitForResponse:async()=>({ok:()=>false})}) as unknown as Page;
 const source=new OfficialRankSource(page);source.ready=async()=>{ready=true;return [];};
 await assert.rejects(source.tableAction(async()=>{}),/筛选请求失败/);assert.equal(ready,false);
});

test('连续类目切换先清空并等候总榜，再读取新类目',async()=>{
 const events=new EventEmitter(),calls:string[]=[];
 const input={};const column={locator:(selector:string)=>selector==='input:checked'?{evaluateAll:async()=>['new']}:input};
 const page=Object.assign(events,{locator:()=>({locator:()=>({first:()=>column})})}) as unknown as Page;
 const source=new OfficialRankSource(page);source.categoryId='old';
 source.clearCategorySelection=async()=>{calls.push('clear and await total');source.categoryId=null;};
 source.openCategoryMenu=async()=>{calls.push('open');};source.closeCategoryMenu=async()=>{calls.push('close');};
 source.setCategoryChecked=async(_,checked)=>{assert.equal(checked,true);calls.push('select');};
 source.tableAction=async action=>{await action();calls.push('await filtered rows');};
 await source.category('new');
 assert.deepEqual(calls,['clear and await total','open','select','close','await filtered rows','open','close']);assert.equal(source.categoryId,'new');
});

test('榜单请求仍在途时，即使旧 DOM 行稳定也不能返回',async()=>{
 const events=new EventEmitter(),row=Array(8).fill('old');
 const page=Object.assign(events,{locator:(selector:string)=>selector==='body'?{innerText:async()=>''}:{evaluateAll:async()=>[row]}}) as unknown as Page;
 const source=new OfficialRankSource(page);source.delayMs=0;
 const request={url:()=> 'https://seller.tiktokshopglobalselling.com/api/v1/pop/product_growth/top_selling/product/overall'};
 events.emit('request',request);let done=false;
 const run=source.ready().then(rows=>{done=true;return rows;});
 await new Promise(r=>setTimeout(r,1150));assert.equal(done,false);
 events.emit('requestfinished',request);assert.deepEqual(await run,[row]);
});

test('五国标签的类目偏好独立保存，登录存储保持原键且重复安装不叠加',async()=>{
 const {runInNewContext}=await import('node:vm');
 const {isolateRankCategoryStorage}=await import('./ranking-source.ts');
 const shared=new Map<string,string>([['pop_product_rank_cascader_value_undefined','old-shared'],['login-key','unchanged']]);
 function tab(market:string){
  class LocalStorage{getItem(key:string){return shared.get(key)??null;}setItem(key:string,value:string){shared.set(key,value);}removeItem(key:string){shared.delete(key);}}
  const localStorage=new LocalStorage(),window={localStorage};
  const context={Storage:LocalStorage,window,location:{href:'https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region='+market},URL,Reflect,Object};
  const install=()=>runInNewContext('('+isolateRankCategoryStorage.toString()+')('+JSON.stringify(market)+')',context);
  install();const first=LocalStorage.prototype.getItem;install();assert.equal(first,LocalStorage.prototype.getItem);
  return localStorage;
 }
 const sg=tab('SG'),th=tab('TH'),key='pop_product_rank_cascader_value_undefined';
 assert.equal(sg.getItem(key),null);assert.equal(th.getItem(key),null);
 sg.setItem(key,'jewelry');th.setItem(key,'food');
 assert.equal(sg.getItem(key),'jewelry');assert.equal(th.getItem(key),'food');assert.equal(shared.get(key),'old-shared');
 assert.equal(sg.getItem('login-key'),'unchanged');th.setItem('login-key','still-shared');assert.equal(sg.getItem('login-key'),'still-shared');
 sg.removeItem(key);assert.equal(sg.getItem(key),null);assert.equal(th.getItem(key),'food');
});

test('清空后后台标签文字滞留时，使用实际筛选值与复选状态校验总榜',async()=>{
 const events=new EventEmitter();let clicks=0;
 const page=Object.assign(events,{evaluate:async()=>0,locator:(selector:string)=>({locator:(child:string)=>{assert.ok(!child.includes('rank-arco-tag'),'不把滞留的标签当成已选类目');return {evaluate:async()=>{clicks++;},evaluateAll:async()=>false};}})}) as unknown as Page;
 const source=new OfficialRankSource(page);source.categoryId='old';source.openCategoryMenu=async()=>{};source.closeCategoryMenu=async()=>{};
 await source.clearCategorySelection();assert.equal(source.categoryId,null);assert.equal(clicks,0);
});

test('即使复选框已清空，持久化筛选值仍非空时也拒绝读取总榜',async()=>{
 const events=new EventEmitter();
 const page=Object.assign(events,{evaluate:async()=>1,locator:()=>({locator:()=>({waitFor:async()=>{},evaluate:async()=>{},evaluateAll:async()=>false})})}) as unknown as Page;
 const source=new OfficialRankSource(page);source.openCategoryMenu=async()=>{};source.closeCategoryMenu=async()=>{};source.tableAction=async action=>{await action();};
 await assert.rejects(source.clearCategorySelection(),/仍有类目筛选/);
});

test('恢复保存的类目时，等待延迟出现的清空按钮后才点击',async()=>{
 const events=new EventEmitter(),calls:string[]=[];let reads=0;
 const clear={waitFor:async()=>{await new Promise(r=>setImmediate(r));calls.push('clear ready');}};
 const page=Object.assign(events,{evaluate:async()=>reads++===0?1:0,locator:(selector:string)=>({locator:()=>selector.includes('data-tid')?clear:{evaluateAll:async()=>false}})}) as unknown as Page;
 const source=new OfficialRankSource(page);source.openCategoryMenu=async()=>{};source.closeCategoryMenu=async()=>{};
 source.tableAction=async()=>{assert.deepEqual(calls,['clear ready']);calls.push('clear selection');};
 await source.clearCategorySelection();assert.deepEqual(calls,['clear ready','clear selection']);
});

test('类目瞬时超时会重试并恢复，登录验证与页面关闭不重试',async()=>{
 assert.equal(isTransientCategoryError('page.waitForResponse: Timeout 35000ms exceeded'),true);
 assert.equal(isTransientCategoryError('热卖榜没有在 30 秒内稳定加载，停止本次刷新。'),true);
 for(const msg of ['Target page, context or browser has been closed','检测到验证或访问限制','请登录后重试','HTTP 429','页面国家发生变化'])
  assert.equal(isTransientCategoryError(msg),false);

 const events=new EventEmitter();
 const page=Object.assign(events,{
  url:()=>'https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region=SG',
  getByText:()=>({filter:()=>({first:()=>({isVisible:async()=>true})})}),
  locator:(selector:string)=>selector==='body'?{innerText:async()=>''}:{},
 }) as unknown as Page;
 const source=new OfficialRankSource(page,3000,'SG');
 source.categoryRetryDelayMs=0;
 let attempts=0,delayInClassify=-1;
 source.category=async id=>{if(id&&attempts++===0)throw new Error('page.waitForResponse: Timeout 35000ms exceeded');source.categoryId=id;};
 source.collect=async()=>{delayInClassify=source.delayMs;return {products:[{key:'p1',rank:1,name:'Toy',shop:'Shop',price_range:'S$5',rating:'5',gmv_text:'$100',gmv_low:100,gmv_high:100,clicks_text:'10',ctr_text:'1%',source_rank_text:'1',product_id:null,product_url:null,category:null,image_url:null}],expectedCount:1,complete:true};};
 const board={period_days:7,start_date:'2026-11-01',end_date:'2026-11-07',source_timezone:'UTC' as const,metric:'official_hot_products_order_with_gmv_ranges' as const,products:[{key:'p1',rank:1,name:'Toy',shop:'Shop',price_range:'S$5',rating:'5',gmv_text:'$100',gmv_low:100,gmv_high:100,clicks_text:'10',ctr_text:'1%',source_rank_text:'1',product_id:null,product_url:null,category:null,image_url:null}],expected_count:1,complete:true,qr_binding_version:2 as const};
 const matches=await source.classify(board,[{id:'c1',name:'宠物用品'}]);
 assert.equal(attempts,2);
 assert.equal(delayInClassify,1500);
 assert.equal(board.products[0]!.category,'宠物用品');
 assert.deepEqual([...matches.get('p1')!],['宠物用品']);
 assert.equal(source.delayMs,3000);
});

test('切换统计周期、每页条数及总榜页签经过 tableAction 响应门控，skipImages 跳过缩略图读取',async()=>{
 const events=new EventEmitter(),actions:string[]=[];
 const page=Object.assign(events,{
  waitForResponse:async()=>({ok:()=>true,finished:async()=>{}}),
  getByPlaceholder:()=>({evaluate:async()=>{},inputValue:async()=>'2026-11-01'}),
  getByRole:(role:string)=>role==='combobox'?{filter:()=>({innerText:async()=>actions.length>=2?'50/页':'10/页',evaluate:async()=>{}})}:role==='option'?{waitFor:async()=>{},evaluate:async()=>{}}:{evaluate:async()=>{}},
  waitForFunction:async()=>{},
  locator:(sel:string)=>sel==='.rank-arco-pagination-total-text'?{innerText:async()=>'1 - 1 / 1'}:{count:async()=>0,getAttribute:async()=>''},
 }) as unknown as Page;
 const source=new OfficialRankSource(page);
 source.dates=async()=>actions.length>=1?{start:'2026-10-02',end:'2026-10-31'}:{start:'2026-10-25',end:'2026-10-31'};
 source.tableAction=async fn=>{actions.push(fn.name||'action');await fn();};
 source.ready=async()=>[['1','Item\n价格范围: S$5','$100','10','2%','Shop','0','']];
 source.rowImages=async()=>{throw new Error('skipImages 模式不应抓取行图片');};
 await source.range(30);
 await source.pageSize();
 assert.equal(actions.length,2);
 const res=await source.collect(1,false,undefined,undefined,{skipImages:true});
 assert.equal(res.products.length,1);assert.equal(res.products[0]!.image_url,null);
});

test('多类目命中按首个官方类目归入，且全部上榜商品归类后提前停止余下筛选',async()=>{
 const page=Object.assign(new EventEmitter(),{
  url:()=>marketSource('SG'),
  getByText:()=>({filter:()=>({first:()=>({isVisible:async()=>true})})}),
  locator:()=>({innerText:async()=>''}),
 }) as unknown as Page;
 const source=new OfficialRankSource(page,3000,'SG');
 const selected:string[]=[];
 const makeProduct=(key:string,rank:number):RankedProduct=>({key,rank,name:key,shop:'Shop',price_range:'S$5',rating:'5',gmv_text:'$100',gmv_low:100,gmv_high:100,clicks_text:'10',ctr_text:'1%',source_rank_text:String(rank),product_id:null,product_url:null,category:null,image_url:null});
 source.category=async id=>{if(id)selected.push(id);source.categoryId=id;};
 source.collect=async()=>({products:source.categoryId==='c1'?[makeProduct('p1',1)]:[makeProduct('p1',1),makeProduct('p2',2)],expectedCount:2,complete:true});
 const board:OfficialBoard={period_days:7,start_date:'2026-11-01',end_date:'2026-11-07',source_timezone:'UTC',metric:'official_hot_products_order_with_gmv_ranges',products:[makeProduct('p1',1),makeProduct('p2',2)],expected_count:2,complete:true,qr_binding_version:2};
 await source.classify(board,[{id:'c1',name:'类目甲'},{id:'c2',name:'类目乙'},{id:'c3',name:'类目丙'}]);
 assert.deepEqual(selected,['c1','c2']);
 assert.equal(board.products[0]!.category,'类目甲');
 assert.equal(board.products[1]!.category,'类目乙');
});

test('inspectSharedRankTabs 刷新标签页遵守并发限制且不并发抢占',async()=>{
 let activeReloads=0,maxReloads=0;
 const row=Array(8).fill('item');
 const makeTab=(code:string)=>Object.assign(new EventEmitter(),{
  url:()=>marketSource(code),
  addInitScript:async()=>{},
  reload:async()=>{activeReloads++;maxReloads=Math.max(maxReloads,activeReloads);await new Promise(r=>setTimeout(r,20));activeReloads--;},
  getByRole:()=>({waitFor:async()=>{}}),
  getByText:()=>({filter:()=>({first:()=>({waitFor:async()=>{},isVisible:async()=>true})})}),
  locator:(sel:string)=>sel==='body'?{innerText:async()=>''}:{evaluateAll:async()=>[row]},
 }) as unknown as Page;
 const pages=[makeTab('SG'),makeTab('MY')];
 const context={pages:()=>pages,newPage:async()=>{throw new Error('unexpected newPage');}} as unknown as BrowserContext;
 const res=await inspectSharedRankTabs(['SG','MY'],{user_id:'p',ws:{puppeteer:'ws://127.0.0.1:9222'}},true,{concurrency:1,context,delayMs:0});
 assert.equal(maxReloads,1);
 assert.deepEqual(res.map(r=>[r.market,r.ready,r.refreshed]),[['SG',true,true],['MY',true,true]]);
});
