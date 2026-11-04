import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script,createContext } from 'node:vm';
import { safeImageUrl,safeImageData,titleKey,mergeProductDetails,translateBatch } from './product-details.ts';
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
