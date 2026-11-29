import {titleKey,usableTranslation} from './product-details.ts';
import type {DetailCache,Translation} from './product-details.ts';

export async function fillTranslationCache(names:string[],cache:DetailCache<Translation>,hooks:{translate:(names:string[],pass:number)=>Promise<Translation[]>;checkpoint:()=>Promise<void>;progress?:(done:number,total:number)=>void;error?:(message:string)=>void;shouldStop?:()=>boolean},sizes=[12,2,1]){
 if(!sizes.length||sizes.some(n=>!Number.isInteger(n)||n<1||n>12))throw new Error('翻译批次大小无效。');
 const requested=[...new Set(names)],missing=()=>requested.filter(name=>!usableTranslation(name,cache.entries[titleKey(name)]));
 // 首轮批量处理，失败项缩小到两条、单条重试；每批落盘，重启只处理剩余项。
 for(const [pass,size] of sizes.entries()){
  const pending=missing();
  for(let i=0;i<pending.length;i+=size){
   if(hooks.shouldStop?.())return {total:requested.length,completed:requested.length-missing().length,remaining:missing(),interrupted:true};
   const batch=pending.slice(i,i+size);
   try{for(const record of await hooks.translate(batch,pass))if(batch.includes(record.name)&&usableTranslation(record.name,record))cache.entries[titleKey(record.name)]=record;}
   catch(error){hooks.error?.((error as Error).message);}
   hooks.progress?.(requested.length-missing().length,requested.length);await hooks.checkpoint();
  }
 }
 return {total:requested.length,completed:requested.length-missing().length,remaining:missing(),interrupted:false};
}
