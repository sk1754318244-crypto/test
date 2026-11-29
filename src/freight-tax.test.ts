import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {calculatePricing,migratePricingTemplate,type PricingInput} from './pricing-model.ts';
import {pricingPanel} from './pricing-panel.ts';
import {quoteFreight,type FreightCard} from './freight-model.ts';
import type {TaxPolicy} from './tax-policy.ts';
const policies=JSON.parse(readFileSync(new URL('../data/tax-policies.json',import.meta.url),'utf8')) as Record<string,TaxPolicy>;
const card=(market:string)=>JSON.parse(readFileSync(new URL(`../data/${market.toLowerCase()}-freight-rate.json`,import.meta.url),'utf8')) as FreightCard;
const base:PricingInput={market:'SG',purchase:100,purchaseCurrency:'CNY',exchangeRate:.2,lastLegShipping:0,lastLegCurrency:'CNY',otherCost:0,weight:100,profitMode:'margin',target:20,discount:100,commissionRate:10,transactionRate:2,withdrawalRate:1,affiliateRate:5,campaignRate:3,taxGoodsRule:'sg-lvg',taxGoodsMode:'included',taxServiceMode:'included',taxConfirmed:'confirmed'};
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
test('官方新附件五国逐重核验通过，马来西亚恢复报价，冲突价卡仍不报价',()=>{
 for(const [market,amount] of [['SG',1.88],['TH',4],['VN',5000],['PH',45.5],['MY',.62]] as const){const c=card(market);assert.equal(c.verification_status,'verified');assert.equal(c.market,market);near(quoteFreight(c,100)!.amount,amount);assert.match(c.source_file,/tiktok-sea-20261030-[a-f0-9]{12}\.xlsx$/);}
 const th=card('TH');assert.equal(th.max_weight_g,20000);assert.ok(quoteFreight(th,20000));assert.equal(quoteFreight(th,20000.1),null);
 const my={...card('MY'),verification_status:'conflict' as const,conflict:'测试冲突'};assert.equal(quoteFreight(my,100),null);
 const result=calculatePricing({...base,market:'MY',exchangeRate:.6,taxGoodsRule:'my-lvg'},my,policies.MY);assert.equal(result.ok,false);if(!result.ok)assert.ok(result.errors.some(e=>e.message.includes('冲突')));
});
test('新界面必须确认适用规则、税种与含税口径，不能通过空白值或他国政策静默免税',()=>{
 for(const input of [{...base,taxConfirmed:''},{...base,taxGoodsRule:'unknown'},{...base,taxGoodsMode:''},{...base,taxServiceMode:''}])assert.equal(calculatePricing(input,card('SG'),policies.SG).ok,false);
 assert.equal(calculatePricing(base,card('SG'),policies.TH).ok,false);
 assert.equal(calculatePricing({...base,taxGoodsRule:'',taxGoodsMode:'',taxServiceMode:''},card('SG'),null).ok,false);
});
test('价内商品GST按9/109分离，含税平台费不再补税，实际利润满足目标',()=>{
 const r=calculatePricing(base,card('SG'),policies.SG);assert.ok(r.ok);near(r.goodsTax,r.salePrice*9/109);assert.equal(r.serviceTaxExtra,0);near(r.buyerTotal,r.salePrice);assert.ok(r.margin>=20);
 near(r.salePrice-r.cost-r.feeTotal,r.profit);
});
test('未含税平台费仅对佣金和交易手续费补税，提现/达人/活动费不被重复乘税率',()=>{
 const r=calculatePricing({...base,taxServiceMode:'exclusive'},card('SG'),policies.SG);assert.ok(r.ok);near(r.serviceTaxExtra,r.salePrice*.12*.09);assert.ok(r.margin>=20);
 const included=calculatePricing(base,card('SG'),policies.SG);assert.ok(included.ok);assert.ok(r.listPrice>included.listPrice);
});
test('价外税单独列买家金额，不冒充商家收入；不纳入模式也保留明确口径',()=>{
 const outside=calculatePricing({...base,taxGoodsMode:'outside'},card('SG'),policies.SG),excluded=calculatePricing({...base,taxGoodsMode:'excluded',taxGoodsRule:''},card('SG'),policies.SG);
 assert.ok(outside.ok&&excluded.ok);near(outside.salePrice,excluded.salePrice);near(outside.profit,excluded.profit);near(outside.goodsTax,outside.salePrice*.09);near(outside.buyerTotal,outside.salePrice*1.09);assert.equal(excluded.goodsTaxTreatment,'excluded');
});
test('菲律宾进口VAT按单独输入的已核定基础计算，不能乘售价；缺少基础时停算',()=>{
 const input={...base,market:'PH',exchangeRate:8,taxGoodsRule:'ph-import12',taxImportBase:1000};
 const r=calculatePricing(input,card('PH'),policies.PH);assert.ok(r.ok);assert.equal(r.goodsTax,120);near(r.cost,100*8+45.5+120);near(r.profit,r.salePrice-r.cost-r.feeTotal);assert.ok(r.margin>=20);
 assert.equal(calculatePricing({...input,taxImportBase:''},card('PH'),policies.PH).ok,false);
 const outside=calculatePricing({...input,taxGoodsMode:'outside'},card('PH'),policies.PH);assert.ok(outside.ok);near(outside.cost,845.5);near(outside.buyerTotal,outside.salePrice+120);
});
test('越南8%和10%规则分别生效，过期优惠与未知平台附加税率不会自动套用',()=>{
 const input={...base,market:'VN',exchangeRate:3800,taxGoodsRule:'vn-vat8'};
 const r=calculatePricing(input,card('VN'),policies.VN),r10=calculatePricing({...input,taxGoodsRule:'vn-vat10'},card('VN'),policies.VN);assert.ok(r.ok&&r10.ok);assert.ok(r.listPrice<r10.listPrice);assert.ok(Number.isInteger(r.listPrice));near(r.goodsTax,r.salePrice*8/108);
 const expired={...policies.VN!,goods_rules:policies.VN!.goods_rules.map(rule=>({...rule,valid_until:'2000-01-01'}))};assert.equal(calculatePricing(input,card('VN'),expired).ok,false);
 assert.equal(calculatePricing({...input,taxServiceMode:'exclusive'},card('VN'),policies.VN).ok,false);
});
test('旧模板增加税费后必须重新选择，新模板载入也不恢复适用条件确认',()=>{
 const old=migratePricingTemplate({...base},5);assert.equal(old.taxGoodsRule,'');assert.equal(old.taxGoodsMode,'');assert.equal(old.taxServiceMode,'');assert.equal(old.taxConfirmed,'');
 const current=migratePricingTemplate({...base},6);assert.equal(current.taxGoodsRule,'sg-lvg');assert.equal(current.taxConfirmed,'');
});
test('定价面板包含全部五国税费表单字段与确认勾选框',()=>{
 const html=pricingPanel('07:30',true,'VN');
 for(const name of ['taxGoodsMode','taxGoodsRule','taxImportBase','taxServiceMode','taxConfirmed']){
  assert.ok(html.includes(`name="${name}"`),`missing pricing form control ${name}`);
 }
 assert.ok(html.includes('id="pricing-tax-preset-free"'));
});
