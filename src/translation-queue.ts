import {titleKey,usableTranslation} from './product-details.ts';
import type {DetailCache,Translation} from './product-details.ts';

export type TranslationFailure={name:string;attempts:number;last_error:string;last_attempt_at:string;cooldown_until?:string};
export function isCoolingDown(entry:TranslationFailure|undefined,name:string,now=Date.now()){
 return !!entry&&entry.name===name&&typeof entry.cooldown_until==='string'&&Date.parse(entry.cooldown_until)>now;
}
export function recordTranslationFailure(failures:DetailCache<TranslationFailure>,name:string,reason:string,options:{maxAttempts?:number;cooldownMs?:number;now?:number}={}){
 const key=titleKey(name),now=options.now??Date.now(),maxAttempts=options.maxAttempts??3,cooldownMs=options.cooldownMs??24*3600_000;
 const existing=failures.entries[key]?.name===name?failures.entries[key]!:undefined;
 const attempts=(existing?.attempts??0)+1;
 const entry:TranslationFailure={name,attempts,last_error:(reason||'未知原因').slice(0,180),last_attempt_at:new Date(now).toISOString(),...(attempts>=maxAttempts?{cooldown_until:new Date(now+cooldownMs).toISOString()}:{})};
 failures.entries[key]=entry;
 return entry;
}
export function clearTranslationFailure(failures:DetailCache<TranslationFailure>,name:string){
 delete failures.entries[titleKey(name)];
}

export async function fillTranslationCache(names:string[],cache:DetailCache<Translation>,hooks:{translate:(names:string[],pass:number)=>Promise<Translation[]>;checkpoint:()=>Promise<void>;progress?:(done:number,total:number)=>void;error?:(message:string)=>void;shouldStop?:()=>boolean;onItemSuccess?:(name:string)=>void;onItemFailed?:(name:string,reason:string,finalPass:boolean)=>void},sizes=[12,2,1]){
 if(!sizes.length||sizes.some(n=>!Number.isInteger(n)||n<1||n>12))throw new Error('翻译批次大小无效。');
 const requested=[...new Set(names)],missing=()=>requested.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)]));
 // 首轮批量处理，失败项缩小到两条、单条重试；每批落盘，重启只处理剩余项。
 for(const [pass,size] of sizes.entries()){
  const pending=missing(),finalPass=pass===sizes.length-1&&size===1;
  for(let i=0;i<pending.length;i+=size){
   if(hooks.shouldStop?.())return {total:requested.length,completed:requested.length-missing().length,remaining:missing(),interrupted:true};
   const batch=pending.slice(i,i+size);
   try{
    const records=await hooks.translate(batch,pass);
    const saved=new Set<string>();
    for(const record of records)if(batch.includes(record.name)&&usableTranslation(record.name,record)){cache.entries[titleKey(record.name)]=record;saved.add(record.name);hooks.onItemSuccess?.(record.name);}
    if(size===1)for(const name of batch)if(!saved.has(name)&&!usableTranslation(name,cache.entries[titleKey(name)]))hooks.onItemFailed?.(name,'译文未通过规格与术语完整性校验',finalPass);
   }catch(error){
    const msg=(error as Error).message;hooks.error?.(msg);
    if(size===1)for(const name of batch)hooks.onItemFailed?.(name,msg,finalPass);
   }
   hooks.progress?.(requested.length-missing().length,requested.length);await hooks.checkpoint();
  }
 }
 return {total:requested.length,completed:requested.length-missing().length,remaining:missing(),interrupted:false};
}
