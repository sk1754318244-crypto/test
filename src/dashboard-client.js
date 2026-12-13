/* 浏览器端只渲染嵌入的数据，不连接商家账户或 AI 服务。 */
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = x => x == null ? '未完整读取' : Number(x).toLocaleString('zh-CN',{maximumFractionDigits:2});
const money = x => x == null ? '未知' : x >= 10000 ? (x/10000).toFixed(2)+'万' : num(x);
const range = (low,high) => low == null || high == null ? '区间未完整读取' : '$'+money(low)+'–'+money(high);
const sellerOnly=report.data_scope==='seller_center_only';
const sellerSourceUrl=currentMarket.source;
const mobileRail=matchMedia('(max-width: 900px)');
function setRail(open) {
  const mobile=mobileRail.matches;
  document.body.classList.toggle('compact',!mobile && !open);
  document.body.classList.toggle('drawer',mobile && open);
  $('rail-toggle').setAttribute('aria-expanded',String(open));
  $('rail').inert=mobile && !open;
  if(mobile && open)$('rail').querySelector('a[aria-current]')?.focus();
  document.querySelector('main').inert=mobile && open;
  document.querySelector('.topbar').inert=mobile && open;
}
function initRail(){
  let expanded=true;
  try{expanded=localStorage.getItem('yq-rail')!=='compact';}catch{}
  setRail(!mobileRail.matches && expanded);
}
$('rail-toggle').addEventListener('click',()=>{
  const open=$('rail-toggle').getAttribute('aria-expanded')!=='true';
  setRail(open);
  if(!mobileRail.matches)try{localStorage.setItem('yq-rail',open?'open':'compact');}catch{}
});
$('shade').addEventListener('click',()=>{setRail(false);$('rail-toggle').focus();});
$('rail').addEventListener('click',e=>{if(mobileRail.matches && e.target.closest('a'))setRail(false);});
document.addEventListener('keydown',e=>{if(e.key==='Escape' && document.body.classList.contains('drawer'))$('shade').click();});
mobileRail.addEventListener('change',initRail);
const marketSelect=$('market-select');
const togglePressed=(selector,predicate)=>document.querySelectorAll(selector).forEach(el=>{const active=predicate(el);el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));});
const boardSlotCache=new WeakMap();
function boardSlots(b){
  if(!b)return null;
  let slots=boardSlotCache.get(b);
  if(!slots){slots=new Map();(b.products||[]).forEach((p,idx)=>slots.set(p,idx));boardSlotCache.set(b,slots);}
  return slots;
}
function syncMarketSelection(){const option=[...marketSelect.options].find(o=>o.dataset.market===currentMarket.code);if(option)marketSelect.value=option.value;togglePressed('[data-market-chip]',btn=>btn.dataset.marketChip===currentMarket.code);}
syncMarketSelection();addEventListener('pageshow',syncMarketSelection);
marketSelect.addEventListener('change',event=>{location.assign(marketNavigationUrl(event.target.selectedOptions[0].dataset.market,location.href,staticSite,currentMarket.code,period));});
document.querySelectorAll('[data-market-chip]').forEach(btn=>btn.addEventListener('click',()=>{if(btn.dataset.marketChip!==currentMarket.code)location.assign(marketNavigationUrl(btn.dataset.marketChip,location.href,staticSite,currentMarket.code,period));}));
// 登录凭据只在服务端校验，浏览器只读取当前会话账号。
if(['http:','https:'].includes(location.protocol)){
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
  $('logout-button').addEventListener('click',async()=>{
    $('logout-button').disabled=true;
    try{const response=await fetch('/api/auth/logout',{method:'POST',signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error();location.replace('/login');}
    catch{$('logout-button').textContent='退出失败，点击重试';$('logout-button').disabled=false;}
  });
}
const deferredAssets=typeof lazyAssets==='undefined'?null:lazyAssets;
let wantedPeriod=new URLSearchParams(location.search).get('period')==='30'?30:7;
let period=deferredAssets?7:wantedPeriod, view = 'official', selectedCategory = '', section = 'listings', dashboardView = 'overview', factText = '', liveRefreshState = null, tableHeaders = [], tableRows = [], tableLinks = [];
initRail();
const pageSize=20;
let tablePage=0, displayedProducts=[];
let filterRating=0, filterCtr=0, sortBy='rank', sortDir='asc';
let displayMode=typeof innerWidth==='number'&&innerWidth<=760?'cards':'table';
let userChoseDisplayMode=false;
function jumpToPricingForProduct(product) {
  if(!product)return;
  const payload={market:currentMarket.code,product};
  if(typeof window!=='undefined')window.__pendingPricingProduct=payload;
  if(productDetailDialog.open)productDetailDialog.close();
  if(location.hash==='pricing'||location.hash==='#pricing'){
    if(typeof window!=='undefined'&&typeof window.__applyPricingProductRef==='function'){
      window.__pendingPricingProduct=null;
      window.__applyPricingProductRef(payload);
    }
  }else{
    location.hash='pricing';
  }
}
// Hash 栏目支持离线打开、浏览器前进/后退和直接链接；不从上次访问记录抢占首页。
function sectionFromHash() { const root=location.hash.slice(1).split('/')[0];return root==='pricing'?'pricing':['dashboard','overview','categories','daily-analysis'].includes(root)?'dashboard':'listings'; }
function dashboardViewFromHash() {
  const hash=location.hash.slice(1);
  if (hash==='categories' || hash==='dashboard/categories') return 'categories';
  if (hash==='daily-analysis' || hash==='dashboard/ai') return 'ai';
  return 'overview';
}
function renderSection(event) {
  const previousSection=section;
  section=sectionFromHash();
  dashboardView=dashboardViewFromHash();
  const isDashboard=section==='dashboard';
  $('market-select').disabled=section==='pricing';
  document.querySelectorAll('[data-market-chip]').forEach(b=>{b.disabled=section==='pricing';});
  $('market-note').textContent=section==='pricing'?'定价站点在计算器内选择；切换定价站点会清空当前输入。':'各国榜单独立统计，价格保留源站当地币种。';
  document.body.dataset.section=section;
  $('dashboard-panel').hidden=!isDashboard;
  $('products').hidden=section!=='listings';
  $('pricing-panel').hidden=section!=='pricing';
  $('overview').inert=section==='pricing';
  $('download-summary').hidden=!isDashboard;
  $('dashboard-overview').hidden=dashboardView!=='overview';
  $('categories').hidden=dashboardView!=='categories';
  $('daily-analysis').hidden=dashboardView!=='ai';
  document.querySelectorAll('[data-dashboard-tab]').forEach(button=>{
    const selected=button.dataset.dashboardTab===dashboardView;
    button.setAttribute('aria-selected',String(selected));button.classList.toggle('active',selected);button.tabIndex=selected?0:-1;
  });
  $('page-title').textContent=section==='pricing'?'定价计算器':isDashboard?'数据大盘':'商品榜单';
  document.title='远擎电商数据管理 · '+currentMarket.name+' · '+(section==='pricing'?'定价计算器':isDashboard?'数据大盘':'商品榜单');
  document.querySelectorAll('a[data-section]').forEach(a=>{if(a.dataset.section===(isDashboard && dashboardView!=='overview'?'dashboard/'+dashboardView:section))a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  render();
  if(section!=='pricing' && wantedPeriod!==period)selectPeriod(wantedPeriod);
  if($('board-load-status'))$('board-load-status').hidden=section==='pricing' || !$('board-load-status').textContent;
  if(section!=='pricing' && $('pricing-load-status'))$('pricing-load-status').hidden=true;
  if (event && section!==previousSection) $('page-title').focus({preventScroll:true});
  if(event && updateAvailable)requestReportReload();
}
window.addEventListener('hashchange',renderSection);
function safeProductUrl(value) {
  try { const u=new URL(value); return u.protocol==='https:' && !u.username && !u.password && ((u.hostname==='shop.tiktok.com' && /^\/sg\/pdp\/(?:[^/]+\/)?\d+\/?$/.test(u.pathname)) || (['www.tiktok.com','tiktok.com'].includes(u.hostname) && /^\/view\/product\/\d+\/?$/.test(u.pathname))) ? u.href : ''; } catch { return ''; }
}
function board() { return report.boards.find(b => b.period_days === period); }
async function fetchPageData(url) {
  const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(12000)});
  if(response.status===401 || response.redirected && new URL(response.url).pathname==='/login'){location.replace('/login');throw new Error('请先登录');}
  if(!response.ok)throw new Error('资料未加载');
  return response.json();
}
let loadingBoard=null,selectionRequest=0;
function loadComparisonBoard(){
  if(!deferredAssets || report.boards.some(b=>b.period_days===30))return Promise.resolve();
  if(!loadingBoard)loadingBoard=fetchPageData(deferredAssets.board30).then(data=>{
    const b=data.board;
    if(data.market!==report.market || data.generated_at!==report.generated_at || b?.period_days!==30 || !b.complete || !Array.isArray(b.products) || b.products.length!==b.expected_count)throw new Error('榜单版本不匹配');
    report.boards.push(b);
  }).finally(()=>{loadingBoard=null;});
  return loadingBoard;
}
function boardStatus(text) {
  const label=$('board-load-status');
  if(label){label.textContent=text;label.hidden=!text || section==='pricing';}
}
async function selectPeriod(days) {
  const request=++selectionRequest;
  wantedPeriod=days;
  if(days===30 && deferredAssets && !report.boards.some(b=>b.period_days===30)){
    boardStatus('正在加载近 30 天榜单…');
    try{await loadComparisonBoard();}
    catch{if(request===selectionRequest)boardStatus('近 30 天榜单加载失败，请再次点击近 30 天重试。');return;}
  }
  if(request!==selectionRequest)return;
  boardStatus('');period=days;selectedCategory='';tablePage=0;render();
}
function categories() { return report.category_boards.find(b => b.period_days === period); }
function analytics() { return report.dashboard?.periods.find(p => p.days === period); }
function localDay() { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
function freshness() {
  const messages=freshnessMessages(report,localDay(),liveRefreshState);
  $('status-detail').textContent=messages.join(' ');
  $('freshness').textContent=messages.map(text=>text.includes('尚非今日')?'当前为 '+report.report_date+' 快照':text.includes('最近一次采集未完成')?'最近一次采集未完成':text.includes('缺失字段')?'部分字段缺失，详见采集质量':text).join(' · ');
}
$('meta').textContent = '数据采集日 '+report.report_date+' · 数据采集完成于 '+(typeof beijingTimestamp==='function'?beijingTimestamp(report.generated_at):new Date(report.generated_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}))+'（北京时间）';
$('footer-date').textContent = '数据日期 '+report.report_date;
const refreshLabel=document.createElement('p');refreshLabel.id='refresh-state';refreshLabel.className='muted';refreshLabel.setAttribute('role','status');$('meta').after(refreshLabel);
const schedule=typeof dailySchedule==='undefined'?{hour:7,minute:30}:dailySchedule;
const scheduleLabel=(staticSite?'自动更新：每天北京时间 ':'自动任务：每天北京时间 ')+String(schedule.hour).padStart(2,'0')+':'+String(schedule.minute).padStart(2,'0')+' 开始并行采集各国榜单，排队生成对应的 AI 总结后自动上传网页。';
refreshLabel.textContent=scheduleLabel;
if (sellerOnly) {
  const label=document.createElement('p');label.id='source-label';label.className='muted';
  label.textContent='数据来源：'+currentMarket.name+'卖家中心 · TikTok 热卖商品榜';refreshLabel.after(label);
}
let checkingRefresh=false, reloadTimer=null, updateAvailable=false;
function pricingPreventsReload() { return section==='pricing' || document.body.dataset.pricingEditing==='true'; }
function requestReportReload() {
  updateAvailable=true;
  $('update-alert').hidden=false;
  $('update-alert').textContent=pricingPreventsReload()?'检测到更新，已暂停自动刷新以保留定价输入。':'正在加载最新数据…';
  if(pricingPreventsReload()){
    refreshLabel.textContent=scheduleLabel+' 检测到新榜单或总结；为保留定价输入，已暂停自动重载。手动刷新会清空输入并加载新数据。';
    return;
  }
  if(reloadTimer!==null)return;
  refreshLabel.textContent='检测到更新，正在加载最新数据及对应的 AI 状态…';
  reloadTimer=setTimeout(()=>{
    reloadTimer=null;
    // 倒计时期间也可能进入计算器，执行前再次确认，避免刷新竞态丢失输入。
    if(pricingPreventsReload()){requestReportReload();return;}
    location.reload();
  },700);
}
async function checkRefresh() {
  if (checkingRefresh || document.hidden || !['http:','https:'].includes(location.protocol)) return;
  checkingRefresh=true;
  try {
    const trackReport=staticSite || location.pathname==='/' || location.pathname.endsWith('/latest.html');
    const response=await fetch('/api/auth/session'+(trackReport?'?market='+currentMarket.code:''),{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(response.status===401){location.replace('/login');return;}
    if(!response.ok)throw new Error();
    const {username,role,state,version}=await response.json();
    if(typeof username!=='string')return;
    $('account-name').textContent=role==='admin'?'管理员 · '+username:username;
    $('account-tools').hidden=false;
    if(!trackReport)return;
    if(state) {
      liveRefreshState=state;freshness();
      const phases={collecting:'正在采集',analyzing:'新数据已刷新，AI 正在分析',complete:'数据与对应总结已更新',partial:'已更新，部分数据或总结待完成',failed:'采集未完成，保留上次有效结果'};
      const stale=['collecting','analyzing'].includes(state.phase) && Date.now()-Date.parse(state.updated_at)>2*60*60*1000;
      refreshLabel.textContent=scheduleLabel+' '+(state.report_date || '')+'：'+(stale?'上次任务尚未完成，请检查日志':phases[state.phase] || '等待下一次任务')+'。'+(state.step || '');
    }
    if(version && needsPublishedReload(report,document.body.dataset.contentVersion,version))requestReportReload();
  } catch { refreshLabel.textContent=scheduleLabel+' 暂时无法检查更新，将在下一分钟重试。'; }
  finally {checkingRefresh=false;}
}
function drawStats() {
  const b=board(), c=categories(), ok=report.observations.filter(p => p.status==='ok' && p.count != null).length;
  const estimate=marketEstimates[period];
  const estimateMoney=n=>n>=1e8?(n/1e8).toFixed(1)+'亿':(n/1e4).toFixed(0)+'万';
  const estimateValue=estimate?.status==='estimated'?'≈ $'+estimateMoney(estimate.low)+'–'+estimateMoney(estimate.high):'暂无可靠估算';
  const estimateCaption=estimate?.status==='estimated'?'历史日均折算 · USD · 非近期实测':estimate?.reason || '待补充公开报告基准';
  const basis=estimate?.status==='estimated'?'<p>'+esc(estimate.source.publisher)+' · 发布于 '+esc(estimate.source.published_at)+'</p><p>'+esc(estimate.periods.map(p=>p.label+'：$'+estimateMoney(p.total_usd)).join('；'))+'</p><p>'+esc(estimate.reason)+'</p><p>所选 '+esc(period)+' 天为折算长度，不代表所选日期内的成交实测；未校正增长、季节性与促销，不是统计置信区间。</p><p><a href="'+esc(estimate.source.url)+'" target="_blank" rel="noopener noreferrer">研究机构原文</a> · <a href="'+esc(estimate.source.chart_url)+'" target="_blank" rel="noopener noreferrer">第 '+esc(estimate.source.chart_page)+' 页原图</a></p><p>来源核验：'+esc(beijingTimestamp(estimate.verified_at))+(estimate.check_status!=='verified'?'；'+esc(estimate.check_error || '沿用原报告基准'):'')+'。数据仅供参考。</p>':'';
  const fourth=sellerOnly?['上榜店铺数',num(new Set((b?.products || []).map(p=>p.shop).filter(Boolean)).size),'仅统计当前 '+period+' 天上榜样本']:['累计已售读取',num(ok)+' / '+num(report.observations.length),'两个窗口的去重候选 · 非期间销量'];
  const cards = [ ['上榜商品',num(b?.products.length || 0),'近 '+period+' 天 · 源站热卖排名'], ['全市场 GMV 估算区间',estimateValue,estimateCaption], ['已识别一级类目',num(c?.categories.length || 0),'归类 '+(c?.classified_count || 0)+' 件 / 未归类 '+(c?.unclassified_count || 0)+' 件'], fourth ];
  $('stats').innerHTML=cards.map(([label,value,caption],index)=>'<div class="stat"'+(index===1?' id="market-gmv-stat"':'')+'><div class="stat-label">'+esc(label)+'</div><div class="stat-value">'+esc(value)+'</div><div class="stat-caption">'+esc(caption)+'</div>'+(index===1&&basis?'<button type="button" id="market-gmv-trigger" class="market-estimate-trigger" aria-controls="market-gmv-basis" aria-expanded="false">估算依据与来源</button>':'')+'</div>').join('');
  const explanation=$('market-gmv-basis');explanation.innerHTML=basis;explanation.hidden=true;
  $('market-gmv-trigger')?.addEventListener('click',()=>{explanation.hidden=!explanation.hidden;$('market-gmv-trigger').setAttribute('aria-expanded',String(!explanation.hidden));});
}
function drawTree() {
  if (section!=='dashboard' || dashboardView!=='categories') return;
  $('selection').textContent=selectedCategory?'已选择：'+selectedCategory+' · 点击类目可前往商品榜单':'点击类目，前往商品榜单查看对应商品';
  const b=board(), c=categories(), byCount=$('metric').value==='count';
  const groups=(c?.categories || []).map(g=>({...g,key:g.category,value:byCount?g.listed_products:g.gmv_low_sum}));
  if (byCount && c?.unclassified_count) groups.push({key:'未归类',category:'未归类',value:c.unclassified_count,listed_products:c.unclassified_count,gmv_low_sum:null,gmv_high_sum:null});
  const valid=groups.filter(g=>g.value != null && g.value>0), total=valid.reduce((s,g)=>s+g.value,0), missing=groups.length-valid.length;
  $('tree-note').textContent=byCount ? '面积及占比＝当前 Top'+(b?.products.length || 0)+' 样本中的上榜商品数，含未归类；不是全站市场份额。' : '面积及占比＝已归类样本 GMV 下界之和的贡献；金额显示源站 $ 区间，不是实际销售额或市场份额。未归类 '+(c?.unclassified_count || 0)+' 件，另有 '+missing+' 个类目缺少正数下界，未绘入金额树图。';
  $('tree-note').textContent+='色深仅用于区分类目。';
  const container=$('treemap');
  container.classList.toggle('is-empty',!valid.length);
  const rect=container.getBoundingClientRect();
  container.replaceChildren();
  if (!valid.length) { container.textContent='当前没有可绘制的类目数据，请切换面积指标或完成类别采集。'; return; }
  const map=new Map(valid.map(g=>[g.key,g]));
  const palette=['#1d1d1f','#3a3a3c','#525256','#6e6e73','#2c2c2e','#86868b'];
  for (const r of treemap(valid,rect.width,rect.height)) {
    const g=map.get(r.key), tile=document.createElement('button');
    tile.className='tile'+(selectedCategory===g.category?' selected':'')+(r.width<155 || r.height<100?' compact':'')+(r.width<55 || r.height<45?' tiny':'');
    tile.style.left=r.x+'px';tile.style.top=r.y+'px';tile.style.width=r.width+'px';tile.style.height=r.height+'px';
    const colorKey=Array.from(g.category).reduce((hash,char)=>(hash*31+char.codePointAt(0))>>>0,0);
    tile.style.backgroundColor=palette[colorKey%palette.length];
    const share=(g.value/total*100).toFixed(1)+'%';
    const details=g.category+' · '+g.listed_products+' 件 · '+range(g.gmv_low_sum,g.gmv_high_sum)+' · '+(byCount?'商品数占比 ':'下界贡献 ')+share;
    tile.title=details;tile.setAttribute('aria-label',details);tile.setAttribute('aria-pressed',String(selectedCategory===g.category));
    tile.innerHTML='<span class="tile-name">'+esc(g.category)+'</span><span class="tile-value">'+esc(byCount?g.listed_products+' 件':range(g.gmv_low_sum,g.gmv_high_sum))+'</span><span class="tile-share">'+esc(share)+(byCount?'':' 下界贡献')+'</span>';
    tile.addEventListener('click',()=>{selectedCategory=g.category;view='official';tablePage=0;$('query').value='';location.hash='listings';});
    container.appendChild(tile);
  }
}
function drawFacts() {
  const b=board(), c=categories(), changes=analytics()?.changes;
  const leaders=[...(c?.categories || [])].sort((a,b)=>b.listed_products-a.listed_products).slice(0,3);
  const total=b?.products.length || 0, topCount=leaders.reduce((s,g)=>s+g.listed_products,0);
  const facts=[ ['样本类目集中度',leaders.length?leaders.map(g=>g.category+' '+g.listed_products+' 件').join('；')+'。前三类合计 '+topCount+'/'+total+' 件（'+(total?topCount/total*100:0).toFixed(1)+'%）。':'没有可用类别数据。'],
    ['榜单变化',changes?.available?'对比 '+report.dashboard.previous_date+' 有效快照：新匹配上榜 '+changes.added+' 件，退出 '+changes.removed+' 件，可比 '+changes.comparable+' 件。'+(changes.movers[0]?(changes.movers[0].change>0?'已记录升位：':'已记录降位：')+changes.movers[0].name+'，'+changes.movers[0].from+' → '+changes.movers[0].to+'。':''):(changes?.reason || '没有可比历史快照。')],
    sellerOnly?['数据来源与可用字段','仅使用指定卖家中心榜单的 GMV、点击次数、点击率、价格、评分、店铺及类目筛选归属。此页未提供累计已售及期间销量字段。']:['观测销量基线',[7,30].map(d=>d+' 天可比商品 '+(report.observed_delta_boards.find(p=>p.period_days===d)?.products.length || 0)+' 件').join('；')+'。缺少基线不计算区间销量。'] ];
  factText=facts.map(([title,text])=>title+'\n'+text).join('\n\n');
  $('facts').innerHTML=facts.map(([title,text])=>'<div class="fact"><b>'+esc(title)+'</b><p>'+esc(text)+'</p></div>').join('');
  const points=(report.dashboard?.timeline || []).map(p=>({date:p.date,...p.periods.find(w=>w.days===period)}));
  const usable=points.filter(p=>p.low != null && p.high != null), max=Math.max(1,...usable.map(p=>p.high));
  $('trend').innerHTML=(points.length<2?'<p class="trend-empty">目前仅 '+points.length+' 个有效采集日；积累更多快照后可比较。</p>':'')+points.map(p=>'<div class="trend-item" title="'+esc(p.date+' · '+p.start_date+' 至 '+p.end_date+' · '+range(p.low,p.high))+'"><span>'+esc(p.date.slice(5))+'</span><div class="trend-track">'+(p.low==null?'':'<span class="trend-range" style="left:'+(p.low/max*100)+'%;width:'+Math.max(.5,(p.high-p.low)/max*100)+'%"></span>')+'</div><span class="trend-value">'+esc(range(p.low,p.high))+'</span></div>').join('');
}
function drawAI() {
  const s=report.daily_summary;
  const matches=(!s?.market || s.market===report.market) && (!s?.report_date || s.report_date===report.report_date) && (!s?.source_generated_at || s.source_generated_at===report.generated_at);
  $('ai-status').textContent=!matches?'总结与快照不匹配':s?.status==='deferred'?'待补读后生成':s?.status==='pending'?'正在生成':s?.status==='ok'?'本机 DeepSeek 已生成':s?.status==='disabled'?'已关闭':'暂未生成';
  $('ai-meta').textContent=s?.status==='ok'?'分析 '+report.report_date+' 数据 · '+s.model+' · '+new Date(s.generated_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 生成':'基于当前有效快照；概览页提供可核对的统计摘要。';
  const deferred=report.data_scope==='seller_center_only'?'本次总榜已保存，AI 日报待生成。':'本批详情已保存。当前为人工分批补读模式，待补读结束后生成最终总结；也可随时用下方命令分析当前已取得的数据。';
  $('ai-summary').textContent=!matches?'这份总结不属于当前数据快照，已停止展示，请重新生成。':s?.status==='deferred'?deferred:s?.status==='pending'?'本次数据已采集完成，DeepSeek 正在基于这份新快照生成总结。本机 latest 网页会自动检查并更新结果；离线文件请稍后刷新。':s?.status==='ok'?s.text:s?.status==='disabled'?'AI 总结已关闭。可在 .env.local 启用 AI_SUMMARY_ENABLED=true 后运行生成命令。':'本次没有可用的 AI 总结。请确认 Ollama 已启动且已下载本机模型，再运行下方命令。'+(s?.error?'\n原因：'+s.error:'');
}
function productImageSource(product) {
  const thumbnail=product.image_thumbnail;
  if(/^\/product-thumbnails\/[a-f0-9]{64}\.webp$/.test(thumbnail)){
    if(location.protocol!=='file:')return thumbnail;
    const prefix=currentMarket.code==='SG'?'./':'../';
    return new URL(prefix+thumbnail.slice(1),location.href).href;
  }
  if(product.image_data && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(product.image_data))return product.image_data;
  try {const url=new URL(product.image_url);if(url.protocol==='https:' && !url.username && !url.password && ['ibyteimg.com','byteimg.com','tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com'].some(host=>url.hostname===host || url.hostname.endsWith('.'+host)))return url.href;}catch{}
  return '';
}
function syncCategoryFilterOptions() {
  const select=$('filter-category');if(!select)return;
  const list=(categories()?.categories || []).map(c=>c.category);
  if((board()?.products || []).some(p=>!p.category))list.push('未归类');
  if(selectedCategory && !list.includes(selectedCategory))list.push(selectedCategory);
  const key=list.join('\0');
  if(select.dataset.catKey!==key){
    select.replaceChildren(new Option('全部类目',''));
    for(const name of list)select.add(new Option(name,name));
    select.dataset.catKey=key;
  }
  select.value=selectedCategory;
}
function syncDisplayModeButtons() {
  togglePressed('[data-display-mode]',btn=>btn.dataset.displayMode===displayMode);
}
$('show-filters').addEventListener('click',()=>{
  const show=$('show-filters').getAttribute('aria-expanded')!=='true';
  $('show-filters').setAttribute('aria-expanded',String(show));
  $('list-filter-bar').classList.toggle('expanded',show);
});
function priceLabel(value){
  const ends=String(value || '未知').split(' ~ ');
  return ends.length===2 && ends[0]===ends[1]?ends[0]:ends.join(' ~ ');
}
function drawTable() {
  $('show-filters').hidden=view!=='official';
  if (sellerOnly && !['official','categories'].includes(view)) view='official';
  tableLinks=[];
  displayedProducts=[];
  const b=board(), query=$('query').value.trim().toLocaleLowerCase();
  const matches=p=>(!selectedCategory || (p.category || '未归类')===selectedCategory) && [p.name,p.name_zh,p.shop,p.category].join(' ').toLocaleLowerCase().includes(query);
  const delta=d=>d?.value==null?(d?.status==='counter_decreased'?'计数下降':'缺少基线'):(d.approximate?'约 ':'')+num(d.value);
  syncCategoryFilterOptions();
  syncDisplayModeButtons();
  if($('list-filter-bar'))$('list-filter-bar').hidden=view!=='official';
  let sortableColumns=[];
  if(view==='official'){
    tableHeaders=['源站排名','商品','价格范围','GMV 区间（源站 $）','点击次数（源站区间）','点击率（源站区间）','店铺','一级类目','评分'];
    sortableColumns=[['rank','asc'],null,['price','asc'],['gmv','desc'],null,['ctr','desc'],null,null,['rating','desc']];
    const products=filterAndSortProducts(b?.products || [],{query:$('query').value,category:selectedCategory,minRating:filterRating,minCtr:filterCtr,sortBy,sortDir});
    displayedProducts.push(...products);tableLinks=products.map(p=>sellerOnly?sellerSourceUrl:safeProductUrl(p.product_url));
    tableRows=products.map(p=>[p.rank,p.name,p.price_range,p.gmv_text,p.clicks_text,p.ctr_text,p.shop,p.category || '未归类',p.rating || '未知']);
    if($('filter-rating'))$('filter-rating').value=String(filterRating);
    if($('filter-ctr'))$('filter-ctr').value=String(filterCtr);
    if($('filter-sort'))$('filter-sort').value=sortBy+':'+sortDir;
    const hasFilter=!!selectedCategory || !!query || filterRating>0 || filterCtr>0 || sortBy!=='rank' || sortDir!=='asc';
    if($('reset-list-filters'))$('reset-list-filters').hidden=!hasFilter;
    $('show-filters').classList.toggle('applied',hasFilter);
    $('table-note').textContent='近 '+period+' 天'+(sellerOnly?'卖家中心':'官方')+'热卖榜；支持按价格、GMV 下界、点击率及评分筛选排序；GMV、点击次数和点击率保留原文区间，不推算销量。';
  } else if(view==='categories'){
    tableHeaders=['商品数排名','一级类目','上榜商品数','样本 GMV 区间（源站 $）','最好源站排名'];
    tableRows=(categories()?.categories || []).filter(p=>(!selectedCategory || p.category===selectedCategory)&&p.category.toLocaleLowerCase().includes(query)).map(p=>[p.rank,p.category,p.listed_products,range(p.gmv_low_sum,p.gmv_high_sum),p.best_source_rank]);
    $('table-note').textContent='近 '+period+' 天 Top200 样本，已归类 '+(categories()?.classified_count || 0)+' / '+(b?.products.length || 0)+' 件。按上榜商品数排序；不是全站类目销售排名。';
  } else {
    const isCumulative=view==='cumulative';
    tableHeaders=isCumulative?['候选排名','商品','累计已售原文','7 天观测增量','30 天观测增量','店铺','一级类目']:['候选排名','商品',period+' 天观测增量','累计已售原文','店铺','一级类目'];
    const source=isCumulative?(report.cumulative_board || []):(report.observed_delta_boards.find(p=>p.period_days===period)?.products || []);
    const products=source.filter(matches);displayedProducts.push(...products);tableLinks=products.map(p=>safeProductUrl(p.product_url));
    tableRows=products.map(p=>isCumulative?[p.rank,p.name,p.sold_text,delta(p.delta_7d),delta(p.delta_30d),p.shop,p.category || '未归类']:[p.rank,p.name,delta(period===7?p.delta_7d:p.delta_30d),p.sold_text,p.shop,p.category || '未归类']);
    $('table-note').textContent=isCumulative?'两个窗口候选合并后的累计已售榜，不随 7/30 天按钮变化。不是全站累计销量排名。':'累计计数与 '+period+' 天前同商品观测值的差，仅排序有基线的候选；不是官方期间销量。';
  }
  const headCells=tableHeaders.map((h,idx)=>{
    if(view==='official')h=['排名','商品信息','价格','GMV ($)','点击次数','点击率','店铺','类目','评分'][idx];
    const spec=sortableColumns[idx];
    if(!spec)return '<th scope="col">'+esc(h)+'</th>';
    const [key,defDir]=spec, active=sortBy===key;
    const ariaSort=active?(sortDir==='asc'?'ascending':'descending'):'none';
    const arrow=active?(sortDir==='asc'?'↑':'↓'):'↕';
    return '<th scope="col" aria-sort="'+ariaSort+'"><button type="button" class="sort-header'+(active?' is-sorted':'')+'" data-sort-col="'+key+'" data-default-dir="'+defDir+'">'+esc(h)+'<span class="sort-arrow" aria-hidden="true">'+arrow+'</span></button></th>';
  });
  $('table-head').innerHTML='<tr>'+headCells.join('')+'</tr>';
  $('empty').hidden=tableRows.length>0;
  if(view==='categories'){
    $('empty').textContent=categories()?.categories.length
      ? '没有匹配类目，可清除搜索或类目筛选。'
      : '近 '+period+' 天类目尚未补齐，完成源站类目核对后将显示排行。';
  }else if(view==='delta'){
    $('empty').textContent='没有匹配数据。可调整筛选；观测增量需要对应 '+period+' 天前的历史基线。';
  }else $('empty').textContent='没有匹配数据，可调整搜索、类目或条件筛选。';
  const countParts=[tableRows.length+' 条'];
  if(selectedCategory)countParts.push(selectedCategory);
  if(view==='official' && filterRating>0)countParts.push(filterRating===0.1?'有评分':'≥'+filterRating+'★');
  if(view==='official' && filterCtr>0)countParts.push('CTR≥'+filterCtr+'%');
  $('row-count').textContent=countParts.join(' · ');
  $('clear-list-category').hidden=!selectedCategory;
  $('clear-list-category').textContent=selectedCategory?'清除类目：'+selectedCategory:'清除类目筛选';
  togglePressed('[data-view]',b=>b.dataset.view===view);
  drawTablePage();
}
function renderThumb(product) {
  const b=board(),image=productImageSource(product);
  const slot=product.image_thumbnail && boardSlots(b)?.get(product);
  const sheet=typeof slot==='number' && slot>=0 && b?.thumbnail_sheets?.[Math.floor(slot/20)];
  const alt=esc(product.name)+' 商品图片';
  return sheet && /^\/product-thumbnails\/[a-f0-9]{64}\.webp$/.test(sheet) && location.protocol!=='file:'
    ? '<span class="rank-tile"><img class="rank-sheet" src="'+sheet+'" data-fallback="'+esc(image)+'" alt="'+alt+'" loading="lazy" decoding="async" style="left:-'+(slot%5*52)+'px;top:-'+(Math.floor(slot%20/5)*52)+'px"></span>'
    : image?'<img src="'+esc(image)+'" width="52" height="52" alt="'+alt+'" loading="lazy" decoding="async" referrerpolicy="no-referrer">':'<span class="product-image-missing" aria-label="商品图片暂缺">暂无图片</span>';
}
function drawTablePage() {
  hideProductTooltip();
  const pageCount=Math.ceil(tableRows.length/pageSize);
  tablePage=Math.max(0,Math.min(tablePage,pageCount-1));
  const start=tablePage*pageSize;
  const pageSlice=tableRows.slice(start,start+pageSize);
  const wrap=$('table-wrap'),cards=$('product-cards');
  if(!pageSlice.length){
    if(wrap)wrap.hidden=true;
    if(cards)cards.hidden=true;
    productTable.innerHTML='';
    if(cards)cards.innerHTML='';
  }else if(displayMode==='cards' && cards){
    if(wrap)wrap.hidden=true;
    cards.hidden=false;
    cards.innerHTML=pageSlice.map((r,offset)=>{
      const i=start+offset, product=displayedProducts[i];
      if(!product){
        return '<article class="product-card category-card"><div class="product-card-head"><span class="rank-badge">'+esc(r[0])+'</span><div class="product-card-titles"><button type="button" class="product-name category-card-pick" data-cat-pick="'+esc(r[1])+'">'+esc(r[1])+'</button><p class="product-card-zh">点击查看该类目下的上榜商品</p></div></div><div class="product-card-metrics"><div><span>上榜商品</span><strong>'+esc(r[2])+' 件</strong></div><div><span>GMV 区间</span><strong>'+esc(r[3])+'</strong></div><div><span>最好排名</span><strong>#'+esc(r[4])+'</strong></div></div></article>';
      }
      const rankNum=Number(r[0]);
      const rankClass=view==='official'&&rankNum>=1&&rankNum<=3?'rank-badge rank-'+rankNum:'rank-badge';
      const thumb=renderThumb(product);
      const metricsHtml=view==='official'
        ? '<div><span>价格</span><strong>'+esc(priceLabel(product.price_range))+'</strong></div><div><span>GMV</span><strong class="metric-pill metric-gmv">'+esc(product.gmv_text || '未知')+'</strong></div><div><span>点击率</span><strong class="metric-pill metric-ctr">'+esc(product.ctr_text || '未知')+'</strong></div><div><span>点击次数</span><strong>'+esc(product.clicks_text || '未知')+'</strong></div><div><span>评分</span><strong class="rating-pill">'+(!product.rating||product.rating==='0'||product.rating==='未知'?'—':'★ '+esc(product.rating))+'</strong></div>'
        : tableHeaders.slice(2,5).map((label,idx)=>'<div><span>'+esc(label)+'</span><strong>'+esc(r[idx+2])+'</strong></div>').join('');
      return '<article class="product-card"><div class="product-card-head"><div class="rank-image"><span class="'+rankClass+'">'+esc(r[0])+'</span>'+thumb+'</div><div class="product-card-titles"><button type="button" class="product-name" data-name-index="'+i+'" data-translation="'+esc(product.name_zh)+'" aria-haspopup="dialog" aria-controls="product-detail">'+esc(product.name)+'</button>'+(product.name_zh && product.name_zh!==product.name?'<p class="product-card-zh">'+esc(product.name_zh)+'</p>':'')+'</div></div><div class="product-card-metrics">'+metricsHtml+'</div><div class="product-card-foot"><div class="product-card-tags"><span class="cat-pill">'+esc(product.category || '未归类')+'</span><span class="muted">'+esc(product.shop || '')+'</span></div>'+(view==='official'?'<button type="button" class="quiet card-calc-btn" data-calc-index="'+i+'">定价试算</button>':'')+'</div></article>';
    }).join('');
  }else{
    if(wrap)wrap.hidden=false;
    if(cards)cards.hidden=true;
    productTable.innerHTML=pageSlice.map((r,offset)=>{
      const i=start+offset;
      const product=displayedProducts[i];
      const cells=r.map((c,j)=>{
        if(product && j===0){
          const rankNum=Number(c);
          const rankClass=view==='official'&&rankNum>=1&&rankNum<=3?'rank-badge rank-'+rankNum:'rank-badge';
          return '<td class="rank-image-cell"><div class="rank-image"><span class="'+rankClass+'">'+esc(c)+'</span>'+renderThumb(product)+'</div></td>';
        }
        if(product && j===1){
          const zhCue=product.name_zh?'<span class="zh-cue" title="悬停查看中文译名">译</span>':'';
          const calcBtn=view==='official'?'<button type="button" class="quiet row-calc-btn" data-calc-index="'+i+'" title="去定价计算器按'+esc(currentMarket.name)+'站试算">定价试算</button>':'';
          const metaRow=zhCue||calcBtn?'<div class="product-title-actions">'+zhCue+calcBtn+'</div>':'';
          return '<td class="product-title-cell"><button type="button" class="product-name" data-name-index="'+i+'" data-translation="'+esc(product.name_zh)+'" aria-haspopup="dialog" aria-controls="product-detail">'+esc(c)+'</button>'+metaRow+'</td>';
        }
        if(product && view==='official' && j===2){
          const ends=priceLabel(c).split(' ~ ');
          return '<td class="price">'+esc(ends[0])+(ends.length===2 && ends[1]!==ends[0]?'<br>~ '+esc(ends[1]):'')+'</td>';
        }
        if(product && view==='official' && j===3)return '<td><span class="metric-pill metric-gmv">'+esc(c)+'</span></td>';
        if(product && view==='official' && j===5)return '<td><span class="metric-pill metric-ctr">'+esc(c)+'</span></td>';
        if(product && view==='official' && j===6)return '<td><span class="shop" title="'+esc(c)+'">'+esc(c)+'</span></td>';
        if(product && view==='official' && j===7)return '<td><span class="cat-pill">'+esc(c)+'</span></td>';
        if(product && view==='official' && j===8)return '<td><span class="rating-pill">'+(c==='0'||c==='未知'?'—':'★ '+esc(c))+'</span></td>';
        return '<td>'+esc(c)+'</td>';
      });
      return '<tr>'+cells.join('')+'</tr>';
    }).join('');
  }
  $('table-pagination').hidden=pageCount<2;
  $('table-page').textContent=pageCount ? '第 '+(tablePage+1)+' / '+pageCount+' 页' : '';
  $('table-previous').disabled=tablePage===0;
  $('table-next').disabled=tablePage>=pageCount-1;
}
async function handleProductListClick(event) {
  const calcBtn=event.target.closest('[data-calc-index]');
  if(calcBtn){
    const product=displayedProducts[Number(calcBtn.dataset.calcIndex)];
    jumpToPricingForProduct(product);
    return;
  }
  const catBtn=event.target.closest('[data-cat-pick]');
  if(catBtn){
    selectedCategory=catBtn.dataset.catPick;view='official';resetTable();return;
  }
  const target=event.target.closest('.product-name');
  if(!target)return;
  const current=board(),product=displayedProducts[Number(target.dataset.nameIndex)];
  openProductDetail(product,current,target);
  if(!deferredAssets || report.boards.some(b=>b.period_days===30))return;
  const notice=productDetailDialog.querySelector('.comparison-status');
  notice.hidden=false;notice.textContent='正在加载近 30 天对照…';
  try{
    await loadComparisonBoard();
    if(!notice.isConnected || !productDetailDialog.open)return;
    productDetailDialog.querySelector('.product-detail-comparison').innerHTML=comparisonTable(product,current);
    notice.hidden=true;
  }catch{notice.textContent='近 30 天对照加载失败，可关闭后重新打开商品重试。';}
}
productTable.addEventListener('click',handleProductListClick);
$('product-cards')?.addEventListener('click',handleProductListClick);
const handleImageFallback=event=>{
  const image=event.target;
  if(!image.matches('.rank-image img'))return;
  if(image.dataset.fallback){
    const single=document.createElement('img');single.src=image.dataset.fallback;single.alt=image.alt;image.parentElement.replaceWith(single);return;
  }
  const missing=document.createElement('span');
  missing.className='product-image-missing';
  missing.textContent='暂无图片';
  image.replaceWith(missing);
};
productTable.addEventListener('error',handleImageFallback,true);
$('product-cards')?.addEventListener('error',handleImageFallback,true);
$('table-head')?.addEventListener('click',event=>{
  const btn=event.target.closest('[data-sort-col]');
  if(!btn)return;
  const col=btn.dataset.sortCol, defDir=btn.dataset.defaultDir||'desc';
  if(sortBy===col)sortDir=sortDir==='asc'?'desc':'asc';
  else {sortBy=col;sortDir=defDir;}
  resetTable();
});
function changeTablePage(step) {
  tablePage+=step;
  drawTablePage();
  const container=displayMode==='cards'?$('product-cards'):productTable.closest('.table-wrap');
  if(container){container.scrollTop=0;container.scrollIntoView({block:'nearest'});}
}
function resetTable() {tablePage=0;drawTable();}
function renderSummary(b) {
  $('total-count').textContent=num(b?.products.length || 0);
  $('total-shops').textContent=num(new Set((b?.products || []).map(p=>p.shop).filter(Boolean)).size);
  $('total-cats').textContent=categories()?num(categories().categories.length):'—';
  const changes=analytics()?.changes, moves=$('total-moves');
  moves.title=changes?.available?'与 '+report.dashboard.previous_date+' 有效快照对比':'缺少可比快照';
  moves.innerHTML=changes?.available?'<span class="added">↑ '+esc(num(changes.added))+'</span><small>新上榜</small><span class="removed">↓ '+esc(num(changes.removed))+'</span><small>退出</small>':'—';
}
function render() {
  const b=board();
  $('window').textContent=b ? b.start_date+' 至 '+b.end_date+' · UTC 统计窗口' : '没有该窗口数据';
  if(section==='dashboard'){drawStats();drawTree();drawFacts();}
  if(section==='listings'){renderSummary(b);drawTable();}
  togglePressed('[data-period]',b=>Number(b.dataset.period)===period);
}
document.querySelectorAll('[data-period]').forEach(b=>b.addEventListener('click',()=>selectPeriod(Number(b.dataset.period))));
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>{view=b.dataset.view;resetTable();}));
document.querySelectorAll('[data-display-mode]').forEach(b=>b.addEventListener('click',()=>{
  const next=b.dataset.displayMode;
  if(!['table','cards'].includes(next))return;
  displayMode=next;userChoseDisplayMode=true;syncDisplayModeButtons();drawTablePage();
}));
window.addEventListener('resize',()=>{
  if(userChoseDisplayMode)return;
  const next=innerWidth<=760?'cards':'table';
  if(next!==displayMode){displayMode=next;syncDisplayModeButtons();if(section==='listings')drawTablePage();}
});
$('filter-category')?.addEventListener('change',e=>{selectedCategory=e.target.value;resetTable();});
$('filter-rating')?.addEventListener('change',e=>{filterRating=Number(e.target.value||0);resetTable();});
$('filter-ctr')?.addEventListener('change',e=>{filterCtr=Number(e.target.value||0);resetTable();});
$('filter-sort')?.addEventListener('change',e=>{const [col,dir]=String(e.target.value||'rank:asc').split(':');sortBy=col||'rank';sortDir=dir==='desc'?'desc':'asc';resetTable();});
$('reset-list-filters')?.addEventListener('click',()=>{$('query').value='';selectedCategory='';filterRating=0;filterCtr=0;sortBy='rank';sortDir='asc';resetTable();});
document.querySelectorAll('[data-dashboard-tab]').forEach(button=>{
  const select=()=>{location.hash='dashboard'+(button.dataset.dashboardTab==='overview'?'':'/'+button.dataset.dashboardTab);};
  button.addEventListener('click',select);
  button.addEventListener('keydown',event=>{
    const keys=['ArrowLeft','ArrowRight','Home','End'];if(!keys.includes(event.key))return;
    event.preventDefault();
    const tabs=[...document.querySelectorAll('[data-dashboard-tab]')],index=tabs.indexOf(button);
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    tabs[next].focus();tabs[next].click();
  });
});
$('table-previous').addEventListener('click',()=>changeTablePage(-1));
$('table-next').addEventListener('click',()=>changeTablePage(1));
let queryTimer=null;
$('query').addEventListener('input',()=>{clearTimeout(queryTimer);queryTimer=setTimeout(resetTable,120);});
$('metric').addEventListener('change',drawTree);
$('clear-category').addEventListener('click',()=>{selectedCategory='';tablePage=0;drawTree();});
$('clear-list-category').addEventListener('click',()=>{selectedCategory='';resetTable();});
function download(name,text,type) {const url=URL.createObjectURL(new Blob([text],{type})), a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const csvCell=value=>{let s=String(value??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
$('download-csv').addEventListener('click',()=>{const rows=!sellerOnly && tableLinks.some(Boolean)?[[...tableHeaders,'商品链接'],...tableRows.map((r,i)=>[...r,tableLinks[i] || ''])]:[tableHeaders,...tableRows];download(report.market+'-'+report.report_date+'-'+period+'d-'+view+'.csv','\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');});
$('download-summary').addEventListener('click',()=>download(report.market+'-'+report.report_date+'-daily-summary.md','# '+currentMarket.name+'每日数据总结\n\n数据采集日：'+report.report_date+'\n\n'+(report.daily_summary?.status==='ok'?report.daily_summary.text:'AI 总结尚未生成。')+'\n\n## 当前 '+period+' 天窗口的统计摘要\n\n'+factText+'\n\n范围：官方 Top200 样本，非全站市场；GMV 为区间，非实际销量。','text/markdown;charset=utf-8'));
$('quality').textContent='官方榜完整：'+(report.coverage.official_boards_complete?'是':'否')+'。报告状态：'+report.status+'。'+(report.warnings || []).join(' ')+(report.failure?' 本次异常：'+report.failure:'')+(report.dashboard?.latest_attempt?.failed?' 最近采集错误：'+report.dashboard.latest_attempt.message:'');
let lastTreeWidth=0,lastTreeHeight=0;
new ResizeObserver(entries=>{
  const rect=entries[0]?.contentRect;
  if(rect&&rect.width===lastTreeWidth&&rect.height===lastTreeHeight)return;
  if(rect){lastTreeWidth=rect.width;lastTreeHeight=rect.height;}
  drawTree();
}).observe($('treemap'));
freshness();drawAI();renderSection();checkRefresh();setInterval(()=>{freshness();checkRefresh();},60000);

document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkRefresh();});
