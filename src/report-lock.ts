import {mkdir,unlink} from 'node:fs/promises';
import {acquireRunLock} from './run-lock.ts';
import {marketInfo,rankingsRoot} from './markets.ts';

// 各国报告独立加锁；发布整站时按相同顺序取得全部国家锁。
export async function acquireReportLocks(markets:string[],root=rankingsRoot){
 await mkdir(root,{recursive:true});
 const codes=[...new Set(markets.map(code=>marketInfo(code).code))].sort();
 const held:{path:URL;handle:Awaited<ReturnType<typeof acquireRunLock>>}[]=[];
 async function close(){
  const results=await Promise.allSettled(held.splice(0).reverse().map(async({path,handle})=>{try{await handle.close();}finally{await unlink(path);}}));
  const failed=results.find(r=>r.status==='rejected');if(failed?.status==='rejected')throw failed.reason;
 }
 try{
  for(const code of codes){const path=new URL('.report-'+code+'.lock',root),handle=await acquireRunLock(path);held.push({path,handle});await handle.writeFile(JSON.stringify({pid:process.pid,market:code,started_at:new Date().toISOString()}));}
  return {close};
 }catch(error){await close();throw error;}
}
