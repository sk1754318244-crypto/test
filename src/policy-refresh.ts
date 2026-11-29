import {mkdir,readFile,writeFile,mkdtemp,rm,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {createHash} from 'node:crypto';
import {officialReader,freightArticle,freightAttachment,referenceDay} from './official-documents.ts';
import {refreshTaxPolicies,type SourceCheck,type TaxChecks} from './tax-refresh.ts';
import type {FreightCard} from './freight-model.ts';import type {TaxPolicy} from './tax-policy.ts';
import {MARKETS} from './markets.ts';import {atomicJson} from './atomic-file.ts';
const execFileAsync=promisify(execFile);
export type PolicyReference={freights?:Record<string,FreightCard>;taxes?:Record<string,TaxPolicy>;freight_checks?:Record<string,SourceCheck>;tax_checks?:Record<string,TaxChecks>};
export async function baselinePolicies(root=new URL('../',import.meta.url)){
 const freights=Object.fromEntries(await Promise.all(MARKETS.map(async m=>[m.code,JSON.parse(await readFile(new URL('data/'+m.slug+'-freight-rate.json',root),'utf8'))])));
 const taxes=JSON.parse(await readFile(new URL('data/tax-policies.json',root),'utf8'));return {freights:freights as Record<string,FreightCard>,taxes:taxes as Record<string,TaxPolicy>};
}
export async function importFreightBytes(bytes:Buffer,version:string,options:{root?:URL;output?:URL;archive?:boolean}={}){
 const root=options.root||new URL('../',import.meta.url),temporary=await mkdtemp(join(tmpdir(),'yuanqing-freight-'));
 try{
  if(bytes.length<1000||bytes.length>15_000_000||bytes[0]!==0x50||bytes[1]!==0x4b)throw new Error('官方价卡不是受支持的 XLSX 文件');
  const path=join(temporary,'official-'+version.replaceAll('-','')+'.xlsx');await writeFile(path,bytes);
  const result=await execFileAsync('python3',[fileURLToPath(new URL('scripts/import-freight.py',root)),path,'--version',version,'--extract-json'],{timeout:30000,maxBuffer:2_000_000});
  const cards=JSON.parse(result.stdout) as (FreightCard&{sha256:string})[];
  if(cards.length!==5||new Set(cards.map(c=>c.market)).size!==5)throw new Error('官方价卡缺少五国记录');
  for(const card of cards){const market=MARKETS.find(m=>m.code===card.market);if(!market||market.currency!==card.currency||card.sha256!==createHash('sha256').update(bytes).digest('hex')||!/^reference-sources\/tiktok-sea-\d{8}-[a-f0-9]{12}\.xlsx$/.test(card.source_file))throw new Error('官方运价国家、币种、原文件校验失败');}
  for(const base of options.archive===false?[]:[new URL('assets/',root),options.output||new URL('output/rankings/',root)]){
   const dest=new URL(cards[0]!.source_file,base);await mkdir(new URL('./',dest),{recursive:true});
   let previous:Buffer|undefined;try{previous=await readFile(dest);}catch{}
   if(previous&&!previous.equals(bytes))throw new Error('官方原表归档哈希冲突');if(!previous)await copyFile(path,dest);
  }
  return Object.fromEntries(cards.map(c=>[c.market!,c]));
 }finally{await rm(temporary,{recursive:true,force:true});}
}
export async function refreshOfficialPolicies(previous:PolicyReference,output:URL){
 const baseline=await baselinePolicies(),reader=await officialReader(),result:PolicyReference={freights:{...baseline.freights,...previous.freights},taxes:{...baseline.taxes,...previous.taxes},freight_checks:{},tax_checks:{}};
 const cache=new Map<string,ReturnType<typeof reader.read>>(),read=(url:string)=>{let doc=cache.get(url);if(!doc){doc=reader.read(url);cache.set(url,doc);}return doc;};
 try{
  const attempted_at=new Date().toISOString();
  const freight=async()=>{
   try{
    console.log('核对官方五国头程价卡与附件哈希…');
    const doc=await read(freightArticle),attachment=freightAttachment(doc.content);
    const response=await fetch(attachment.url,{redirect:'error',signal:AbortSignal.timeout(30000)});if(!response.ok)throw new Error('官方价卡附件 HTTP '+response.status);
    const cards=await importFreightBytes(Buffer.from(await response.arrayBuffer()),attachment.version,{output}),today=referenceDay();
    for(const m of MARKETS){const card=cards[m.code]!;
     if(card.sheet_effective_date>today){result.freight_checks![m.code]={status:'pending_effective',attempted_at,source_url:freightArticle,source_hash:card.sha256,message:'最新价卡将于 '+card.sheet_effective_date+' 生效，保留此前已生效版本'};continue;}
     const old=result.freights![m.code];if(old&&card.version<old.version)throw new Error('官方附件版本倒退，保留上次价卡');
     result.freights![m.code]=card;result.freight_checks![m.code]={status:card.verification_status==='conflict'?'pending_review':'verified',attempted_at,verified_at:doc.fetched_at,source_url:freightArticle,source_hash:card.sha256,...(card.verification_status==='conflict'?{message:card.conflict}:{})};
     console.log(m.code+' 头程：'+card.verification_status+'，版本 '+card.version+'，原表 '+card.sha256.slice(0,12));
    }
   }catch(e){const message=e instanceof Error?e.message:'运价资料读取失败';console.warn('官方头程核对未完成：'+message);for(const m of MARKETS)if(!result.freight_checks![m.code])result.freight_checks![m.code]={status:'failed',attempted_at,verified_at:previous.freight_checks?.[m.code]?.verified_at,source_url:freightArticle,message};}
  };
  const taxes=async()=>{console.log('核对五国官方商品税与平台服务税…');const refreshed=await refreshTaxPolicies(result.taxes!,read,previous.tax_checks);result.taxes=refreshed.policies;result.tax_checks=refreshed.checks;for(const m of MARKETS)for(const part of ['goods','service']as const){const check=refreshed.checks[m.code]![part];console.log(m.code+' '+(part==='goods'?'商品税':'平台服务税')+'：'+check.status+(check.reused_today?'（复用今日已核验资料）':'')+(check.message?'（'+check.message+'）':''));}};
  await Promise.all([freight(),taxes()]);await atomicJson(new URL('policy-refresh-status.json',output),{completed_at:new Date().toISOString(),freight:result.freight_checks,taxes:result.tax_checks});return result;
 }finally{await reader.close();}
}
