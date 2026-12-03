import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {freightAttachment,documentRecord,richDocumentText,officialDocumentUrl,pdfText} from './official-documents.ts';
import {goodsTaxRates,updateGoodsPolicy,updateServicePolicy,refreshTaxPolicies} from './tax-refresh.ts';
import {importFreightBytes} from './policy-refresh.ts';import {hasFreshPricingReference} from './automation-model.ts';import {quoteFreight} from './freight-model.ts';
import type {TaxPolicy} from './tax-policy.ts';
const policies=JSON.parse(await readFile(new URL('../data/tax-policies.json',import.meta.url),'utf8')) as Record<string,TaxPolicy>;
const doc=(text:string,url='https://mylvg.customs.gov.my/FAQ')=>documentRecord(url,'fixture',text+' 请按官方适用范围与真实账单核对，保留来源及日期。');

test('价卡按大陆附件、真实版本选取，拒绝港仓混用、未来日期和外部附件',()=>{
 const item=(fileName:string,fileSrc='https://p16-oec-university-file-sign-sg.ibyteimg.com/a')=>({attributes:{fileName,fileSrc}});
 const content={deltas:{a:{ops:[item('中国香港-东南亚跨境物流运费价格表20261031.xlsx'),item('东南亚跨境物流运费价格表20261030(1).xlsx'),item('东南亚跨境物流运费价格表20261020.xlsx')]}}};
 assert.equal(freightAttachment(content,new Date('2026-11-05')).version,'2026-10-30');
 for(const op of [item('东南亚跨境物流运费价格表20261106.xlsx'),item('东南亚跨境物流运费价格表20260230.xlsx'),item('东南亚跨境物流运费价格表20261030.xlsx','https://example.com/r.xlsx')])assert.throws(()=>freightAttachment({deltas:{a:{ops:[op]}}},new Date('2026-11-05')));
});
test('同版本原表替换通过哈希区分：旧MY明细冲突不报价，新附件完整重量核验后恢复',async()=>{
 const old=await importFreightBytes(await readFile(new URL('../assets/reference-sources/tiktok-sea-20261030.xlsx',import.meta.url)),'2026-10-30',{archive:false});
 const latest=await importFreightBytes(await readFile(new URL('../assets/reference-sources/tiktok-sea-20261030-fde1f0ddf047.xlsx',import.meta.url)),'2026-10-30',{archive:false});
 assert.equal(old.MY!.verification_status,'conflict');assert.equal(quoteFreight(old.MY!,100),null);assert.equal(latest.MY!.verification_status,'verified');assert.equal(quoteFreight(latest.MY!,100)!.amount,.62);assert.notEqual(old.MY!.source_file,latest.MY!.source_file);
 assert.deepEqual(Object.keys(latest).sort(),['MY','PH','SG','TH','VN']);
});
test('错误来源和403正文不能变成成功的税费更新，富文本只提取实际插入文字',()=>{
 for(const url of ['http://www.iras.gov.sg/','https://www.iras.gov.sg.evil.test/','https://user@www.iras.gov.sg/'])assert.throws(()=>officialDocumentUrl(url));
 assert.throws(()=>documentRecord('https://customs.gov.ph/','403 Forbidden','403 Forbidden Access Denied '.repeat(5)));
 assert.equal(richDocumentText(JSON.stringify({deltas:{a:{ops:[{insert:'平台佣金费已包含越南税费。'},{insert:{image:'skip'}},{attributes:{insert:'skip'},insert:'仅按账单核对。'}]}}})), '平台佣金费已包含越南税费。 仅按账单核对。');
});
test('识别明确的商品税率而不是页面中的佣金、历史税率或手续费',()=>{
 assert.equal(goodsTaxRates('SG','The GST rate of 9% applies to imports; commission 5.995%.').standard,9);
 assert.equal(goodsTaxRates('MY','Commission 12.96%; the sales tax rate on LVG is 10%.').standard,10);
 assert.equal(goodsTaxRates('TH','4.Tax Rates 4.1 General Rate Currently, the rate is 7 percent.').standard,7);
 assert.equal(goodsTaxRates('PH','Value Added Tax (VAT) 12% of Total Landed Cost; duties 0%').standard,12);
 assert.throws(()=>goodsTaxRates('MY','Commission 10%; service tax 8%; no LVG tax rate confirmed.'));
 assert.throws(()=>goodsTaxRates('SG','GST rate of 9% and GST rate of 10% on different dates'));
});
test('费率自动更新同步标签，不改适用门槛和进口计税基础；过期优惠停止更新',()=>{
 const updated=updateGoodsPolicy(policies.MY!,doc('The sales tax rate on LVG is 11%. Confirm eligible LVG only.'),new Date('2026-11-05'));
 assert.equal(updated.goods_rules[0]!.rate,11);assert.match(updated.goods_label,/11%/);assert.match(updated.goods_label,/500/);assert.equal(updated.goods_rules[0]!.basis,'price');
 const text='Nghị định có hiệu lực từ ngày hôm nay (01/7/2025) đến hết ngày 31/12/2026. Các nhóm đang áp dụng mức thuế suất 10%. Được áp dụng mức thuế suất thuế giá trị gia tăng 8%.';
 const vn=updateGoodsPolicy(policies.VN!,doc(text),new Date('2026-11-05'));assert.equal(vn.goods_rules[0]!.valid_until,'2026-12-31');assert.equal(vn.goods_rules.find(r=>r.id==='vn-import8')!.basis,'import');assert.throws(()=>updateGoodsPolicy(policies.VN!,doc(text),new Date('2027-01-01')));
});
test('含税佣金不是服务税率；使用官方一般税率依据，不把2.24%当VAT',()=>{
 const platform=doc('平台交易手续费费率为2.24%（含增值税），应按实际账单填写。本段不提供VAT税率。');
 assert.throws(()=>updateServicePolicy(policies.PH!,platform));
 const updated=updateServicePolicy(policies.PH!,platform,doc('Value Added Tax (VAT) 12% of Total Landed Cost. Confirm appropriate tax basis.'));assert.equal(updated.service_rate,12);
 const my=updateServicePolicy(policies.MY!,doc('平台支持费每单0.50（不含8%销售与服务税），含税共计0.54。其他费用按账单核对。'));assert.equal(my.service_rate,8);
 const vn=updateServicePolicy(policies.VN!,doc('平台佣金费已包含越南税费。请按实际含税费率填写，不再额外加收商品税。'));assert.equal(vn.service_rate,null);
});
test('部分官方资料失败保留旧税率与原核对时间，成功项可以独立更新',async()=>{
 const old=structuredClone(policies.MY!),now=new Date('2026-11-05T05:00:00Z');
 const result=await refreshTaxPolicies({MY:old},async url=>{if(url.includes('customs'))return doc('The sales tax rate on LVG is 11%. Please confirm LVG scope.');throw new Error('source unavailable');},{},now);
 assert.equal(result.policies.MY!.goods_rules[0]!.rate,11);assert.equal(result.policies.MY!.service_rate,old.service_rate);assert.equal(result.policies.MY!.checked_at,old.checked_at);assert.equal(result.checks.MY!.goods.status,'verified');assert.equal(result.checks.MY!.service.status,'pending_review');assert.equal(result.checks.MY!.service.verified_at,undefined);
});
test('只有真实新取得的数据可以触发参考资料独立发布，失败尝试时间不冒充更新',()=>{
 const start='2026-11-05T00:00:00Z';assert.equal(hasFreshPricingReference({checked_at:'2026-11-05T05:00:00Z'},start),false);assert.equal(hasFreshPricingReference({rates:{MYR:{fetched_at:'2026-11-04T00:00:00Z'}}},start),false);
 assert.equal(hasFreshPricingReference({rates:{MYR:{fetched_at:'2026-11-05T02:00:00Z'}}},start),true);
 assert.equal(hasFreshPricingReference({freight_checks:{MY:{status:'pending_review',verified_at:'2026-11-05T02:00:00Z'}}},start),false);
 assert.equal(hasFreshPricingReference({tax_checks:{MY:{goods:{status:'verified',verified_at:'2026-11-05T02:00:00Z'}}}},start),true);
});

test('税费按北京时间每日更新；同日成功数据不再抓取，跨日与失败项继续重试',async()=>{
 const {taxesCheckedToday}=await import('./tax-refresh.ts');
 const checked={status:'verified' as const,attempted_at:'2026-11-04T17:00:00Z',verified_at:'2026-11-04T17:00:00Z',source_url:'https://mylvg.customs.gov.my/FAQ',source_hash:'a'.repeat(64),parser_version:'daily-tax-v1'};
 const checks={goods:{...checked},service:{...checked}},now=new Date('2026-11-05T00:00:00Z');assert.equal(taxesCheckedToday(checks,now),true);assert.equal(taxesCheckedToday(checks,new Date('2026-11-05T16:00:00Z')),false);
 let calls=0;const result=await refreshTaxPolicies({MY:structuredClone(policies.MY!)},async()=>{calls++;throw new Error('不应调用');},{MY:checks},now);assert.equal(calls,0);assert.equal(result.checks.MY!.goods.verified_at,checked.verified_at);assert.equal(result.checks.MY!.goods.reused_today,true);
 const failed={...checks,service:{...checked,status:'pending_review' as const}};assert.equal(taxesCheckedToday(failed,now),false);
});

test('北京时间凌晨任务接受当日正式价卡，不把UTC前一日误判为未来',async()=>{
 const {referenceDay}=await import('./official-documents.ts');const now=new Date('2026-11-04T23:30:00Z');assert.equal(referenceDay(now),'2026-11-05');
 const content={deltas:{a:{ops:[{attributes:{fileName:'东南亚跨境物流运费价格表20261105.xlsx',fileSrc:'https://p16-oec-university-file-sign-sg.ibyteimg.com/a'}}]}}};assert.equal(freightAttachment(content,now).version,'2026-11-05');
});

test('officialReader 串行打开卖家大学页面并在页面意外关闭时自动重连恢复一次',async()=>{
 const {officialReader,freightArticle}=await import('./official-documents.ts');
 let activePages=0,maxPages=0,connects=0,gotoAttempts=0;
 const reader=await officialReader({
  pollMs:1,
  connect:async()=>{
   connects++;
   const browser={
    contexts:()=>[{
     newPage:async()=>{
      activePages++;maxPages=Math.max(maxPages,activePages);
      const handlers=new Map<string,Function>();
      return {
       on:(name:string,fn:Function)=>handlers.set(name,fn),
       goto:async()=>{
        gotoAttempts++;
        if(gotoAttempts===1)throw new Error('locator.count: Target page, context or browser has been closed');
        handlers.get('response')?.({
         url:()=>'https://seller.tiktokglobalshop.com/api/v1/seller/learning_center/knowledge_detail/get?knowledge_id=6837847978411778',
         json:async()=>({data:{knowledge_detail:{knowledge_id:'6837847978411778',knowledge_name:'运费规则',knowledge_plain_content:'这是一份足够长度的东南亚跨境物流官方说明正文内容，包含东南亚五国跨境运费计费口径及合规验证字段。'}}}),
        });
       },
       locator:()=>({first:()=>({count:async()=>0,innerText:async()=>''})}),
       close:async()=>{activePages--;},
      };
     },
    }],
    close:async()=>{},
   };
   return {browser:browser as unknown as import('playwright').Browser};
  },
 });
 try{
  const [a,b]=await Promise.all([reader.read(freightArticle),reader.read(freightArticle)]);
  assert.equal(maxPages,1);
  assert.equal(connects,2);
  assert.ok(a.text.includes('东南亚跨境物流')&&b.text.includes('东南亚跨境物流'));
 }finally{
  await reader.close();
 }
});
