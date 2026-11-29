import {readFile} from 'node:fs/promises';
import {hasFreshPricingReference} from './automation-model.ts';
import {runProjectTask} from './project-task.ts';
const root=new URL('../',import.meta.url),started=new Date().toISOString();
const localOnly=process.argv.includes('--local-only');if(process.argv.slice(2).some(a=>a!=='--local-only'))throw new Error('仅支持 --local-only');
const code=await runProjectTask('src/pricing-refresh.ts').done;if(![0,2].includes(code))process.exit(code);
const reference=JSON.parse(await readFile(new URL('output/rankings/pricing-reference.json',root),'utf8'));
if(!hasFreshPricingReference(reference,started))throw new Error('没有取得新的有效参考资料，不发布旧值冒充更新。');
if(!localOnly){const published=await runProjectTask('src/automation.ts',['--publish-only']).done;if(published!==0)process.exit(published);}
console.log(localOnly?'参考资料已更新到本机网页。':'参考资料已更新并发布；商品榜采集时间保持原值。本流程不调用GPT或云端AI。');process.exitCode=code;
