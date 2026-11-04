import { mkdir, readFile, writeFile,rename } from "node:fs/promises";
import { attachProductDetails } from "../src/product-details.ts";
import {MARKETS,marketOutput,assertMarketSnapshot} from '../src/markets.ts';

const root = new URL("../", import.meta.url);
const reports=[];
for(const market of MARKETS){
 const report=await attachProductDetails(JSON.parse(await readFile(new URL('latest.json',marketOutput(market.code)),'utf8')));
 assertMarketSnapshot(report,market.code);
 reports.push(report);
}
const reference = JSON.parse(await readFile(new URL("output/rankings/pricing-reference.json", root), "utf8"));
const output = new URL("site/", root);
await mkdir(output, { recursive: true });
for(const report of reports){
 const dir=report.market==='SG'?output:new URL(`markets/${report.market}/`,output);
 await mkdir(dir,{recursive:true});
 const file=new URL('report.json',dir);
 await writeFile(new URL('report.tmp',dir),JSON.stringify(report,null,2)+'\n');
 await rename(new URL('report.tmp',dir),file);
}
await writeFile(new URL("pricing-reference.json", output), JSON.stringify(reference, null, 2) + "\n");
console.log(`五国发布快照已准备好：${reports.map(r=>r.market+' '+r.report_date).join('；')}。运行 npm run build 预览，提交 site/ 后 Cloudflare 会重新部署。`);
