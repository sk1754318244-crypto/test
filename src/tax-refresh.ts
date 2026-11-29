import {createHash} from 'node:crypto';
import type {TaxPolicy} from './tax-policy.ts';
import {referenceDay,type OfficialDocument} from './official-documents.ts';

export type SourceCheck={status:'verified'|'failed'|'pending_review'|'pending_effective';attempted_at:string;verified_at?:string;source_url:string;source_hash?:string;message?:string;related_sources?:{url:string;sha256:string}[];parser_version?:string;reused_today?:boolean};
export type TaxChecks={goods:SourceCheck;service:SourceCheck};
const taxParserVersion='daily-tax-v1';
export function taxesCheckedToday(checks:TaxChecks|undefined,now=new Date()){
 const day=(date:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
 return !!checks&&(['goods','service'] as const).every(part=>{const check=checks[part],time=Date.parse(check?.verified_at||'');return check?.status==='verified'&&check.parser_version===taxParserVersion&&!!check.source_hash&&Number.isFinite(time)&&time<=now.getTime()&&day(new Date(time))===day(now);});
}
export const taxGoodsSources:Record<string,string>={
 SG:'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/gst-rate-change/gst-rate-change-for-business/gst-rate-on-imports-of-low-value-goods-and-b2c-imported-non-digital-services',
 MY:'https://mylvg.customs.gov.my/FAQ',
 VN:'https://baochinhphu.vn/giam-thue-gia-tri-gia-tang-tu-01-7-2025-den-het-31-12-2026-10225070118590677.htm',
 TH:'https://www.rd.go.th/english/6043.html',
 PH:'https://customs.gov.ph/estimator/'
};
const number='([0-9]+(?:\\.[0-9]+)?)';
function one(text:string,patterns:RegExp[]){const values=new Set<number>();for(const pattern of patterns)for(const m of text.matchAll(new RegExp(pattern.source,'gi')))values.add(Number(m[1]));if(values.size!==1)throw new Error(values.size?'官方正文存在多个不同税率，待人工核对适用范围':'未识别到明确的官方税率，保留原规则');const rate=[...values][0]!;if(!Number.isFinite(rate)||rate<=0||rate>30)throw new Error('官方税率超出可识别范围');return rate;}
export function explicitTaxRate(text:string,tax:string){return one(text,[new RegExp('\\b'+tax+'\\s*(?:税率|率|rate|is|of|at|为|：|:)?\\s*'+number+'\\s*%','gi'),new RegExp('\\b'+number+'\\s*%\\s*'+tax+'\\b','gi')]);}
export function goodsTaxRates(code:string,text:string){
 if(code==='SG')return {standard:one(text,[/GST rate of\s*(\d+(?:\.\d+)?)\s*%/gi])};
 if(code==='MY')return {standard:one(text,[/sales tax rate on LVG is\s*(\d+(?:\.\d+)?)\s*%/gi])};
 if(code==='TH')return {standard:one(text,[/Currently,\s*the rate is\s*(\d+(?:\.\d+)?)\s*(?:percent|%)/gi,/(?:current|present)\s+(?:rate\s+of\s+VAT|VAT\s+rate)\s+is\s*(\d+(?:\.\d+)?)\s*(?:percent|%)/gi,/VAT\s+is\s+(?:currently\s+)?(?:charged\s+)?at\s*(\d+(?:\.\d+)?)\s*(?:percent|%)/gi])};
 if(code==='PH')return {standard:one(text,[/Value Added Tax\s*\(VAT\)\s*(\d+(?:\.\d+)?)\s*%/gi,/standard VAT rate(?:\s+is|:)\s*(\d+(?:\.\d+)?)\s*%/gi])};
 if(code==='VN'){
  const standard=one(text,[/đang áp dụng mức thuế suất\s*(\d+(?:\.\d+)?)\s*%/gi]);
  const reduced=one(text,[/áp dụng mức thuế suất thuế giá trị gia tăng\s*(\d+(?:\.\d+)?)\s*%/gi]);
  const dates=[...text.matchAll(/(?:\(|từ|ngày|đến hết ngày)\s*(\d{1,2})\/(\d{1,2})\/(20\d{2})/gi)].map(m=>m[3]+'-'+m[2]!.padStart(2,'0')+'-'+m[1]!.padStart(2,'0')).sort();
  const begin=text.match(/Nghị định có hiệu lực từ ngày(?: hôm nay)?\s*\(?(\d{1,2})\/(\d{1,2})\/(20\d{2})/i);const start=begin?begin[3]+'-'+begin[2]!.padStart(2,'0')+'-'+begin[1]!.padStart(2,'0'):undefined;
  const end=dates.at(-1);if(!start||!end||standard<=reduced)throw new Error('未核对到越南减税期限与一般税率');return {standard,reduced,start,end};
 }
 throw new Error('不支持的税务市场');
}
function replaceRate(label:string,before:number,after:number){return label.replace(new RegExp('(?<![0-9.])'+String(before).replace('.','\\.')+'\\s*%','g'),after+'%');}
export function updateGoodsPolicy(policy:TaxPolicy,doc:OfficialDocument,now=new Date()):TaxPolicy{
 const rates=goodsTaxRates(policy.market,doc.text),next=structuredClone(policy),today=referenceDay(now);
 if(rates.start&&rates.start>today)throw new Error('官方新税率尚未生效，保留当前规则');
 if(next.goods_rules.some(r=>r.valid_until&&r.valid_until<today))throw new Error('已核验的税种适用期限已过，等待新的官方依据');
 if(rates.end&&rates.end<today)throw new Error('官方优惠资料已过期，等待新的适用依据');
 const previous=next.goods_rules.map(r=>({rate:r.rate,reduced:r.id.includes('8')}));
 for(const rule of next.goods_rules){const after=policy.market==='VN'&&rule.id.includes('8')?rates.reduced!:rates.standard;const before=rule.rate;rule.rate=after;rule.label=replaceRate(rule.label,before,after);if(policy.market==='VN'&&rule.id.includes('8'))rule.valid_until=rates.end;}
 // 同时替换展示文字，避免数字已更新而标签仍保留旧值；使用占位符防止8→10→12串换。
 for(const field of ['goods_label','goods_note'] as const){let value=next[field];previous.forEach((old,i)=>{value=value.replace(new RegExp('(?<![0-9.])'+old.rate+'\\s*%','g'),'__RATE_'+i+'__');});previous.forEach((old,i)=>{value=value.replaceAll('__RATE_'+i+'__',(policy.market==='VN'&&old.reduced?rates.reduced:rates.standard)+'%');});if(rates.end)value=value.replace(/2026-12-31/g,rates.end);next[field]=value;}
 next.checked_at=doc.fetched_at;return next;
}
export function updateServicePolicy(policy:TaxPolicy,doc:OfficialDocument,authority?:OfficialDocument):TaxPolicy{
 if(!/(?:含[^。\n]{0,16}(?:税|VAT|GST|SST)|(?:inclusive|including)[^。\n]{0,40}(?:tax|VAT|GST|SST)|(?:tax|GST|VAT|SST)[^。\n]{0,15}(?:included|inclusive))/i.test(doc.text))throw new Error('未核对到平台服务费的含税口径，保留原资料');
 const next=structuredClone(policy);
 if(next.service_valid_until&&next.service_valid_until<referenceDay())throw new Error('平台服务税原适用期限已过，待核对新的官方依据');
 if(next.market==='VN'){next.service_rate=null;return next;}
 const kind=next.market==='SG'?'GST':next.market==='MY'?'SST':'VAT';
 // 平台资料没有明示服务税率时，不用商品税或佣金率替代。
 let rate:number;
 try{rate=explicitTaxRate(doc.text,kind);}catch{
  if(next.market==='MY')rate=one(doc.text, [/(\d+(?:\.\d+)?)\s*%\s*销售与服务税/gi]);
  else if(authority&&['SG','TH','PH'].includes(next.market))rate=goodsTaxRates(next.market,authority.text).standard;
  else throw new Error('未识别到明确的官方服务税率，保留原规则');
 }
 const before=next.service_rate;
 if(before!==null){next.service_label=replaceRate(next.service_label,before,rate);next.service_note=replaceRate(next.service_note,before,rate);}next.service_rate=rate;return next;
}
export async function refreshTaxPolicies(previous:Record<string,TaxPolicy>,read:(url:string)=>Promise<OfficialDocument>,priorChecks:Record<string,TaxChecks>={},now=new Date()){
 const policies=structuredClone(previous),checks:Record<string,TaxChecks>={};
 await Promise.all(Object.keys(policies).map(async code=>{
  const baseline=policies[code]!;if(baseline.market!==code)throw new Error('税费资料国家不匹配');
  if(taxesCheckedToday(priorChecks[code],now)){checks[code]=structuredClone(priorChecks[code]!);checks[code].goods.reused_today=true;checks[code].service.reused_today=true;return;}
  let current=baseline;
  let goodsPromise:Promise<OfficialDocument>|undefined;
  const goods=()=>goodsPromise??=(async()=>{
   const sources=[taxGoodsSources[code]!,...(code==='PH'?['https://pheiti.dof.gov.ph/download/27th-msg-minutes-of-meeting/?wpdmdl=2843']:[])];let failure:unknown;
   for(const url of sources){try{const doc=await read(url);updateGoodsPolicy(baseline,doc,now);return doc;}catch(error){failure=error;}}
   throw failure;
  })();
  const sourceFor=(part:'goods'|'service')=>part==='goods'?taxGoodsSources[code]!:baseline.service_sources[code==='MY'?1:0]!.url;
  const outcomes=await Promise.all((['goods','service'] as const).map(async part=>{
   const source=sourceFor(part),attempted_at=now.toISOString();
   try{const doc=part==='goods'?await goods():await read(source),authority=part==='service'&&['SG','TH','PH'].includes(code)?await goods():undefined;
    const changed=part==='goods'?updateGoodsPolicy(baseline,doc,now):updateServicePolicy(baseline,doc,authority);
    return {part,changed,check:{status:'verified' as const,parser_version:taxParserVersion,attempted_at,verified_at:authority&&authority.fetched_at>doc.fetched_at?authority.fetched_at:doc.fetched_at,source_url:doc.url,source_hash:authority?createHash('sha256').update(doc.sha256+authority.sha256).digest('hex'):doc.sha256,...(authority?{related_sources:[{url:authority.url,sha256:authority.sha256}]}:{})}};}
   catch(e){return {part,check:{status:'pending_review' as const,attempted_at,verified_at:priorChecks[code]?.[part]?.verified_at,source_url:source,message:e instanceof Error?e.message.split('\n')[0]:'官方资料获取失败'}};}
  }));
  checks[code]={} as TaxChecks;
  for(const {part,changed,check}of outcomes){checks[code]![part]=check;if(changed){if(part==='goods')current={...current,goods_rules:changed.goods_rules,goods_label:changed.goods_label,goods_note:changed.goods_note};else current={...current,service_rate:changed.service_rate,service_label:changed.service_label,service_note:changed.service_note};}}
  if(outcomes.every(r=>r.check.status==='verified'))current.checked_at=now.toISOString();policies[code]=current;
 }));
 return {policies,checks};
}
