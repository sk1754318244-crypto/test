import test from 'node:test';
import assert from 'node:assert/strict';
import {freshSnapshots,publicationDecision,deploymentUrl,shouldRetryCollection} from './automation-model.ts';
import {marketSource} from './markets.ts';

function snapshot(market:string,generated_at='2026-11-04T02:00:00Z'){
 return {schema_version:1,market,generated_at,report_date:'2026-11-04',source:marketSource(market),data_scope:'seller_center_only',failure:null,coverage:{official_boards_complete:true},boards:[7,30].map(days=>({period_days:days,complete:true,expected_count:1,products:[{}],start_date:days===7?'2026-10-28':'2026-10-05',end_date:'2026-11-03'}))};
}
test('自动发布只把本次生成且国家、日期窗口和完整性正确的快照视为新采集',()=>{
 const sg=snapshot('SG'),my=snapshot('MY','2026-11-03T02:00:00Z'),vn={...snapshot('VN'),source:marketSource('SG')},th={...snapshot('TH'),failure:'验证'},ph=snapshot('PH');
 ph.boards[0]!.complete=false;
 assert.deepEqual(freshSnapshots([sg,my,vn,th,ph],['SG','MY','VN','TH','PH'],'2026-11-04T01:00:00Z'),['SG']);
 assert.throws(()=>freshSnapshots([],['SG'],'invalid'));
});
test('全失败不得发布旧数据冒充更新；部分失败保留其他国家而允许发布成功的新快照',()=>{
 assert.equal(publicationDecision(1,[],['SG','MY'],true).publish,false);
 assert.deepEqual(publicationDecision(1,['MY'],['SG','MY'],true),{publish:true,partial:true,reason:'部分任务未完成；有效的新快照可发布，其他国家保留上次结果。'});
 assert.equal(publicationDecision(0,['SG'],['SG'],true).partial,false);
 assert.equal(publicationDecision(2,['SG'],['SG'],true).partial,true);
 assert.equal(publicationDecision(0,['SG'],['SG'],false).publish,false);
});
test('部署回执必须包含当前项目的部署域名，不能将其他站点或错误文字算作成功',()=>{
 assert.equal(deploymentUrl('Success! https://abc123.yuanqing888.pages.dev','yuanqing888'),'https://abc123.yuanqing888.pages.dev');
 assert.equal(deploymentUrl('https://abc123.yuan-qing.pages.dev','yuanqing888'),undefined);
 assert.equal(deploymentUrl('Upload failed https://yuanqing888.pages.dev','yuanqing888'),undefined);
});
test('仅为临时加载故障重试，不重复请求登录、验证或限流页面',()=>{
 assert.equal(shouldRetryCollection(1,'page.goto: Timeout 45000ms exceeded.'),true);
 assert.equal(shouldRetryCollection(1,'热卖榜没有在 30 秒内稳定加载'),true);
 for(const error of ['检测到验证或访问限制','请登录后重试','HTTP 429 timeout','verify to continue','CAPTCHA timeout','没有可用的榜单'])assert.equal(shouldRetryCollection(1,error),false);
 assert.equal(shouldRetryCollection(2,'timeout'),false);
});
