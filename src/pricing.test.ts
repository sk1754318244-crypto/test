import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { calculatePricing as computePricing, migratePricingDiscount } from "./pricing-model.ts";
import type { PricingInput } from "./pricing-model.ts";
import { quoteFreight } from "./freight-model.ts";
import type { FreightCard } from "./freight-model.ts";
import { parseChinaMoneyFx, refreshPricingReference } from "./pricing-reference.ts";
import { officialUrl, parseSearchResults, freightResearch } from "./freight-research.ts";

const zeroCard:FreightCard={version:"fixture",source_url:"",source_file:"",sheet_effective_date:"",currency:"SGD",route:"fixture",service:"Standard",first_weight_g:40,first_price:0,step_g:10,step_price:0,max_weight_g:30000,checked_at:"",note:""};
const calculatePricing=(value:PricingInput,card:FreightCard|null=zeroCard)=>computePricing(value,card);
const input=(extra:Partial<PricingInput>={}):PricingInput=>({purchase:60,purchaseCurrency:"SGD",exchangeRate:.2,lastLegShipping:0,lastLegCurrency:"CNY",otherCost:0,weight:100,profitMode:"margin",target:40,discount:100,commissionRate:0,transactionRate:0,withdrawalRate:0,affiliateRate:0,campaignRate:0,...extra});
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);

test("定价：售价利润率与成本加价率用各自分母，不再额外加税",()=>{
  const a=calculatePricing(input()),b=calculatePricing(input({profitMode:"markup",target:50}));assert.ok(a.ok&&b.ok);
  close(a.salePrice,100);close(a.profit,40);close(b.salePrice,90);close(b.markup,50);
});
test("定价：头程和尾程分别按币种换算，折后费用、利润可对账",()=>{
  const r=calculatePricing(input({purchase:300,purchaseCurrency:"CNY",lastLegShipping:1,lastLegCurrency:"SGD",otherCost:5,commissionRate:8,transactionRate:2,discount:80}),{...zeroCard,first_price:2});assert.ok(r.ok);
  close(r.cost,64);close(r.firstLegShipping,2);close(r.lastLegShipping,1);
  close(r.salePrice,Math.round(r.listPrice*.8*100)/100);close(r.feeTotal,r.salePrice*.1);
  close(r.salePrice,r.cost+r.feeTotal+r.profit);assert.ok(r.margin>=40-1e-9);
});
test("定价：小金额折扣取分仍满足目标，固定成本包含价卡计算的头程",()=>{
  for(const discount of [13,80,99,100]){const r=calculatePricing(input({purchase:.013,target:37,discount}));assert.ok(r.ok);assert.ok(r.margin>=37-1e-9);}
  const a=calculatePricing(input({weight:10})),b=calculatePricing(input({weight:1000}));assert.ok(a.ok&&b.ok);close(a.listPrice,b.listPrice);
});
test("定价：空白重量或尾程、非有限值及无解目标均阻止报价",()=>{
  for(const extra of [{exchangeRate:""},{exchangeRate:0},{purchase:-1},{discount:0},{discount:101},{target:100},{commissionRate:NaN},{commissionRate:Infinity},{commissionRate:101},{commissionRate:60},{weight:""},{lastLegShipping:""},{otherCost:""},{weight:-1},{purchase:0}] as Partial<PricingInput>[])assert.equal(calculatePricing(input(extra)).ok,false,JSON.stringify(extra));
});
test("百分比折扣：80%按标价八折成交；旧模板仅迁移一次，新版8%保持8%",()=>{
  const r=calculatePricing(input({discount:80}));assert.ok(r.ok);close(r.listPrice,125);close(r.salePrice,100);
  assert.deepEqual(migratePricingDiscount({discount:"8",weight:"100"},2),{discount:"80",weight:"100"});
  assert.equal(migratePricingDiscount({discount:10},1).discount,"100");
  assert.equal(migratePricingDiscount({discount:""},2).discount,"");
  assert.equal(migratePricingDiscount(migratePricingDiscount({discount:"8"},2),3).discount,"80");
  assert.equal(migratePricingDiscount({discount:"8"},3).discount,"8");
});
test("定价：成本加价率和五项费率共同作用仍达标",()=>{
  const r=calculatePricing(input({profitMode:"markup",target:60,commissionRate:5,transactionRate:2,withdrawalRate:1,affiliateRate:10,campaignRate:2}));assert.ok(r.ok);
  assert.ok(r.markup>=60-1e-9);close(r.feeTotal,r.salePrice*.2);close(r.breakEvenPrice*.8,r.cost);
});
test("汇率：只接受 SGD/CNY 并取倒数，拒绝缺失、重复、过期或未来日期",()=>{
  const raw={data:{lastDate:"2026-11-02 9:15"},records:[{vrtEName:"SGD/CNY",price:"5.2"}]},now=new Date("2026-11-02T03:00:00Z");
  const r=parseChinaMoneyFx(raw,now);close(r.rate,1/5.2);close(r.inverse,5.2);assert.equal(r.rate_date,"2026-11-02");
  for(const value of [{...raw,records:[]},{...raw,records:[...raw.records,...raw.records]},{...raw,records:[{vrtEName:"CNY/SGD",price:".19"}]},{...raw,data:{lastDate:"2026-11-03"}},{...raw,data:{lastDate:"2025-01-01"}}])assert.throws(()=>parseChinaMoneyFx(value,now));
});
test("汇率刷新：失败保留有效旧值，同时记录失败，不能冒充新汇率",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"sg-fx-")),output=pathToFileURL(dir+"/");
  try{
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const good=await refreshPricingReference(output,async()=>Response.json({data:{lastDate:today},records:[{vrtEName:"SGD/CNY",price:"5.2"}]}));
    const failed=await refreshPricingReference(output,async()=>new Response("failed",{status:503}));
    assert.deepEqual(failed.fx,good.fx);assert.match(failed.fx_error!,/503/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("官方运费：实重按10g进位，不引用买家免运费来推断商家尾程费",async()=>{
  const card=JSON.parse(await readFile(new URL("../data/sg-freight-rate.json",import.meta.url),"utf8")) as FreightCard;
  close(quoteFreight(card,40)!.amount,.98);close(quoteFreight(card,41)!.amount,1.13);close(quoteFreight(card,100)!.amount,1.88);
  assert.equal(quoteFreight(card,0),null);assert.equal(quoteFreight(card,30001),null);assert.equal(quoteFreight(card,NaN),null);
});
test("官方头程：计算层忽略旧模板金额和币种，变重后重算，缺价卡或超重不报价",async()=>{
  const card=JSON.parse(await readFile(new URL("../data/sg-freight-rate.json",import.meta.url),"utf8")) as FreightCard;
  for(const firstLegShipping of [0,999,"",NaN]) {
    const forged={...input(),firstLegShipping,firstLegCurrency:"CNY"};
    const r=calculatePricing(forged,card);assert.ok(r.ok);close(r.firstLegShipping,1.88);assert.equal(r.input.firstLegCurrency,"SGD");close(r.input.firstLegShipping,1.88);
  }
  const heavier=calculatePricing(input({weight:200}),card);assert.ok(heavier.ok);close(heavier.firstLegShipping,3.38);
  assert.equal(calculatePricing(input(),null).ok,false);assert.equal(calculatePricing(input({weight:30001}),card).ok,false);assert.equal(calculatePricing(input({weight:0}),card).ok,false);
});
const sample='<a class="result__a" href="//duckduckgo.com/l/?uddg='+encodeURIComponent('https://seller.tiktokglobalshop.com/university/essay?knowledge_id=123')+'">官方物流</a><a class="result__snippet">中国大陆至新加坡跨境价卡，需核对适用范围。</a>';
test("联网搜索：仅保留官方大学链接，拒绝外站、凭证地址及验证页",()=>{
  const sources=parseSearchResults(sample);assert.equal(sources.length,1);assert.match(sources[0]!.excerpt,/新加坡/);
  for(const u of ['https://seller.tiktokglobalshop.com.evil.test/university/','http://seller.tiktokglobalshop.com/university/','https://u:p@seller.tiktokglobalshop.com/university/','https://127.0.0.1/university/'])assert.equal(officialUrl(u),null);
  assert.throws(()=>parseSearchResults('<form id="challenge-form">'));
});
test("联网解读：检索后只调用本机模型，模型金额不能充当官方运价",async()=>{
  const requests:string[]=[];
  const fetcher:typeof fetch=async(url,init)=>{
    requests.push(String(url));assert.equal(init?.redirect,"error");
    if(String(url).includes('duckduckgo'))return new Response(sample);
    const body=JSON.parse(String(init?.body));assert.ok(!body.model.includes(':cloud'));assert.ok(String(init?.body).includes('官方物流'));
    return Response.json({done:true,message:{content:JSON.stringify({summary:"请按官方原表核对跨境物流费用，商家尾程成本需要另行确认。",notes:["价卡版本与实际订单结算可能存在差异。"]})}});
  };
  const r=await freightResearch("头程运费",{fetcher,env:{}});assert.equal(r.model,"deepseek-r1:8b");assert.match(requests[1]!,/^http:\/\/127.0.0.1/);
  await assert.rejects(freightResearch("头程运费",{env:{},fetcher:async(url)=>String(url).includes('duckduckgo')?new Response(sample):Response.json({done:true,message:{content:'{"summary":"运费100元","notes":[]}'}})}),/事实校验/);
});
