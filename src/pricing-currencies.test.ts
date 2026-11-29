import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {calculatePricing,migratePricingTemplate,type PricingInput} from './pricing-model.ts';
import {type FreightCard,type ShopCurrency} from './freight-model.ts';
import {parseFrankfurterFx,refreshPricingReference} from './pricing-reference.ts';
import {freightResearch} from './freight-research.ts';
const base:PricingInput={market:'SG',purchase:100,purchaseCurrency:'CNY',exchangeRate:.2,lastLegShipping:5,lastLegCurrency:'CNY',otherCost:2,weight:100,profitMode:'margin',target:30,discount:80,commissionRate:5,transactionRate:2,withdrawalRate:1,affiliateRate:3,campaignRate:1};
const card:FreightCard={market:'SG',currency:'SGD',version:'fixture-only',route:'fixture',service:'fixture',source_url:'',source_file:'',sheet_effective_date:'',first_weight_g:100,first_price:2,step_g:10,step_price:1,max_weight_g:10000,checked_at:'',note:''};
test('五国按本国货币核算成本、折扣和费用，VND整数舍入仍满足目标利润',()=>{
 for(const [market,currency,rate] of [['SG','SGD',.2],['MY','MYR',.6],['VN','VND',3800],['TH','THB',5],['PH','PHP',8]] as const){
  const r=calculatePricing({...base,market,exchangeRate:rate},{...card,market,currency});assert.ok(r.ok);
  assert.equal(r.currency,currency);assert.ok(Math.abs(r.cost-(107*rate+2))<1e-7);assert.ok(r.margin>=30-1e-8);
  assert.ok(Math.abs(r.salePrice-r.cost-r.feeTotal-r.profit)<1e-6);
  if(currency==='VND'){assert.ok(Number.isInteger(r.listPrice));assert.ok(Number.isInteger(r.salePrice));assert.equal(r.digits,0);}else assert.equal(r.digits,2);
  const local=calculatePricing({...base,market,exchangeRate:rate,purchase:100*rate,purchaseCurrency:currency,lastLegShipping:5*rate,lastLegCurrency:currency},{...card,market,currency});
  assert.ok(local.ok);assert.ok(Math.abs(local.cost-r.cost)<1e-7);
 }
});
test('缺少本国价卡、跨国借用价卡或混入第三国币种时禁止报价，旧模板不能覆盖官方头程',()=>{
 const value={...base,market:'MY',exchangeRate:.6};
 for(const foreign of [null,card,{...card,currency:'MYR' as const},{...card,market:'MY'}])assert.equal(calculatePricing(value,foreign).ok,false);
 const valid={...card,market:'MY',currency:'MYR' as const};
 assert.equal(calculatePricing({...value,purchaseCurrency:'SGD'},valid).ok,false);
 const r=calculatePricing({...value,firstLegShipping:0} as PricingInput,valid);assert.ok(r.ok);assert.equal(r.firstLegShipping,2);
 for(const market of ['KH','__proto__','constructor'])assert.equal(calculatePricing({...base,market},card).ok,false);
});
test('旧定价模板始终归属新加坡，新版模板保留国家，百分比折扣不重复迁移',()=>{
 const old=migratePricingTemplate({market:'MY',purchaseCurrency:'SGD',discount:'8'},2);assert.equal(old.market,'SG');assert.equal(old.purchaseCurrency,'SGD');assert.equal(old.discount,'80');
 assert.equal(migratePricingTemplate({discount:'80'},4).discount,'80');
 assert.equal(migratePricingTemplate({market:'VN',discount:'80'},5).market,'VN');
});
test('多币种汇率只接受CNY到目标币种及真实有效日期，VND大于1不会被误判',()=>{
 const now=new Date('2026-11-04T03:00:00Z'),row={base:'CNY',quote:'VND',rate:3800,date:'2026-11-04'};
 const r=parseFrankfurterFx([row],'VND',now);assert.equal(r.rate,3800);assert.equal(r.inverse,1/3800);
 for(const rows of [[],[row,row],[{...row,base:'USD'}],[{...row,rate:'3800'}],[{...row,rate:0}],[{...row,rate:Infinity}],[{...row,date:'2026-02-30'}],[{...row,date:'2026-11-05'}],[{...row,date:'2026-10-01'}]])assert.throws(()=>parseFrankfurterFx(rows,'VND',now));
 assert.throws(()=>parseFrankfurterFx([row],'PHP',now));
});
test('汇率分币种独立更新；部分币种失败时保留原值与原获取时间，并记录对应错误',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'multi-fx-')),output=pathToFileURL(dir+'/');
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const rows=Object.entries({SGD:.2,MYR:.6,VND:3800,THB:5,PHP:8}).map(([quote,rate])=>({base:'CNY',quote,rate,date}));
 try{
  const good=await refreshPricingReference(output,async url=>String(url).includes('chinamoney')?Response.json({data:{lastDate:date},records:[{vrtEName:'SGD/CNY',price:'5'}]}):Response.json(rows));
  const bad=rows.filter(r=>r.quote==='MYR'||r.quote==='PHP').map(r=>({...r,rate:r.rate+1}));
  const partial=await refreshPricingReference(output,async url=>String(url).includes('chinamoney')?new Response('',{status:503}):Response.json([...bad,...rows.filter(r=>r.quote==='VND'),...rows.filter(r=>r.quote==='VND')]));
  assert.equal(partial.rates!.MYR!.rate,1.6);assert.equal(partial.rates!.PHP!.rate,9);
  for(const currency of ['SGD','VND','THB'] as ShopCurrency[]){assert.deepEqual(partial.rates![currency],good.rates![currency]);assert.ok(partial.fx_errors![currency]);}
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('非新加坡物流检索绑定所选国家，不把新加坡价卡发送给模型',async()=>{
 const html='<a class="result__a" href="https://seller.tiktokglobalshop.com/university/essay?knowledge_id=123">马来西亚物流</a><a class="result__snippet">请核对本国价卡。</a>';
 const result=await freightResearch('头程运费',{market:'MY',env:{},fetcher:async(url,options)=>{
  if(String(url).includes('duckduckgo')){const q=new URL(String(url)).searchParams.get('q')!;assert.ok(q.includes('马来西亚'));assert.ok(!q.includes('新加坡'));return new Response(html);}
  const body=JSON.parse(String(options?.body)),input=JSON.parse(body.messages[1].content);assert.equal(input.market,'MY');assert.equal(input.verified_card.market,'MY');assert.equal(input.verified_card.currency,'MYR');assert.ok(body.messages[0].content.includes('马来西亚'));
  return Response.json({done:true,message:{content:JSON.stringify({summary:'当前站点缺少已核验价卡，需要核对原始官方资料。',notes:['不能使用其他国家运费。']})}});
 }});assert.equal(result.market,'MY');
});
