import {readFile} from 'node:fs/promises';
import {prepareRankTabs} from './ranking-source.ts';
import {marketFromArgs} from './markets.ts';
try{
 const args=process.argv.slice(2),config=JSON.parse(await readFile(new URL('../ranking.config.json',import.meta.url),'utf8'));
 const markets=args.some(a=>a==='--market'||a.startsWith('--market='))?[marketFromArgs(args)]:config.markets;
 const refresh=args.includes('--refresh');
 const concurrency=refresh?Math.min(5,Math.max(1,config.collectionConcurrency??1)):markets.length;
 const {tabs}=await prepareRankTabs(markets,refresh,concurrency);
 if(tabs.some(tab=>!tab.ready))process.exitCode=1;
}catch(error){console.error((error as Error).message);process.exitCode=1;}
