import {sellerOnlyReport} from './seller-scope.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('类目前保存已校验的总榜，类目异常可续读，主榜窗口错误保留有效版本',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'daily-checkpoint-')),root=new URL('../',import.meta.url);
 try{
  await cp(new URL('src/',root),join(directory,'src'),{recursive:true});
  for(const name of ['node_modules','assets','data','ranking.config.json','package.json'])await symlink(fileURLToPath(new URL(name,root)),join(directory,name));
  await writeFile(join(directory,'src/ranking-source.ts'),`
   import {readFileSync} from 'node:fs';
   const boards=JSON.parse(readFileSync(process.env.FIXTURE,'utf8')).boards;
   export async function openRankSource(){return {close:async()=>{}};}
   export class OfficialRankSource{
    async board(days){const b=boards.find(b=>b.period_days===days);for(const p of b.products)p.category=null;
     if(process.env.SCENARIO==='invalid'&&days===30)b.end_date='2020-01-01';return b;}
    async categories(){const latest=JSON.parse(readFileSync('output/rankings/latest.json','utf8'));
     if(latest.boards.length!==2||latest.failure)throw new Error('缺少已验证总榜');
     if(process.env.SCENARIO==='timeout')throw new Error('模拟类目超时');return [];}
    async classify(board){for(const p of board.products)p.category='已核对';}
    async range(days){const b=boards.find(b=>b.period_days===days);return {start:b.start_date,end:b.end_date};}
    async resetCategory(){} async pageSize(){}
   }`);
  const run=(scenario:string,...args:string[])=>{
   try{execFileSync(process.execPath,['src/daily.ts','--defer-ai',...args],{cwd:directory,stdio:'pipe',env:{...process.env,FIXTURE:fileURLToPath(new URL('site/report.json',root)),SCENARIO:scenario}});return 0;}
   catch(error){return (error as {status:number}).status;}
  };
  const latest=async()=>JSON.parse(await readFile(join(directory,'output/rankings/latest.json'),'utf8'));
  assert.equal(run('timeout'),2);
  const partial=await latest();assert.equal(partial.failure,null);assert.equal(partial.status,'partial');
  assert.match(partial.warnings.join(' '),/模拟类目超时/);assert.match(sellerOnlyReport(partial).warnings.join(' '),/模拟类目超时/);assert.equal(partial.coverage.official_boards_complete,true);
  // 模拟升级前只留下运行存档的情况。
  await rm(join(directory,'output/rankings/latest.json'));
  assert.equal(run('resume','--resume-categories'),0);
  const complete=await latest();assert.equal(complete.generated_at,partial.generated_at);
  assert.equal(complete.coverage.categories_complete,true);assert.equal(complete.daily_summary.source_generated_at,partial.generated_at);
  assert.equal(run('invalid'),1);const saved=await latest();assert.deepEqual(saved.boards,complete.boards);assert.equal(saved.generated_at,complete.generated_at);
 }finally{await rm(directory,{recursive:true,force:true});}
});
