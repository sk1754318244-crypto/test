/* 仅展示当前嵌入快照；打开详情不会跳到源站或发起新的采集。 */
const productDetailDialog=document.getElementById('product-detail');
let productDetailTrigger=null;
let activeModalProduct=null;
let suppressModalFocusRestore=false;
function detailBoardProduct(product,sourceBoard,currentBoard){
  const products=sourceBoard?.products || [];
  const exact=products.find(p=>product.key && p.key===product.key);
  if(exact)return exact;
  if(product.product_id){const ids=products.filter(p=>p.product_id===product.product_id);if(ids.length===1)return ids[0];}
  // 名称和店铺均相同时，只有唯一记录才允许对照，避免混入同名多规格商品。
  const matches=products.filter(p=>p.name===product.name && p.shop===product.shop);
  const currentMatches=(currentBoard?.products || []).filter(p=>p.name===product.name && p.shop===product.shop);
  return matches.length===1 && currentMatches.length===1?matches[0]:null;
}
function comparisonTable(product,currentBoard){
  const value=x=>x==null || x===''?'未提供':String(x);
  const periods=[7,30].map(days=>{
    const sourceBoard=report.boards.find(b=>b.period_days===days);
    // 当前打开的记录直接采用原对象；其他窗口按身份匹配。
    const record=sourceBoard?.period_days===currentBoard?.period_days?product:detailBoardProduct(product,sourceBoard,currentBoard);
    return {days,sourceBoard,record};
  });
  const rows=[['源站排名',p=>p.rank==null?'未提供':'#'+p.rank],['价格范围',p=>value(p.price_range)],['GMV 区间（源站 $）',p=>value(p.gmv_text)],['点击次数（源站区间）',p=>value(p.clicks_text)],['点击率（源站区间）',p=>value(p.ctr_text)]];
  return '<table><thead><tr><th scope="col">指标</th>'+periods.map(({days,sourceBoard})=>'<th scope="col">近 '+days+' 天<small>'+esc(sourceBoard?sourceBoard.start_date+' 至 '+sourceBoard.end_date:'暂无该周期数据')+'</small></th>').join('')+'</tr></thead><tbody>'+rows.map(([label,read])=>'<tr><th scope="row">'+esc(label)+'</th>'+periods.map(({sourceBoard,record})=>'<td>'+esc(record?read(record):sourceBoard?'未上榜或未匹配':'暂无数据')+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}
function openProductDetail(product,currentBoard,trigger){
  hideProductTooltip();productDetailTrigger=trigger;activeModalProduct=product;suppressModalFocusRestore=false;
  const value=x=>x==null || x===''?'未提供':String(x);
  const metrics=[['源站排名',product.rank==null?'未提供':'#'+product.rank],['价格范围',value(product.price_range)],['GMV 区间（源站 $）',value(product.gmv_text)],['点击次数（源站区间）',value(product.clicks_text)],['点击率（源站区间）',value(product.ctr_text)],['商品评分',product.rating?product.rating+' / 5':'未提供']];
  const image=productImageSource(product);
  document.getElementById('product-detail-content').innerHTML=
    '<div class="product-detail-hero"><div class="product-detail-image">'+(image?'<img src="'+esc(image)+'" alt="'+esc(product.name)+' 商品大图" width="280" height="280" decoding="async" referrerpolicy="no-referrer">':'<span class="muted">暂无商品图片</span>')+'</div>'+
    '<div class="product-detail-intro"><p class="product-detail-eyebrow">商品资料</p><h2 id="product-detail-title">'+esc(product.name)+'</h2><p class="product-detail-translation">'+esc(product.name_zh || '中文译名暂未生成')+'</p><dl class="product-detail-meta"><div><dt>所属店铺</dt><dd>'+esc(value(product.shop))+'</dd></div><div><dt>一级类目</dt><dd>'+esc(product.category || '未归类')+'</dd></div><div><dt>商品 ID</dt><dd>'+esc(value(product.product_id))+'</dd></div></dl><div class="product-detail-actions"><button type="button" class="active product-detail-calc" data-jump-pricing>去定价计算器按'+esc(currentMarket.name)+'站试算</button></div></div></div>'+
    '<section class="product-detail-section" aria-label="当前窗口数据"><div class="section-head"><h3>数据总览</h3><span class="muted">近 '+esc(currentBoard?.period_days || '')+' 天 · '+esc(currentBoard?currentBoard.start_date+' 至 '+currentBoard.end_date:'统计窗口未提供')+' · UTC</span></div><div class="product-detail-metrics">'+metrics.map(([label,number])=>'<div class="product-detail-metric"><span>'+esc(label)+'</span><strong>'+esc(number)+'</strong></div>').join('')+'</div></section>'+
    '<section class="product-detail-section" aria-label="商品周期对照"><h3>近 7 天 / 近 30 天对照</h3><p class="comparison-status" role="status" hidden></p><div class="product-detail-comparison">'+comparisonTable(product,currentBoard)+'</div><p class="fine">两种滚动统计窗口存在重叠，不相加、不相减推算日销量。未匹配到记录不代表销量为零。</p></section>'+
    '<div class="product-detail-foot"><p>数据来源：'+esc(currentMarket.name)+'卖家中心 · TikTok 热卖商品榜<br>数据采集日 '+esc(report.report_date)+' · 数据仅供参考</p><p>GMV、点击次数和点击率保留源站原文。当前来源未提供期间销量、SKU 库存、达人、视频和直播明细。</p></div>';
  const largeImage=productDetailDialog.querySelector('.product-detail-image img');
  largeImage?.addEventListener('error',()=>{const missing=document.createElement('span');missing.className='muted';missing.textContent='暂无商品图片';largeImage.replaceWith(missing);},{once:true});
  document.body.classList.add('product-detail-open');
  productDetailDialog.showModal();
  productDetailDialog.scrollTop=0;
  document.getElementById('product-detail-close').focus({preventScroll:true});
}
document.getElementById('product-detail-close').addEventListener('click',()=>productDetailDialog.close());
productDetailDialog.addEventListener('click',event=>{
  const jump=event.target?.closest?.('[data-jump-pricing]');
  if(jump&&activeModalProduct){
    suppressModalFocusRestore=true;
    if(typeof jumpToPricingForProduct==='function')jumpToPricingForProduct(activeModalProduct);
    return;
  }
  if(event.target!==productDetailDialog)return;
  const rect=productDetailDialog.getBoundingClientRect();
  if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom)productDetailDialog.close();
});
productDetailDialog.addEventListener('close',()=>{
  document.body.classList.remove('product-detail-open');
  if(!suppressModalFocusRestore)productDetailTrigger?.isConnected && productDetailTrigger.focus({preventScroll:true});
  // 浏览器恢复焦点时也会触发译名计时；关闭详情后保持列表清爽。
  hideProductTooltip();productDetailTrigger=null;activeModalProduct=null;suppressModalFocusRestore=false;
});
