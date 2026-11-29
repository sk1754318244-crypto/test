import {readFile,mkdir,unlink} from 'node:fs/promises';
import {refreshMarketReference,validateMarketReference} from './market-gmv.ts';
import {atomicJson} from './atomic-file.ts';
import {acquireRunLock} from './run-lock.ts';
import {rankingsRoot} from './markets.ts';
import {refreshReferencePages} from './refresh-report.ts';
await mkdir(rankingsRoot,{recursive:true});
const path=new URL('.market-gmv.lock',rankingsRoot),lock=await acquireRunLock(path);
try{
 await lock.writeFile(JSON.stringify({pid:process.pid}));
 const seed=JSON.parse(await readFile(new URL('../data/market-gmv-reference.json',import.meta.url),'utf8'));validateMarketReference(seed);
 let previous;try{previous=JSON.parse(await readFile(new URL('market-gmv-reference.json',rankingsRoot),'utf8'));}catch{}
 const reference=await refreshMarketReference(seed,previous);await atomicJson(new URL('market-gmv-reference.json',rankingsRoot),reference);
 console.log(reference.check_status==='verified'?'五国全市场 GMV 公开报告基准已核验；7/30 天按历史日均参考区间折算，不扫描全站商品。':'全市场 GMV 沿用原报告基准：'+reference.check_error);
 await refreshReferencePages({marketGMVReference:reference});
 if(reference.check_status!=='verified')process.exitCode=2;
}finally{await lock.close();await unlink(path);}
