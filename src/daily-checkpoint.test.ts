import {sellerOnlyReport} from './seller-scope.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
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

test('--resume-today 在 30 天分榜中断后可复用同日已完成的 7 天总榜且跳过重复抓取',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'daily-resume-today-')),root=new URL('../',import.meta.url);
 const callLog=join(directory,'board-calls.log');
 try{
  await cp(new URL('src/',root),join(directory,'src'),{recursive:true});
  for(const name of ['node_modules','assets','data','ranking.config.json','package.json'])await symlink(fileURLToPath(new URL(name,root)),join(directory,name));
  await writeFile(join(directory,'src/ranking-source.ts'),`
   import {appendFileSync,readFileSync} from 'node:fs';
   const boards=JSON.parse(readFileSync(process.env.FIXTURE,'utf8')).boards;
   export async function openRankSource(){return {close:async()=>{}};}
   export class OfficialRankSource{
    async board(days){
     if(process.env.CALL_LOG)appendFileSync(process.env.CALL_LOG,String(days)+'\\n');
     if(process.env.SCENARIO==='fail30'&&days===30)throw new Error('模拟30天分榜加载超时');
     const b=structuredClone(boards.find(b=>b.period_days===days));
     for(const p of b.products)p.category=null;
     return b;
    }
    async categories(){return [];}
    async classify(){}
    async range(days){const b=boards.find(b=>b.period_days===days);return {start:b.start_date,end:b.end_date};}
    async resetCategory(){} async pageSize(){}
   }`);
  const run=(scenario:string,...args:string[])=>{
   try{execFileSync(process.execPath,['src/daily.ts','--defer-ai',...args],{cwd:directory,stdio:'pipe',env:{...process.env,FIXTURE:fileURLToPath(new URL('site/report.json',root)),CALL_LOG:callLog,SCENARIO:scenario}});return 0;}
   catch(error){return (error as {status:number}).status;}
  };
  const readCalls=async()=>((await readFile(callLog,'utf8')).trim().split(/\r?\n/).filter(Boolean));
  assert.equal(run('fail30','--skip-categories'),1);
  assert.deepEqual(await readCalls(),['7','30']);

  await writeFile(callLog,'');
  assert.equal(run('ok','--resume-today','--skip-categories'),0);
  assert.deepEqual(await readCalls(),['30']);
  const partial=JSON.parse(await readFile(join(directory,'output/rankings/latest.json'),'utf8'));
  assert.equal(partial.reused_today_boards,true);
  assert.equal(partial.coverage.official_boards_complete,true);
  assert.equal(partial.boards.length,2);

  // 验证即使进程中途强退、未写 report.json，仅凭 official-7d.json 也能续采 30 天。
  const dayDirs=(await readdir(join(directory,'output/rankings'))).filter(n=>/^\d{4}-\d{2}-\d{2}$/.test(n));
  assert.equal(dayDirs.length,1);
  const dayPath=join(directory,'output/rankings',dayDirs[0]!);
  const runDirs=(await readdir(dayPath)).sort();
  assert.equal(runDirs.length,2);
  await rm(join(dayPath,runDirs[1]!),{recursive:true,force:true});
  await rm(join(dayPath,runDirs[0]!,'report.json'));
  await rm(join(directory,'output/rankings/latest.json'));

  await writeFile(callLog,'');
  assert.equal(run('ok','--resume-today','--skip-categories'),0);
  assert.deepEqual(await readCalls(),['30']);
  const recovered=JSON.parse(await readFile(join(directory,'output/rankings/latest.json'),'utf8'));
  assert.equal(recovered.reused_today_boards,true);
  assert.equal(recovered.coverage.official_boards_complete,true);
  assert.equal(recovered.boards.length,2);
 }finally{await rm(directory,{recursive:true,force:true});}
});
