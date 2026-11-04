import { readFileSync } from "node:fs";
import { treemap } from "./dashboard-layout.ts";
import { calculatePricing, migratePricingDiscount,migratePricingTemplate } from "./pricing-model.ts";
import { pricingPanel } from "./pricing-panel.ts";
import { quoteFreight } from "./freight-model.ts";
import {MARKETS,marketInfo,marketPage,marketNavigationUrl} from './markets.ts';

// 远擎设计系统：浅紫底 #F4F3FC、白色内容区、深紫 #443EAA、浅紫 #9391D9、文字 #2E2E40。
// 苹方/Noto Sans SC，正文14px、标题26/18px；外边距32px、面板内边距24px、面板圆角24px、控件圆角10px。
// 用户原始 SVG 顶部背景与栏目图标嵌入 HTML；共享固定品牌页头和等宽导航，不新增外观切换。
// 大盘通过概览/类目分布/AI总结页签展示；树图用同色系深浅区分类目，不编码额外指标。
// 离线单文件：样式、交互、数据均嵌入；无 CDN，无浏览器内 AI 密钥。
export function reportHtml(report: unknown, options: { staticSite?: boolean; pricingReference?: unknown } = {}): string {
  const market=marketInfo((report as {market?:string})?.market || 'SG');
  const marketData=JSON.stringify({...market,source:`https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region=${market.code}`});
  const marketOptions=MARKETS.map(m=>`<option value="${marketPage(m.code,options.staticSite)}" data-market="${m.code}" ${m.code===market.code?'selected':''}>${m.name} · ${m.code}</option>`).join('');
  const sellerOnly=(report as {data_scope?:string})?.data_scope==="seller_center_only";
  const data = JSON.stringify(report).replaceAll("<", "\\u003c");
  const css = ["dashboard.css","pricing.css"].map(file=>readFileSync(new URL(file,import.meta.url),"utf8")).join("\n");
  const script = ["product-tooltip.js","product-modal.js","dashboard-client.js","pricing-client.js"].map(file=>readFileSync(new URL(file,import.meta.url),"utf8")).join("\n");
  const config=JSON.parse(readFileSync(new URL("../ranking.config.json",import.meta.url),"utf8"));
  const schedule=JSON.stringify({hour:config.dailyHour,minute:config.dailyMinute,timeZone:config.timeZone}).replaceAll("<","\\u003c");
  const readReference=(path:string)=>{try{return JSON.parse(readFileSync(new URL(path,import.meta.url),"utf8"));}catch{return null;}};
  const pricingData=JSON.stringify({markets:MARKETS,taxes:readReference('../data/tax-policies.json'),reference:options.pricingReference ?? readReference("../output/rankings/pricing-reference.json"),freights:Object.fromEntries(MARKETS.map(m=>[m.code,readReference(`../data/${m.slug}-freight-rate.json`)]))}).replaceAll("<","\\u003c");
  const updateNote=options.staticSite?"线上展示已发布的数据快照；本机更新后需重新发布。":config.dailyHour===7 && config.dailyMinute===30?"每天早上七点半刷新数据（北京时间）":`北京时间每天 ${String(config.dailyHour).padStart(2,"0")}:${String(config.dailyMinute).padStart(2,"0")} 开始刷新数据`;
  const brandAsset=(file:string)=>`data:image/svg+xml;base64,${readFileSync(new URL(`../assets/brand/${file}.svg`,import.meta.url)).toString("base64")}`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>远擎电商数据管理 · 商品榜单</title><style>${css}</style></head>
<body data-section="listings"><div class="app"><main>
<header class="brand-header" style="background-image:url('${brandAsset("header")}')"><h1 id="page-title" tabindex="-1">远擎电商数据管理</h1><p id="meta"></p><div class="account-tools" id="account-tools" hidden><span id="account-name"></span><button type="button" class="quiet" id="logout-button">退出登录</button></div></header>
<nav class="section-nav" aria-label="主要栏目">
  <a href="#listings" data-section="listings" aria-current="page"><img class="section-icon" src="${brandAsset("rankings")}" width="48" height="48" alt="" aria-hidden="true"><span class="nav-copy"><strong>商品榜单</strong><span>每日选品与商品明细</span></span></a>
  <a href="#dashboard" data-section="dashboard"><img class="section-icon" src="${brandAsset("dashboard")}" width="48" height="48" alt="" aria-hidden="true"><span class="nav-copy"><strong>数据大盘</strong><span>类目分布与 AI 每日总结</span></span></a>
  <a href="#pricing" data-section="pricing"><img class="section-icon" src="${brandAsset("calculator")}" width="48" height="48" alt="" aria-hidden="true"><span class="nav-copy"><strong>定价计算器</strong><span>成本、利润与售价试算</span></span></a>
</nav>
<div class="market-switcher"><label for="market-select">国家 / 地区</label><select id="market-select" aria-label="选择国家或地区">${marketOptions}</select><span id="market-note" class="muted">各国榜单独立统计，价格保留源站当地币种。</span></div>
<div id="freshness" class="notice" role="status"></div>
<div class="toolbar" id="overview">
  <div class="periods" aria-label="统计周期"><button data-period="7" class="active">近 7 天</button><button data-period="30">近 30 天</button></div>
  <span id="window"></span>
</div>
<section class="panel" id="dashboard-panel" aria-label="数据大盘" hidden>
  <div class="section-head"><h2>数据概览与分析</h2><button id="download-summary" class="quiet">下载每日总结</button></div>
  <nav id="dashboard-tabs" class="view-tabs" role="tablist" aria-label="数据大盘页签">
    <button id="dashboard-tab-overview" role="tab" data-dashboard-tab="overview" aria-controls="dashboard-overview" aria-selected="true">概览</button>
    <button id="dashboard-tab-categories" role="tab" data-dashboard-tab="categories" aria-controls="categories" aria-selected="false" tabindex="-1">类目分布</button>
    <button id="dashboard-tab-ai" role="tab" data-dashboard-tab="ai" aria-controls="daily-analysis" aria-selected="false" tabindex="-1">AI 总结</button>
  </nav>
  <div id="dashboard-overview" role="tabpanel" aria-labelledby="dashboard-tab-overview">
    <div class="stats" id="stats"></div>
    <section class="evidence dashboard-content">
      <div class="section-head"><h2>数据快照摘要</h2></div><div id="facts"></div>
      <div class="trend-head"><h3>样本 GMV 区间快照</h3><span class="muted">最近 14 个有效采集日</span></div>
      <div id="trend"></div><p class="fine">每个点代表当日采到的滚动窗口样本区间，并非当日成交额；相邻窗口重叠。</p>
    </section>
  </div>
  <section class="tree-panel dashboard-content" id="categories" role="tabpanel" aria-labelledby="dashboard-tab-categories" hidden>
    <div class="section-head"><h2>类目销售分布</h2><label>矩形面积 <select id="metric"><option value="gmv">样本 GMV 下界</option><option value="count">上榜商品数</option></select></label></div>
    <p id="tree-note" class="muted"></p><div id="treemap" class="treemap" aria-label="类目矩形树图"></div>
    <div class="selection"><span id="selection">点击类目，前往商品榜单查看对应商品</span><button id="clear-category" class="quiet">清除类目筛选</button></div>
  </section>
  <section class="dashboard-content" id="daily-analysis" role="tabpanel" aria-labelledby="dashboard-tab-ai" hidden>
    <div class="section-head"><h2>AI 每日分析</h2><span id="ai-status" class="badge"></span></div>
    <p id="ai-meta" class="muted"></p><div id="ai-summary" class="ai-summary"></div>
    ${options.staticSite?"<p class=\"fine\">本页展示随数据发布的 AI 总结，新的总结需在本机生成后重新发布。</p>":`<details><summary>重新生成总结</summary><p>在项目终端运行下方命令，完成后刷新页面。只分析当前国家已有数据，不重新采集。</p><code>npm run dashboard -- --market=${market.code} --force-ai</code><p>本机 Ollama 需保持运行；每日采集结束后也会自动生成。</p></details>`}
    <p class="fine">AI 文本可能出错，请以原始数据为准。建议不代表利润或销量预测。</p>
  </section>
</section>
<section class="panel products-panel" id="products" aria-label="商品榜单">
  <div class="section-head"><h2>商品与类目榜单</h2><button id="download-csv" class="quiet">导出当前表格 CSV</button></div>
  <nav id="views" class="view-tabs"><button data-view="official" class="active">${sellerOnly?"卖家中心热卖榜":"官方热卖榜"}</button><button data-view="cumulative" ${sellerOnly?"hidden":""}>累计已售</button><button data-view="delta" ${sellerOnly?"hidden":""}>观测增量</button><button data-view="categories">类目排行</button></nav>
  <div class="search-row"><input id="query" aria-label="筛选商品、店铺或类目" placeholder="搜索商品、店铺或类目"><span id="row-count" class="muted"></span><button id="clear-list-category" class="quiet" hidden>清除类目筛选</button></div>
  <p id="table-note" class="muted"></p><div class="table-wrap"><table><thead id="table-head"></thead><tbody id="table-body"></tbody></table></div>
  <div id="empty" hidden>没有匹配数据。可调整筛选；观测增量需要对应 7/30 天前的历史基线。</div>
</section>
${pricingPanel(String(config.dailyHour).padStart(2,"0")+":"+String(config.dailyMinute).padStart(2,"0"),options.staticSite,market.code)}
<details class="quality"><summary>数据范围与采集质量</summary><div id="quality"></div><p>榜单保留源站排名；GMV 只保留上下界，不估算中点或销量。类目统计仅覆盖上榜样本，不是全站市场份额。${sellerOnly?"数据仅来自指定卖家中心页面；此页未提供累计销量和期间销量，不从商城详情补充。":"累计已售与观测增量只覆盖可读取的候选商品。"}未知值不等于零。统计窗口以 UTC 为准，采集日以北京时间为准。</p></details>
<footer><div><p>远擎电商数据管理 · ${market.name} TikTok Shop · 数据仅供参考</p><p>${updateNote}</p></div><span id="footer-date"></span></footer>
</main></div>
<dialog id="product-detail" class="product-detail" aria-labelledby="product-detail-title">
  <div class="product-detail-toolbar"><span class="badge">商品详情 · ${market.name}</span><button type="button" id="product-detail-close" class="quiet" autofocus aria-label="关闭商品详情">关闭 <span aria-hidden="true">×</span></button></div>
  <div id="product-detail-content"></div>
</dialog>
<script>const staticSite=${!!options.staticSite};const currentMarket=${marketData};const marketNavigationUrl=${marketNavigationUrl.toString()};const report=${data};const dailySchedule=${schedule};const treemap=${treemap.toString()};const calculatePricing=${calculatePricing.toString()};const quoteFreight=${quoteFreight.toString()};const migratePricingDiscount=${migratePricingDiscount.toString()};const migratePricingTemplate=${migratePricingTemplate.toString()};const pricingData=${pricingData};\n${script}</script></body></html>`;
}
