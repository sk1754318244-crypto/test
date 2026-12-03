import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script,createContext } from 'node:vm';
import { safeImageUrl,safeImageData,titleKey,mergeProductDetails,translateBatch,sameTitleNumbers,protectTitleSpecs,restoreTitleSpecs,usableTranslation,titleTranslationParts,assembleTranslatedParts,translateTitleParts } from './product-details.ts';
import type { RankingReport } from './dashboard-data.ts';

test('商品图片仅接受官方CDN或内嵌栅格图，不允许脚本、SVG、私网和伪造子域',()=>{
  assert.equal(safeImageUrl('https://p16-oec-sg.ibyteimg.com/a.jpg'),'https://p16-oec-sg.ibyteimg.com/a.jpg');
  for(const url of ['http://p16.ibyteimg.com/a','https://127.0.0.1/a','https://ibyteimg.com.evil.test/a','https://key@ibyteimg.com/a','javascript:alert(1)'])assert.equal(safeImageUrl(url),null);
  assert.equal(safeImageData('data:image/png;base64,YQ=='),'data:image/png;base64,YQ==');
  assert.equal(safeImageData('data:image/svg+xml;base64,YQ=='),null);
});
test('补充图片与译名不改变排名、数值、日期和AI绑定，不将另一商品的图片错配进来',()=>{
  const p={key:'abc',name:'Toy 2',shop:'Shop',price_range:'S$10',rank:3,gmv_text:'$100 ~ $200'};
  const r={report_date:'2026-11-03',generated_at:'old',daily_summary:{source_generated_at:'old'},boards:[{products:[p]}]} as unknown as RankingReport;
  const translations={version:1 as const,entries:{[titleKey(p.name)]:{name:p.name,zh:'玩具 2',model:'local',generated_at:'now'}}};
  const images={version:1 as const,entries:{abc:{...p,name:'Another toy',image_url:'https://p16.ibyteimg.com/a',image_data:'data:image/png;base64,YQ==',collected_at:'now'}}};
  const wrong=mergeProductDetails(r,translations,images);assert.equal(wrong.boards[0]!.products[0]!.image_data,null);
  images.entries.abc.name=p.name;const correct=mergeProductDetails(r,translations,images);
  assert.equal(correct.boards[0]!.products[0]!.name_zh,'玩具 2');assert.equal(correct.boards[0]!.products[0]!.image_data,'data:image/png;base64,YQ==');
  assert.equal(correct.generated_at,'old');assert.equal(correct.daily_summary?.source_generated_at,'old');assert.equal(correct.boards[0]!.products[0]!.rank,3);assert.equal(correct.boards[0]!.products[0]!.gmv_text,p.gmv_text);
  assert.equal((p as {name_zh?:string}).name_zh,undefined);
});
test('翻译按id对齐，数字缺失的结果不保存；云端模型不可用',async()=>{
  const fetcher:typeof fetch=async(_input,init)=>{assert.equal(init?.redirect,'error');return Response.json({done:true,message:{content:JSON.stringify({translations:[{id:'1',text:'玩具 5'},{id:'0',text:'猫玩具'}]})}});};
  const result=await translateBatch(['Cat 2','Toy 5'],{env:{},fetcher});
  assert.deepEqual(result.map(p=>[p.name,p.zh]),[['Toy 5','玩具 5']]);
  await assert.rejects(translateBatch(['Toy'],{env:{OLLAMA_MODEL:'model:cloud'},fetcher}),/仅使用本机/);
  await assert.rejects(translateBatch(['Cat','Dog'],{env:{},fetcher:async()=>Response.json({done:true,message:{content:JSON.stringify({translations:[{id:'0',text:'猫'},{id:'0',text:'狗'}]})}})}),/未一一对应/);
});
test('规格校验核对每个数字的次数，不能因其他地方有同一数字就放行改写的型号',()=>{
 const name='NB70+4/S54+4/S80+2/M76+3 3 packs';
 assert.equal(sameTitleNumbers(name,'3包 NB70+4/S54+4/S80+2/M76+3'),true);
 assert.equal(sameTitleNumbers(name,'3包 NB70+4/S54+7/S80+2/M76+3'),false);
 assert.equal(sameTitleNumbers('2 x 2','玩具 2'),false);
 const p=protectTitleSpecs(name);assert.ok(!p.title.includes('NB70'));assert.equal(restoreTitleSpecs(p.title,p),name);
 assert.equal(restoreTitleSpecs(p.title.replace(p.specs[0]!.token,''),p),null);
 assert.equal(restoreTitleSpecs(p.title+p.specs[0]!.token,p),null);
 assert.equal(usableTranslation('3 gói tã Huggies',{name:'3 gói tã Huggies',zh:'Huggies纸尿裤3片'}),false);
 assert.equal(usableTranslation('3 gói tã Huggies',{name:'3 gói tã Huggies',zh:'Huggies纸尿裤3包，赠湿巾'}),false);
 assert.equal(usableTranslation('3 gói tã Huggies',{name:'3 gói tã Huggies',zh:'Huggies纸尿裤3包'}),true);
 assert.equal(usableTranslation('Toy',{name:'Toy',zh:'玩具 __YQ_SPEC_Z__'}),false);
});
test('无效的旧缓存与内嵌译名不能继续冒充可用翻译，规格完整的结果才显示',()=>{
 const r={boards:[{products:[{key:'a',name:'Toy 2',name_zh:'旧玩具3'}]}]} as unknown as RankingReport;
 const wrong={version:1 as const,entries:{[titleKey('Toy 2')]:{name:'Toy 2',zh:'玩具3',model:'local',generated_at:'now'}}};
 const result=mergeProductDetails(r,wrong,{version:1,entries:{}});assert.equal(result.boards[0]!.products[0]!.name_zh,null);
 wrong.entries[titleKey('Toy 2')]!.zh='玩具2';assert.equal(mergeProductDetails(r,wrong,{version:1,entries:{}}).boards[0]!.products[0]!.name_zh,'玩具2');
});
test('本机模型返回代码块或规格占位符时能恢复原始规格，重复数字不得改写',async()=>{
 const name='2.5g Gold 999.9',p=protectTitleSpecs(name);
 const result=await translateBatch([name],{env:{},fetcher:async()=>Response.json({done:true,message:{content:'```json\n'+JSON.stringify({translations:[{id:'0',text:p.specs[0]!.token+' 金条 '+p.specs[1]!.token}]})+'\n```'}})});
 assert.equal(result[0]!.zh,'2.5g 金条 999.9');
});
test('困难标题按片段翻译，品牌、型号、数字和包装数由程序拼接，不允许模型新增数字',()=>{
 const name='Combo 4 Lon Hipp Organic 800g',parts=titleTranslationParts(name),needed=parts.filter(p=>!p.literal);
 assert.equal(needed.length,1);assert.equal(assembleTranslatedParts(name,parts,{[needed[0]!.id]:'组合装'}),'组合装4罐 Hipp Organic 800g');
 assert.equal(assembleTranslatedParts(name,parts,{[needed[0]!.id]:'组合装2'}),null);
 let rejectReason='';
 assert.equal(assembleTranslatedParts(name,parts,{[needed[0]!.id]:'组合装2'},reason=>{rejectReason=reason;}),null);
 assert.match(rejectReason,/数字/);
 assert.equal(assembleTranslatedParts(name,parts,{}),null);
 const thai='แหวน 1 สลึง ทองคำแท้ 96.5% ห้างทองนพเก้าเพชรบุรี',plan=titleTranslationParts(thai),words=Object.fromEntries(plan.filter(p=>!p.literal).map(p=>[p.id,'黄金戒指']));
 assert.ok(assembleTranslatedParts(thai,plan,words)?.includes('ห้างทองนพเก้าเพชรบุรี'));
 words[plan.find(p=>!p.literal)!.id]='แหวน黄金';assert.equal(assembleTranslatedParts(thai,plan,words),null);
});
test('相同标题仅规格不同可复用已校验的片段，不重复推理且不串用原始数字',async()=>{
 let calls=0;const first='50g Gold Bar 999.9 Fine Gold | PAMP Suisse | Swiss Made';
 const fetcher:typeof fetch=async()=>{calls++;return Response.json({done:true,message:{content:JSON.stringify(Object.fromEntries(titleTranslationParts(first).filter(p=>!p.literal).map(p=>[p.id,p.text.includes('Swiss')?'瑞士制造':p.text.includes('Fine')?'足金':'金条'])))}});};
 const a=await translateTitleParts(first,{env:{OLLAMA_MODEL:'fragment-cache-fixture'},fetcher}),b=await translateTitleParts(first.replace('50g','100g'),{env:{OLLAMA_MODEL:'fragment-cache-fixture'},fetcher});
 assert.ok(a&&b);assert.equal(calls,1);assert.ok(a.zh.includes('50g'));assert.ok(b.zh.includes('100g'));assert.ok(!b.zh.includes('50g'));assert.ok(b.zh.includes('PAMP Suisse'));
});
test('中文浮窗等待1000ms，快速移开不显示，滚动后重新计时，Escape关闭',async()=>{
  let now=0,next=0;const timers=new Map<number,{at:number;fn:()=>void}>(),nodes=new Map<string,any>(),events=new Map<string,Function>(),docEvents=new Map<string,Function>();
  const makeElement=()=>{const classes=new Set<string>();return {id:'',className:'',textContent:'',dataset:{} as Record<string,string>,style:{},children:[] as any[],attrs:{} as Record<string,string>,isConnected:true,offsetWidth:300,offsetHeight:70,classList:{add:(c:string)=>classes.add(c),remove:(c:string)=>classes.delete(c),contains:(c:string)=>classes.has(c)},setAttribute(k:string,v:string){this.attrs[k]=v;},removeAttribute(k:string){delete this.attrs[k];},append(...children:any[]){this.children.push(...children);},getBoundingClientRect:()=>({left:100,right:350,top:400,bottom:430}),contains:()=>false,matches:()=>false,closest(){return this;}};};
  const table={addEventListener:(name:string,fn:Function)=>events.set(name,fn)};
  const document:any={activeElement:null,createElement:makeElement,body:{append:(node:any)=>nodes.set(node.id,node)},getElementById:()=>table,addEventListener:(name:string,fn:Function)=>docEvents.set(name,fn)};
  const context=createContext({document,window:{addEventListener:()=>{}},innerWidth:1000,innerHeight:800,setTimeout:(fn:()=>void,ms:number)=>{const id=++next;timers.set(id,{at:now+ms,fn});return id;},clearTimeout:(id:number)=>timers.delete(id)});
  new Script(await readFile(new URL('./product-tooltip.js',import.meta.url),'utf8')).runInContext(context);
  const tick=(ms:number)=>{now+=ms;for(const [id,timer] of timers)if(timer.at<=now){timers.delete(id);timer.fn();}};
  const target=makeElement();target.dataset.translation='中文玩具';const tip=nodes.get('product-name-translation');
  events.get('pointerover')!({target,relatedTarget:null});tick(999);assert.equal(tip.attrs['aria-hidden'],'true');tick(1);assert.equal(tip.attrs['aria-hidden'],'false');assert.equal(tip.children[1].textContent,'中文玩具');assert.ok(Number.parseFloat(tip.style.top)<400);
  events.get('pointerout')!({target,relatedTarget:null});assert.equal(tip.attrs['aria-hidden'],'true');
  events.get('pointerover')!({target,relatedTarget:null});tick(500);events.get('pointerout')!({target,relatedTarget:null});tick(1000);assert.equal(tip.attrs['aria-hidden'],'true');
  document.activeElement=target;events.get('focusin')!({target});tick(500);docEvents.get('scroll')!({});tick(999);assert.equal(tip.attrs['aria-hidden'],'true');tick(1);assert.equal(tip.attrs['aria-hidden'],'false');
  docEvents.get('keydown')!({key:'Escape'});assert.equal(tip.attrs['aria-hidden'],'true');assert.equal(target.attrs['aria-describedby'],undefined);
});

test('超 26 段标题使用安全编号且泰文/全英文未译片段会触发一次针对性重试',async()=>{
 const longSpecs=Array.from({length:28},(_,i)=>`Part${i + 1}x${i + 2} Pack`).join(' ');
 const longIds=titleTranslationParts(longSpecs).map(p=>p.id);
 assert.ok(longIds.length>26);
 assert.ok(longIds.every(id=>/^part_(?:[A-Z]|\d+)$/.test(id)));

 let calls=0;
 const sample='[พร้อมส่ง] Samsung Galaxy A07s 64GB Cotton Set';
 const parts=titleTranslationParts(sample).filter(p=>!p.literal);
 const fetcher:typeof fetch=async()=>{
  calls++;
  if(calls===1){
   return Response.json({done:true,message:{content:JSON.stringify(Object.fromEntries(parts.map(p=>[p.id,p.text.includes('พร้อมส่ง')?'พร้อมส่ง':p.text])))}});
  }
  return Response.json({done:true,message:{content:JSON.stringify(Object.fromEntries(parts.map(p=>[p.id,p.text.includes('พร้อมส่ง')?'[现货] ':'三星手机纯棉套装'])))}});
 };
 const translated=await translateTitleParts(sample,{env:{OLLAMA_MODEL:'retry-test-model'},fetcher});
 assert.equal(calls,2);
 assert.ok(translated&&translated.zh.includes('64GB')&&translated.zh.includes('[现货]')&&translated.zh.includes('三星手机纯棉套装'));
});
