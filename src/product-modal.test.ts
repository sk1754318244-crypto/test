import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, Script } from 'node:vm';

async function modalHarness(boards:any[]){
  const events=new Map<string,Function>(),content={innerHTML:''};
  let focused=0,hidden=0;
  const dialog={open:false,querySelector:()=>null,showModal(){this.open=true;},close(){this.open=false;events.get('close')?.();},addEventListener:(key:string,fn:Function)=>events.set(key,fn)};
  const close={addEventListener:()=>{},focus:()=>focused++};
  const classes=new Set();
  const context=createContext({currentMarket:{name:'新加坡'},report:{report_date:'2026-11-03',boards},document:{getElementById:(id:string)=>id==='product-detail'?dialog:id==='product-detail-close'?close:content,body:{classList:{add:(c:string)=>classes.add(c),remove:(c:string)=>classes.delete(c)}}},hideProductTooltip:()=>hidden++,productImageSource:()=>'',esc:(x:unknown)=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))});
  new Script(await readFile(new URL('./product-modal.js',import.meta.url),'utf8')).runInContext(context);
  return {context,content,dialog,classes,events,counts:()=>({focused,hidden})};
}

test('商品对照优先精确身份，仅允许两侧唯一名称店铺回退，不串同名多规格',async()=>{
  const {context}=await modalHarness([]);
  context.p={key:'current',name:'Toy',shop:'Shop'};
  context.current={products:[context.p]};
  context.other={products:[{key:'other',name:'Toy',shop:'Shop',rank:7}]};
  assert.equal(new Script('detailBoardProduct(p,other,current)?.rank').runInContext(context),7);
  context.current={products:[context.p,{key:'variant',name:'Toy',shop:'Shop'}]};
  assert.equal(new Script('detailBoardProduct(p,other,current)').runInContext(context),null);
  context.other={products:[{...context.p,rank:9},{key:'other',name:'Toy',shop:'Shop'}]};
  assert.equal(new Script('detailBoardProduct(p,other,current)?.rank').runInContext(context),9);
  context.other={products:[{key:'other',name:'Toy',shop:'Different shop'}]};
  assert.equal(new Script('detailBoardProduct(p,other,current)').runInContext(context),null);
});

test('详情弹窗转义源站文本，原样保留区间和未知值，关闭恢复焦点且隐藏译名',async()=>{
  const product={key:'p',name:'<img src=x onerror=alert(1)>',name_zh:'<script>恶意文本</script>',shop:'A & B',rank:2,gmv_text:'$10万 ~ $18万',clicks_text:'',ctr_text:'3% ~ 6%',price_range:'S$20 ~ S$30'};
  const board={period_days:7,start_date:'2026-10-26',end_date:'2026-11-01',products:[product]};
  const other={period_days:30,start_date:'2026-10-03',end_date:'2026-11-01',products:[]};
  const h=await modalHarness([board,other]);
  let restored=0;h.context.p=product;h.context.b=board;h.context.trigger={isConnected:true,focus:()=>restored++};
  new Script('openProductDetail(p,b,trigger)').runInContext(h.context);
  assert.equal(h.dialog.open,true);assert.equal(h.classes.has('product-detail-open'),true);
  assert.ok(h.content.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!h.content.innerHTML.includes('<script>'));assert.ok(h.content.innerHTML.includes('$10万 ~ $18万'));
  assert.ok(h.content.innerHTML.includes('未上榜或未匹配'));assert.ok(h.content.innerHTML.includes('未提供'));
  h.dialog.close();assert.equal(restored,1);assert.equal(h.classes.has('product-detail-open'),false);
  assert.deepEqual(h.counts(),{focused:1,hidden:2});
});

test('详情弹窗包含按当前站点跳转定价试算按钮，点击后触发试算跳转并抑制列表回焦',async()=>{
  const product={key:'p',name:'Toy',name_zh:'玩具',shop:'Shop',rank:1,gmv_text:'$5万 ~ $8万',clicks_text:'100 ~ 200',ctr_text:'4% ~ 6%',price_range:'S$15.00'};
  const board={period_days:7,start_date:'2026-11-01',end_date:'2026-11-07',products:[product]};
  const h=await modalHarness([board]);
  let restored=0,jumped:unknown=null;
  h.context.p=product;h.context.b=board;h.context.trigger={isConnected:true,focus:()=>restored++};
  h.context.jumpToPricingForProduct=(item:unknown)=>{jumped=item;h.dialog.close();};
  new Script('openProductDetail(p,b,trigger)').runInContext(h.context);
  assert.ok(h.content.innerHTML.includes('data-jump-pricing'));
  assert.ok(h.content.innerHTML.includes('去定价计算器按新加坡站试算'));
  h.events.get('click')?.({target:{closest:(selector:string)=>selector==='[data-jump-pricing]'?{}:null}});
  assert.equal(jumped,product);
  assert.equal(h.dialog.open,false);
  assert.equal(restored,0);
});
