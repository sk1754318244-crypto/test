import test from 'node:test';
import assert from 'node:assert/strict';
import {beijingTimestamp,needsPublishedReload,publicationManifest,reportRefreshVersion} from './publication-model.ts';

const snapshot={market:'TH',report_date:'2026-11-04',generated_at:'2026-11-04T08:42:44.000Z',daily_summary:{status:'ok',generated_at:'2026-11-04T08:45:00Z',input_hash:'same-data'}};
test('发布保留真实采集完成时间，构建时间不能冒充采集时间',()=>{
 const copy=structuredClone(snapshot),m=publicationManifest(copy,'build-1','2026-11-05T00:00:00Z');
 assert.deepEqual(copy,snapshot);assert.equal(m.source_generated_at,snapshot.generated_at);
 assert.equal(m.built_at,'2026-11-05T00:00:00Z');assert.equal(m.version,reportRefreshVersion(snapshot));
 assert.match(beijingTimestamp(m.source_generated_at),/2026\/11\/04 16:42:44/);
 assert.match(beijingTimestamp('2026-11-04T16:00:00Z'),/2026\/11\/05 00:00:00/);
});
test('相同内容重新构建不刷新，已打开国家的内容变化才刷新',()=>{
 const current='a'.repeat(64);
 const m={...publicationManifest(snapshot,'build-2','2026-11-04T09:00:00Z'),content_id:current};
 assert.equal(needsPublishedReload(snapshot,current,m),false);
 assert.equal(needsPublishedReload(snapshot,current,{...m,content_id:'b'.repeat(64)}),true);
 assert.equal(needsPublishedReload(snapshot,current,{...m,content_id:'broken'}),false);
});
test('错误国家和损坏的版本数据不能触发跨国刷新，非法采集时间不能发布',()=>{
 const manifest={...publicationManifest(snapshot,'build-1','2026-11-04T09:00:00Z'),content_id:'b'.repeat(64)};
 for(const bad of [null,{}, {...manifest,market:'SG'},{...manifest,source_generated_at:'invalid'},{...manifest,schema_version:2}])assert.equal(needsPublishedReload(snapshot,'build-0',bad),false);
 assert.throws(()=>publicationManifest({...snapshot,generated_at:'invalid'},'build-1','2026-11-04T09:00:00Z'));
 assert.equal(beijingTimestamp('invalid'),'时间未知');
});
