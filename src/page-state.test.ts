import test from 'node:test';
import assert from 'node:assert/strict';
import {pageIssue} from './page-state.ts';

test('源站中文拼图验证与空表格同时出现时，必须识别为访问受限',()=>{
  assert.equal(pageIssue('TikTok 热卖商品榜\n暂无搜索结果\n请完成下列验证后继续:\n按住左边按钮拖动完成上方拼图\n网络错误')?.status,'blocked');
  assert.equal(pageIssue('按住左边按钮拖动完成上方拼图')?.status,'blocked');
});

test('正常空类目或商品名称中的拼图字样不触发验证限制',()=>{
  assert.equal(pageIssue('TikTok 热卖商品榜\n暂无搜索结果'),undefined);
  assert.equal(pageIssue('儿童拼图玩具 价格范围 S$5.90 商品评分 4.8/5'),undefined);
});
