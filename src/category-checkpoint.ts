import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {atomicJson} from './atomic-file.ts';
import type {OfficialBoard} from './ranking-model.ts';

type Category = {id:string;name:string};
export async function categoryCheckpoint(output:URL,market:string,sourceGeneratedAt:string,board:OfficialBoard,categories:Category[],resume:boolean){
 const path=new URL(`category-checkpoint-${board.period_days}d.json`,output);
 const identity=createHash('sha256').update(JSON.stringify([market,sourceGeneratedAt,board.period_days,board.start_date,board.end_date,board.products.map(p=>p.key),categories])).digest('hex');
 const completed=new Set<string>(),matches=new Map<string,Set<string>>();
 const keys=new Set(board.products.map(p=>p.key)),ids=new Set(categories.map(c=>c.id)),names=new Set(categories.map(c=>c.name));
 if(resume){
  try{
   const saved=JSON.parse(await readFile(path,'utf8'));
   if(saved.identity===identity && saved.schema_version===1 && Array.isArray(saved.completed) && saved.completed.every((id:unknown)=>typeof id==='string'&&ids.has(id)) && Array.isArray(saved.matches) && saved.matches.every((row:unknown)=>Array.isArray(row)&&row.length===2&&keys.has(row[0])&&Array.isArray(row[1])&&row[1].every((name:unknown)=>typeof name==='string'&&names.has(name)))){
    for(const id of saved.completed)completed.add(id);
    for(const [key,values] of saved.matches)matches.set(key,new Set(values));
   }
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('类目检查点无法读取，本期重新核对。');}
 }
 const save=()=>atomicJson(path,{schema_version:1,identity,market,source_generated_at:sourceGeneratedAt,period_days:board.period_days,start_date:board.start_date,end_date:board.end_date,updated_at:new Date().toISOString(),completed:[...completed],matches:[...matches].filter(([key])=>keys.has(key)).map(([key,values])=>[key,[...values]])});
 return {completed,matches,save};
}
