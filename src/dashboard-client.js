/* 浏览器端只渲染嵌入的数据，不连接商家账户或 AI 服务。 */
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = x => x == null ? '未完整读取' : Number(x).toLocaleString('zh-CN',{maximumFractionDigits:2});
const money = x => x == null ? '未知' : x >= 10000 ? (x/10000).toFixed(2)+'万' : num(x);
const range = (low,high) => low == null || high == null ? '区间未完整读取' : '$'+money(low)+'–'+money(high);
const sellerOnly=report.data_scope==='seller_center_only';
const sellerSourceUrl=currentMarket.source;
const marketSelect=$('market-select');
function syncMarketSelection(){const option=[...marketSelect.options].find(o=>o.dataset.market===currentMarket.code);if(option)marketSelect.value=option.value;}
syncMarketSelection();addEventListener('pageshow',syncMarketSelection);
marketSelect.addEventListener('change',event=>{location.assign(marketNavigationUrl(event.target.selectedOptions[0].dataset.market,location.href,staticSite,currentMarket.code,period));});
// 登录凭据只在服务端校验，浏览器只读取当前会话账号。
if(['http:','https:'].includes(location.protocol)){
  const checkAccount=()=>fetch('/api/auth/session',{cache:'no-store',signal:AbortSignal.timeout(5000)}).then(async response=>{
    if(response.status===401){location.replace('/login');return;}
    if(!response.ok)return;
    const data=await response.json();if(typeof data.username!=='string')return;
    $('account-name').textContent=data.role==='admin'?'管理员：'+data.username+' · 已保持登录':'已登录：'+data.username;$('account-tools').hidden=false;
  }).catch(()=>{});
  checkAccount();setInterval(checkAccount,60000);
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
  $('logout-button').addEventListener('click',async()=>{
    $('logout-button').disabled=true;
    try{const response=await fetch('/api/auth/logout',{method:'POST',signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error();location.replace('/login');}
    catch{$('logout-button').textContent='退出失败，点击重试';$('logout-button').disabled=false;}
  });
}
let period = new URLSearchParams(location.search).get('period')==='30'?30:7, view = 'official', selectedCategory = '', section = 'listings', dashboardView = 'overview', factText = '', liveRefreshState = null, tableHeaders = [], tableRows = [], tableLinks = [];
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
  $('market-note').textContent=section==='pricing'?'定价计算器当前仅支持新加坡；国家切换用于商品榜单与数据大盘。':'各国榜单独立统计，价格保留源站当地币种。';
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
  document.title='远擎电商数据管理 · '+currentMarket.name+' · '+(section==='pricing'?'定价计算器':isDashboard?'数据大盘':'商品榜单');
  document.querySelectorAll('a[data-section]').forEach(a=>{if(a.dataset.section===section)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  render();
  if (event && section!==previousSection) $('page-title').focus({preventScroll:true});
  if(event)checkRefresh();
}
window.addEventListener('hashchange',renderSection);
function safeProductUrl(value) {
  try { const u=new URL(value); return u.protocol==='https:' && !u.username && !u.password && ((u.hostname==='shop.tiktok.com' && /^\/sg\/pdp\/(?:[^/]+\/)?\d+\/?$/.test(u.pathname)) || (['www.tiktok.com','tiktok.com'].includes(u.hostname) && /^\/view\/product\/\d+\/?$/.test(u.pathname))) ? u.href : ''; } catch { return ''; }
}
function board() { return report.boards.find(b => b.period_days === period); }
function categories() { return report.category_boards.find(b => b.period_days === period); }
function analytics() { return report.dashboard?.periods.find(p => p.days === period); }
function localDay() { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
function freshness() {
  const messages = [];
  if (report.report_date !== localDay()) messages.push('当前展示 '+report.report_date+' 的有效快照，尚非今日数据。');
  const attempt = report.dashboard?.latest_attempt;
  const newerTaskRunning=liveRefreshState && ['collecting','analyzing'].includes(liveRefreshState.phase) && Date.now()-Date.parse(liveRefreshState.updated_at)<2*60*60*1000 && liveRefreshState.started_at>attempt?.generated_at;
  if (attempt?.failed && attempt.generated_at >= report.generated_at && !newerTaskRunning) messages.push(attempt.report_date+' 最近一次采集未完成，请检查 SunBrowser 榜单页后重试；已保留上一份有效数据。');
  if (report.status !== 'complete') messages.push('本份报告有缺失字段，请查看底部采集质量。');
  $('freshness').textContent = messages.join(' ');
}
$('meta').textContent = '数据采集日 '+report.report_date+' · 数据采集完成于 '+new Date(report.generated_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京时间）';
$('footer-date').textContent = '数据日期 '+report.report_date;
const refreshLabel=document.createElement('p');refreshLabel.id='refresh-state';refreshLabel.className='muted';refreshLabel.setAttribute('role','status');$('meta').after(refreshLabel);
const schedule=typeof dailySchedule==='undefined'?{hour:7,minute:30}:dailySchedule;
const scheduleLabel=staticSite?'线上数据快照：本机采集完成后重新发布，网站不会自行采集。':'自动任务：每天北京时间 '+String(schedule.hour).padStart(2,'0')+':'+String(schedule.minute).padStart(2,'0')+' 开始依次采集各国榜单，完成后生成各国对应的 AI 总结。';
refreshLabel.textContent=scheduleLabel;
if (sellerOnly) {
  const label=document.createElement('p');label.id='source-label';label.className='muted';
  label.textContent='数据来源：'+currentMarket.name+'卖家中心 · TikTok 热卖商品榜';refreshLabel.after(label);
}
let checkingRefresh=false, reloadTimer=null;
function pricingPreventsReload() { return section==='pricing' || document.body.dataset.pricingEditing==='true'; }
function requestReportReload() {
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
const summaryVersion=r=>[r.daily_summary?.status,r.daily_summary?.generated_at,r.daily_summary?.input_hash].join('|');
async function checkRefresh() {
  // 离线存档不请求网络；本机 latest 网页每分钟检查已发布快照并保留当前栏目刷新。
  if (staticSite || checkingRefresh || !['http:','https:'].includes(location.protocol) || !location.pathname.endsWith('/latest.html')) return;
  checkingRefresh=true;
  try {
    const stateResponse=await fetch(new URL('refresh-status.json',location.href),{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if (stateResponse.ok) {
      const state=await stateResponse.json();
      liveRefreshState=state;freshness();
      const phases={collecting:'正在采集',analyzing:'新数据已刷新，AI 正在分析',complete:'数据与对应总结已更新',partial:'已更新，部分数据或总结待完成',failed:'采集未完成，保留上次有效结果'};
      const stale=['collecting','analyzing'].includes(state.phase) && Date.now()-Date.parse(state.updated_at)>2*60*60*1000;
      refreshLabel.textContent=scheduleLabel+' '+(state.report_date || '')+'：'+(stale?'上次任务尚未完成，请检查日志':phases[state.phase] || '等待下一次任务')+'。'+(state.step || '');
    }
    const dataResponse=await fetch(new URL('latest.json',location.href),{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if (dataResponse.ok) {
      const latest=await dataResponse.json();
      const attempt=r=>r.dashboard?.latest_attempt?.generated_at || '';
      if (latest.market===report.market && latest.schema_version===1 && (latest.generated_at!==report.generated_at || summaryVersion(latest)!==summaryVersion(report) || attempt(latest)!==attempt(report) || (latest.product_details_version && latest.product_details_version!==report.product_details_version))) {
        requestReportReload();
      }
    }
  } catch { refreshLabel.textContent=scheduleLabel+' 暂时无法检查更新，将在下一分钟重试。'; }
  finally {checkingRefresh=false;}
}
function drawStats() {
  const b=board(), c=categories(), a=analytics(), ok=report.observations.filter(p => p.status==='ok' && p.count != null).length;
  $('window').textContent=b ? b.start_date+' 至 '+b.end_date+' · UTC 统计窗口' : '没有该窗口数据';
  const fourth=sellerOnly?['上榜店铺数',num(new Set((b?.products || []).map(p=>p.shop).filter(Boolean)).size),'仅统计当前 '+period+' 天上榜样本']:['累计已售读取',num(ok)+' / '+num(report.observations.length),'两个窗口的去重候选 · 非期间销量'];
  const cards = [ ['上榜商品',num(b?.products.length || 0),'近 '+period+' 天 · 源站热卖排名'], ['样本 GMV 区间',range(a?.totals.low,a?.totals.high),'源站 $ · '+(a?.totals.covered || 0)+' 件区间可读'], ['已识别一级类目',num(c?.categories.length || 0),'归类 '+(c?.classified_count || 0)+' 件 / 未归类 '+(c?.unclassified_count || 0)+' 件'], fourth ];
  $('stats').innerHTML=cards.map(([label,value,caption])=>'<div class="stat"><div class="stat-label">'+esc(label)+'</div><div class="stat-value">'+esc(value)+'</div><div class="stat-caption">'+esc(caption)+'</div></div>').join('');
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
  const container=$('treemap'), rect=container.getBoundingClientRect();
  container.replaceChildren();
  if (!valid.length) { container.textContent='当前没有可绘制的类目数据，请切换面积指标或完成类别采集。'; return; }
  const map=new Map(valid.map(g=>[g.key,g]));
  const palette=['#443eaa','#4d47af','#5650b4','#5f59b9','#6762be','#706bc3'];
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
    tile.addEventListener('click',()=>{selectedCategory=g.category;view='official';$('query').value='';location.hash='listings';});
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
  $('ai-summary').textContent=!matches?'这份总结不属于当前数据快照，已停止展示，请重新生成。':s?.status==='deferred'?'本批详情已保存。当前为人工分批补读模式，待补读结束后生成最终总结；也可随时用下方命令分析当前已取得的数据。':s?.status==='pending'?'本次数据已采集完成，DeepSeek 正在基于这份新快照生成总结。本机 latest 网页会自动检查并更新结果；离线文件请稍后刷新。':s?.status==='ok'?s.text:s?.status==='disabled'?'AI 总结已关闭。可在 .env.local 启用 AI_SUMMARY_ENABLED=true 后运行生成命令。':'本次没有可用的 AI 总结。请确认 Ollama 已启动且已下载本机模型，再运行下方命令。'+(s?.error?'\n原因：'+s.error:'');
}
function productImageSource(product) {
  if(product.image_data && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(product.image_data))return product.image_data;
  try {const url=new URL(product.image_url);if(url.protocol==='https:' && !url.username && !url.password && ['ibyteimg.com','byteimg.com','tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com'].some(host=>url.hostname===host || url.hostname.endsWith('.'+host)))return url.href;}catch{}
  return '';
}
function drawTable() {
  if (sellerOnly && !['official','categories'].includes(view)) view='official';
  tableLinks=[];
  const displayedProducts=[];
  if(typeof hideProductTooltip==='function')hideProductTooltip();
  const b=board(), query=$('query').value.trim().toLocaleLowerCase();
  const matches=p=>(!selectedCategory || (p.category || '未归类')===selectedCategory) && [p.name,p.shop,p.category].join(' ').toLocaleLowerCase().includes(query);
  const delta=d=>d?.value==null?(d?.status==='counter_decreased'?'计数下降':'缺少基线'):(d.approximate?'约 ':'')+num(d.value);
  if(view==='official'){
    tableHeaders=['源站排名','商品','价格范围','GMV 区间（源站 $）','点击次数（源站区间）','点击率（源站区间）','店铺','一级类目','评分'];
    const products=(b?.products || []).filter(matches);displayedProducts.push(...products);tableLinks=products.map(p=>sellerOnly?sellerSourceUrl:safeProductUrl(p.product_url));
    tableRows=products.map(p=>[p.rank,p.name,p.price_range,p.gmv_text,p.clicks_text,p.ctr_text,p.shop,p.category || '未归类',p.rating || '未知']);
    $('table-note').textContent='近 '+period+' 天'+(sellerOnly?'卖家中心':'官方')+'热卖榜，按源站顺序展示；GMV、点击次数和点击率保留原文区间，不推算销量。';
  } else if(view==='categories'){
    tableHeaders=['商品数排名','一级类目','上榜商品数','样本 GMV 区间（源站 $）','最好源站排名'];
    tableRows=(categories()?.categories || []).filter(p=>(!selectedCategory || p.category===selectedCategory)&&p.category.toLocaleLowerCase().includes(query)).map(p=>[p.rank,p.category,p.listed_products,range(p.gmv_low_sum,p.gmv_high_sum),p.best_source_rank]);
    $('table-note').textContent='按当前 Top200 样本的上榜商品数排序；不是全站类目销售排名。';
  } else if(view==='cumulative') {
    tableHeaders=['候选排名','商品','累计已售原文','7 天观测增量','30 天观测增量','店铺','一级类目'];
    const products=(report.cumulative_board || []).filter(matches);displayedProducts.push(...products);tableLinks=products.map(p=>safeProductUrl(p.product_url));
    tableRows=products.map(p=>[p.rank,p.name,p.sold_text,delta(p.delta_7d),delta(p.delta_30d),p.shop,p.category || '未归类']);
    $('table-note').textContent='两个窗口候选合并后的累计已售榜，不随 7/30 天按钮变化。不是全站累计销量排名。';
  } else {
    tableHeaders=['候选排名','商品',period+' 天观测增量','累计已售原文','店铺','一级类目'];
    const products=(report.observed_delta_boards.find(p=>p.period_days===period)?.products || []).filter(matches);displayedProducts.push(...products);tableLinks=products.map(p=>safeProductUrl(p.product_url));
    tableRows=products.map(p=>[p.rank,p.name,delta(period===7?p.delta_7d:p.delta_30d),p.sold_text,p.shop,p.category || '未归类']);
    $('table-note').textContent='累计计数与 '+period+' 天前同商品观测值的差，仅排序有基线的候选；不是官方期间销量。';
  }
  $('table-head').innerHTML='<tr>'+tableHeaders.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr>';
  $('table-body').innerHTML=tableRows.map((r,i)=>'<tr>'+r.map((c,j)=>{
    const product=displayedProducts[i];
    if(product && j===0){
      const image=productImageSource(product);
      return '<td class="rank-image-cell"><div class="rank-image"><span>'+esc(c)+'</span>'+(image?'<img src="'+esc(image)+'" width="52" height="52" alt="'+esc(product.name)+' 商品图片" loading="lazy" decoding="async" referrerpolicy="no-referrer">':'<span class="product-image-missing" aria-label="商品图片暂缺">暂无图片</span>')+'</div></td>';
    }
    if(product && j===1)return '<td><button type="button" class="product-name" data-name-index="'+i+'" aria-haspopup="dialog" aria-controls="product-detail">'+esc(c)+'</button></td>';
    return '<td>'+esc(c)+'</td>';
  }).join('')+'</tr>').join('');
  document.querySelectorAll('.rank-image img').forEach(image=>image.addEventListener('error',()=>{const missing=document.createElement('span');missing.className='product-image-missing';missing.textContent='暂无图片';missing.setAttribute('aria-label','商品图片暂缺');image.replaceWith(missing);}));
  document.querySelectorAll('.product-name').forEach(target=>{
    const product=displayedProducts[Number(target.dataset.nameIndex)];
    target.dataset.translation=product.name_zh || '';
    target.addEventListener('click',()=>openProductDetail(product,board(),target));
  });
  $('empty').hidden=tableRows.length>0;
  $('row-count').textContent=tableRows.length+' 条'+(selectedCategory?' · '+selectedCategory:'');
  $('clear-list-category').hidden=!selectedCategory;
  $('clear-list-category').textContent=selectedCategory?'清除类目：'+selectedCategory:'清除类目筛选';
  document.querySelectorAll('[data-view]').forEach(b=>{b.classList.toggle('active',b.dataset.view===view);b.setAttribute('aria-pressed',String(b.dataset.view===view));});
}
function render() {drawStats();drawTree();drawFacts();drawTable();document.querySelectorAll('[data-period]').forEach(b=>{b.classList.toggle('active',Number(b.dataset.period)===period);b.setAttribute('aria-pressed',String(Number(b.dataset.period)===period));});}
document.querySelectorAll('[data-period]').forEach(b=>b.addEventListener('click',()=>{period=Number(b.dataset.period);selectedCategory='';render();}));
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>{view=b.dataset.view;drawTable();}));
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
$('query').addEventListener('input',drawTable);
$('metric').addEventListener('change',drawTree);
$('clear-category').addEventListener('click',()=>{selectedCategory='';drawTree();drawTable();});
$('clear-list-category').addEventListener('click',()=>{selectedCategory='';drawTable();});
function download(name,text,type) {const url=URL.createObjectURL(new Blob([text],{type})), a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const csvCell=value=>{let s=String(value??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
$('download-csv').addEventListener('click',()=>{const rows=!sellerOnly && tableLinks.some(Boolean)?[[...tableHeaders,'商品链接'],...tableRows.map((r,i)=>[...r,tableLinks[i] || ''])]:[tableHeaders,...tableRows];download(report.market+'-'+report.report_date+'-'+period+'d-'+view+'.csv','\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');});
$('download-summary').addEventListener('click',()=>download(report.market+'-'+report.report_date+'-daily-summary.md','# '+currentMarket.name+'每日数据总结\n\n数据采集日：'+report.report_date+'\n\n'+(report.daily_summary?.status==='ok'?report.daily_summary.text:'AI 总结尚未生成。')+'\n\n## 当前 '+period+' 天窗口的统计摘要\n\n'+factText+'\n\n范围：官方 Top200 样本，非全站市场；GMV 为区间，非实际销量。','text/markdown;charset=utf-8'));
$('quality').textContent='官方榜完整：'+(report.coverage.official_boards_complete?'是':'否')+'。报告状态：'+report.status+'。'+(report.warnings || []).join(' ')+(report.failure?' 本次异常：'+report.failure:'')+(report.dashboard?.latest_attempt?.failed?' 最近采集错误：'+report.dashboard.latest_attempt.message:'');
new ResizeObserver(()=>drawTree()).observe($('treemap'));
freshness();drawAI();renderSection();checkRefresh();setInterval(()=>{freshness();checkRefresh();},60000);
