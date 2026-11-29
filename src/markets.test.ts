import test from 'node:test';
import assert from 'node:assert/strict';
import {MARKETS,marketInfo,marketOutput,marketSource,marketPage,marketFromArgs,assertMarketSnapshot,marketNavigationUrl} from './markets.ts';
import {dashboardData,summaryFacts,type RankingReport} from './dashboard-data.ts';
import {sellerOnlyReport} from './seller-scope.ts';
import {parseRankRow} from './ranking-model.ts';
import {reportHtml} from './ranking-report.ts';
import {Script} from 'node:vm';
import {OfficialRankSource} from './ranking-source.ts';
import {imageCacheFile} from './product-details.ts';
import type {Page} from 'playwright';
function fixture(code='MY'){
 const product=parseRankRow(['1','Toy\n价格范围: RM10 ~ RM20\n商品评分: 4.9/5','$100 ~ $200','10 ~ 20','1% ~ 2%','Shop','0',''],1);
 return {schema_version:1,market:code,source:marketSource(code),data_scope:'seller_center_only',report_date:'2026-11-04',generated_at:'2026-11-04T01:00:00Z',status:'partial',failure:null,warnings:[],coverage:{official_boards_complete:true},boards:[7,30].map(days=>({period_days:days,start_date:days===7?'2026-10-27':'2026-10-04',end_date:'2026-11-02',source_timezone:'UTC',metric:'official_hot_products_order_with_gmv_ranges',products:[product],expected_count:1,complete:true,qr_binding_version:2})),category_boards:[],observations:[],cumulative_board:[],observed_delta_boards:[]} as RankingReport;
}
test('五国路径、来源与缓存目录互相隔离，保留新加坡旧入口；未知国家或路径注入拒绝',()=>{
 assert.deepEqual(MARKETS.map(m=>m.code),['SG','MY','VN','TH','PH']);
 assert.equal(new Set(MARKETS.map(m=>marketOutput(m.code).href)).size,5);
 assert.equal(new Set(MARKETS.map(m=>imageCacheFile(m.code))).size,5);
 assert.ok(marketOutput('SG').pathname.endsWith('/output/rankings/'));
 assert.equal(marketPage('MY',true),'/my/');assert.equal(marketPage('VN'),'/markets/VN/latest.html');
 for(const m of MARKETS)assert.equal(new URL(marketSource(m.code)).searchParams.get('shop_region'),m.code);
 assert.equal(marketFromArgs(['--market','ph']),'PH');assert.equal(marketFromArgs(['--market=TH']),'TH');
 assert.throws(()=>marketFromArgs(['--market']));assert.throws(()=>marketFromArgs(['--market=MY','--market=VN']));
 for(const code of ['KH','../SG','xx'])assert.throws(()=>marketInfo(code));
});
test('发布时拒绝另一国家、来源不符、失败或不完整快照，避免仅替换国家名称复制数据',()=>{
 const r=fixture();assert.doesNotThrow(()=>assertMarketSnapshot(r,'MY'));
 assert.throws(()=>assertMarketSnapshot(r,'VN'));
 assert.throws(()=>assertMarketSnapshot({...r,source:marketSource('SG')},'MY'));
 assert.throws(()=>assertMarketSnapshot({...r,failure:'incomplete'},'MY'));
 assert.throws(()=>assertMarketSnapshot({...r,boards:[r.boards[0],r.boards[0]]},'MY'));
 assert.throws(()=>assertMarketSnapshot({...r,daily_summary:{status:'ok',market:'SG',report_date:r.report_date,source_generated_at:r.generated_at}},'MY'));
 assert.equal(sellerOnlyReport(r).market,'MY');assert.equal(sellerOnlyReport(r).source,marketSource('MY'));
});
test('其他国家历史不能进入本国排行对比和AI输入，页面独立绑定国家及当地原价',()=>{
 const r=fixture(),foreign={...fixture('SG'),report_date:'2026-11-03'};
 const dashboard=dashboardData(r,[foreign]);assert.equal(dashboard.previous_date,null);assert.equal(dashboard.timeline.length,1);
 assert.ok(summaryFacts(r).scope.startsWith('马来西亚'));assert.equal(summaryFacts(r).market,'MY');
 const html=reportHtml(r,{staticSite:true});assert.ok(html.includes('马来西亚 TikTok Shop'));assert.ok(html.includes('RM10 ~ RM20'));assert.ok(html.includes('data-market="MY" selected'));
 new Script(html.match(/<script>([\s\S]*)<\/script>/)![1]!);
});
test('跨国切换保留统计周期与栏目，HTTP和两种离线目录均正确，不携带定价输入',()=>{
 assert.equal(marketNavigationUrl('TH','https://site.test/my/?purchase=100#dashboard/ai',true,'MY',30),'https://site.test/th/?period=30#dashboard/ai');
 assert.equal(marketNavigationUrl('SG','http://127.0.0.1:8765/markets/VN/latest.html',false,'VN',7),'http://127.0.0.1:8765/latest.html?period=7#listings');
 assert.equal(marketNavigationUrl('PH','file:///project/output/rankings/latest.html',false,'SG',30),'file:///project/output/rankings/markets/PH/latest.html?period=30#listings');
 assert.equal(marketNavigationUrl('SG','file:///project/output/rankings/markets/MY/latest.html',false,'MY',7),'file:///project/output/rankings/latest.html?period=7#listings');
 assert.equal(marketNavigationUrl('VN','file:///project/dist/my/index.html',true,'MY',7),'file:///project/dist/vn/index.html?period=7#listings');
});
test('后台标签关闭长类目菜单，不争抢键盘焦点或点击可能被覆盖的标题',async()=>{
 const calls:string[]=[];let expanded='true';
 const page={on:()=>{},locator:()=>({getAttribute:async()=>expanded}),getByText:(text:string)=>({dispatchEvent:async()=>calls.push('outside mousedown'),evaluate:async()=>{calls.push(text);}}),waitForFunction:async()=>{calls.push('verify closed');}} as unknown as Page;
 await new OfficialRankSource(page).closeCategoryMenu();assert.deepEqual(calls,['outside mousedown','(UTC+0)','verify closed']);
 expanded='false';calls.length=0;await new OfficialRankSource(page).closeCategoryMenu();assert.deepEqual(calls,[]);
});
test('采集中地址或所选国家改变时拒绝继续读取页面',async()=>{
 let url=marketSource('SG'),visible=true;
 const page={on:()=>{},url:()=>url,getByText:()=>({filter:()=>({first:()=>({isVisible:async()=>visible})})})} as unknown as Page;
 const source=new OfficialRankSource(page,3000,'MY');
 await assert.rejects(source.assertMarket(),/页面国家发生变化/);
 url=marketSource('MY');visible=false;await assert.rejects(source.assertMarket(),/页面国家发生变化/);
 visible=true;await assert.doesNotReject(source.assertMarket());
});
