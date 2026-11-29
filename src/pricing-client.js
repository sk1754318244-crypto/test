// 成本只在本地计算；联网搜索仅提交用户填写的公开物流问题。
function initPricing() {
  const form = $('pricing-form');
  const fields = [...form.querySelectorAll('[name]')].map(el => el.name);
  const storageKey = 'sg-daily-pricing-v1';
  let templates = [], lastResult = null;
  let reference=pricingData.reference||{},fxMode='auto';
  const markets=pricingData.markets;
  const target=()=>markets.find(m=>m.code===$('price-market').value)||markets[0];
  const verifiedCard=code=>{const m=markets.find(m=>m.code===code),c=reference.freights?.[code]||pricingData.freights?.[code];return c&&c.verification_status!=='conflict'&&(c.market||'SG')===code&&c.currency===m?.currency?c:null;};
  const taxPolicy=()=>reference.taxes?.[target().code]||pricingData.taxes?.[target().code];
  let card=null,freightReferenceKey='',lastQuoteWeight=null;
  // 仅保存只读报价对应的重量，不恢复当前重量，也不信任缓存中的任何金额。
  const defaultsForMarket=market=>({market,purchase:'',purchaseCurrency:'CNY',exchangeRate:'',lastLegShipping:'',lastLegCurrency:'CNY',otherCost:'',weight:'',profitMode:'margin',target:'',discount:'',commissionRate:'',transactionRate:'',withdrawalRate:'',affiliateRate:'',campaignRate:'',taxGoodsMode:'',taxGoodsRule:'',taxImportBase:'',taxServiceMode:'',taxConfirmed:''});
  const defaults=defaultsForMarket(currentMarket.code);
  const readField=key=>{const el=$('price-'+key);if(!el||el.disabled)return '';return el.type==='checkbox'?(el.checked?el.value:''):el.value;};
  const writeField=(key,value)=>{const el=$('price-'+key);if(!el)return;if(el.type==='checkbox')el.checked=value===el.value;else el.value=value;};
  const values = () => Object.fromEntries(fields.map(key => [key, readField(key)]));
  const normalize = raw => {const fallback=defaultsForMarket(markets.some(m=>m.code===raw?.market)?raw.market:'SG');return Object.fromEntries(fields.map(key => [key, typeof raw?.[key] === 'string' || typeof raw?.[key] === 'number' ? String(raw[key]).slice(0,80) : fallback[key]]));};
  function store() {
    try {
      localStorage.setItem(storageKey,JSON.stringify({version:7,templates}));
      $('pricing-storage').textContent='模板已保存在当前浏览器；刷新会清空输入，需要时手动载入模板（载入后需重新确认税费口径）。不会上传数据。';
      return true;
    } catch {
      $('pricing-storage').textContent='当前浏览器无法保存模板；本次计算仍可使用，刷新会清空输入。';
      return false;
    }
  }
  function modeNote() {
    $('pricing-mode-note').textContent=$('price-profitMode').value==='margin'
      ? '售价利润率 = 单件利润 ÷ 折后成交价。比例费用统一按折后成交价计算。'
      : '成本加价率 = 单件利润 ÷ 固定成本（采购 + 头程 + 尾程 + 其他，含进口价内税）。比例费用另行扣除。';
  }
  function invalidate(message='参数已修改，请重新计算。') {
    lastResult=null;$('pricing-result').hidden=true;$('pricing-result-empty').hidden=false;
    $('pricing-result-empty').querySelector('h3').textContent=message;
    $('pricing-error').hidden=true;
    if($('pricing-hero-tax-note'))$('pricing-hero-tax-note').hidden=true;
    if($('pricing-breakdown-bar'))$('pricing-breakdown-bar').replaceChildren();
    form.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  }
  function applyValues(raw) {
    const clean=normalize(raw);
    syncPricingMarket(clean.market);
    drawTaxes();
    for (const key of fields) writeField(key,clean[key]);
    drawTaxes();
    modeNote();invalidate();showReference();drawFreight();if(card)invalidate('填好参数，开始试算');
  }
  function syncPricingMarket(code){
    const m=markets.find(m=>m.code===code)||markets[0];$('price-market').value=m.code;
    for(const id of ['purchaseCurrency','lastLegCurrency'])$('price-'+id).replaceChildren(new Option('CNY','CNY'),new Option(m.currency,m.currency));
    document.querySelectorAll('[data-pricing-currency]').forEach(el=>el.textContent=m.currency);
    $('pricing-market-badge').textContent=m.name+' · '+m.currency;$('pricing-target-name').textContent=m.name;
    $('pricing-freight-title').textContent='官方头程参考 · 中国大陆 → '+m.name;
    card=verifiedCard(m.code);lastQuoteWeight=null;
    drawTaxes();
    freightReferenceKey=m.code==='SG'?'sg-daily-official-freight-reference-v1':'daily-official-freight-reference-'+m.code;
    try{const saved=JSON.parse(localStorage.getItem(freightReferenceKey)||'null');if(card && saved?.route===card.route && saved.service===card.service && typeof saved.weight_g==='number' && quoteFreight(card,saved.weight_g))lastQuoteWeight=saved.weight_g;}catch{}
    if(!staticSite){$('pricing-research-question').placeholder='例如：中国大陆直邮'+m.name+'头程运费';$('pricing-research-question').value='';$('pricing-research-answer').textContent='';$('pricing-research-sources').replaceChildren();$('pricing-research-status').textContent='请输入当前站点的物流问题再检索。';}
  }
  function templateOptions(selected='') {
    const select=$('pricing-template');select.replaceChildren(new Option('选择模板',''));
    for (const template of templates) select.add(new Option('['+template.values.market+'] '+template.name,template.id));
    select.value=selected;
    $('pricing-load').disabled=!select.value;$('pricing-delete').disabled=!select.value;
  }
  try {
    const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
    if ([1,2,3,4,5,6,7].includes(saved?.version)) {
      templates=(Array.isArray(saved.templates)?saved.templates:[]).filter(t=>t && typeof t.id==='string' && typeof t.name==='string' && t.values && typeof t.values==='object' && (saved.version<5 || markets.some(m=>m.code===t.values.market))).slice(0,100).map(t=>({id:t.id.slice(0,100),name:t.name.slice(0,64),values:normalize(migratePricingTemplate(t.values,saved.version)),fxMode:t.fxMode==='manual'?'manual':'auto'}));
      if(saved.version===1)$('pricing-template-status').textContent='旧版物流合计不能自动拆成头程与尾程，请重新填写；原价外税与计费基数设置已移除。';
      if(saved.version<7||saved.draft)store();
    }
  } catch { $('pricing-storage').textContent='未能读取已保存参数。你可以重新填写，本次计算仍可使用。'; }
  // 每次文档加载都显式重置，避免浏览器恢复表单；仅在用户点击载入时使用模板。
  applyValues(defaults);$('price-name').value='';if(!staticSite)$('pricing-research-question').value='';
  templateOptions();if(card)invalidate('填好参数，开始试算');delete document.body.dataset.pricingEditing;
  function parametersChanged() {
    document.body.dataset.pricingEditing='true';
    const current=values();
    // 某些浏览器在提交后才发出失焦 change；相同输入不能把刚生成的结果作废。
    if (!lastResult || fields.some(key=>String(lastResult.input[key]??'')!==current[key])) invalidate();
    modeNote();drawFreight();drawTaxes();
  }
  form.addEventListener('input',event=>{
    if (event.target.name && event.target.name!=='market') parametersChanged();
    else if (event.target.id==='price-name') document.body.dataset.pricingEditing='true';
  });
  form.addEventListener('change',event=>{
    if(event.target.name==='market'){
      fxMode='auto';applyValues(defaultsForMarket(event.target.value));$('price-name').value='';templateOptions();
      document.body.dataset.pricingEditing='true';$('pricing-template-status').textContent='已切换至'+target().name+'，当前输入与税费确认已清空；模板保留。';
      if(!staticSite){$('pricing-research-question').value='';$('pricing-research-answer').textContent='';$('pricing-research-sources').replaceChildren();$('pricing-research-status').textContent='请输入当前站点的物流问题再检索。';}
    }else if(event.target.name){parametersChanged();}
  });
  $('pricing-tax-preset-free')?.addEventListener('click',()=>{
    writeField('taxGoodsMode','excluded');
    writeField('taxGoodsRule','');
    writeField('taxImportBase','');
    writeField('taxServiceMode','included');
    parametersChanged();
    $('price-taxConfirmed')?.focus();
  });
  $('pricing-template').addEventListener('change',()=>{ $('pricing-load').disabled=!$('pricing-template').value;$('pricing-delete').disabled=!$('pricing-template').value; });
  $('pricing-save').addEventListener('click',()=>{
    const name=$('price-name').value.trim();
    if (!name) { $('pricing-template-status').textContent='请先填写模板名称。';$('price-name').focus();return; }
    const existing=templates.find(t=>t.name===name && t.values.market===target().code);
    if (!existing && templates.length>=100) { $('pricing-template-status').textContent='最多保存 100 套模板，请先删除不需要的模板。';return; }
    const template={id:existing?.id || (typeof crypto.randomUUID==='function'?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2)),name,values:values(),fxMode};
    if (existing) templates=templates.map(t=>t.id===existing.id?template:t);else templates.push(template);
    const saved=store();templateOptions(template.id);
    $('pricing-template-status').textContent=saved?(existing?'已更新模板：':'已保存模板：')+name:'未保存到浏览器，请检查本地存储权限。';
  });
  $('pricing-load').addEventListener('click',()=>{
    const template=templates.find(t=>t.id===$('pricing-template').value);if(!template)return;
    fxMode=template.fxMode==='manual'?'manual':'auto';applyValues(migratePricingTemplate(template.values,6));$('price-name').value=template.name;store();
    document.body.dataset.pricingEditing='true';
    $('pricing-template-status').textContent='已载入 ['+target().code+'] '+template.name+'。'+(card?'头程已按当前官方价卡重新计算；请再次勾选确认税费适用条件并核对尾程。':'本国官方头程价卡待补充，暂不能报价。');
  });
  $('pricing-delete').addEventListener('click',()=>{
    const template=templates.find(t=>t.id===$('pricing-template').value);if(!template)return;
    templates=templates.filter(t=>t.id!==template.id);const saved=store();templateOptions();
    $('pricing-template-status').textContent=saved?'已删除模板：'+template.name+'。当前输入保留。':'模板删除未保存，刷新后可能恢复。';
  });
  $('pricing-reset').addEventListener('click',()=>{
    fxMode='auto';applyValues(defaultsForMarket(target().code));$('price-name').value='';templateOptions();
    if(!staticSite){$('pricing-research-question').value='';$('pricing-research-answer').textContent='';$('pricing-research-sources').replaceChildren();}
    showProductReference(null);
    delete document.body.dataset.pricingEditing;if(card)invalidate('填好参数，开始试算');
    $('pricing-template-status').textContent='已清空当前输入，已保存模板保留。';
  });
  function amount(x,currency=target().currency){const digits=currency==='VND'?0:2;return Number(x).toLocaleString('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits});}
  function taxSummaryText(r){
    if(!r.taxEnabled)return '未启用五国税费试算';
    const goodsMap={included:'价内税（'+r.taxRuleLabel+'）',outside:'价外税（'+r.taxRuleLabel+'）',excluded:'本次不纳入商品税'};
    const serviceMap={included:'平台费按含税费率',exclusive:'平台佣金与手续费另加服务税'};
    return (goodsMap[r.goodsTaxTreatment]||r.goodsTaxTreatment)+'；'+(serviceMap[r.serviceTaxTreatment]||r.serviceTaxTreatment)+(r.taxPolicyCheckedAt?'（税费依据核对于 '+r.taxPolicyCheckedAt+'）':'');
  }
  const row=(label,value,fx)=>'<tr><th scope="row">'+esc(label)+'</th><td>'+amount(value)+'</td><td>'+amount(value/fx,'CNY')+'</td></tr>';
  form.addEventListener('submit',event=>{
    event.preventDefault();document.body.dataset.pricingEditing='true';invalidate();
    drawFreight();drawTaxes();
    const result=calculatePricing(values(),card,taxPolicy());
    if (!result.ok) {
      $('pricing-error').textContent=result.errors.map(e=>e.message).join(' ');$('pricing-error').hidden=false;
      $('pricing-result-empty').querySelector('h3').textContent='请补齐或调整参数';
      for (const error of result.errors) {
        const el=$('price-'+error.field);
        el?.setAttribute('aria-invalid','true');
        if(error.field==='taxConfirmed')el?.closest('.pricing-tax-confirm')?.setAttribute('aria-invalid','true');
      }
      $('price-'+result.errors[0].field)?.focus();return;
    }
    lastResult=result;const fx=result.exchangeRate;
    $('pricing-main-caption').textContent=result.goodsTaxTreatment==='outside'?'建议标价（折扣前 · 商家不含价外税）':'建议标价（折扣前）';
    $('pricing-result-empty').hidden=true;$('pricing-result').hidden=false;
    const fmt=v=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:result.currency,currencyDisplay:'code',minimumFractionDigits:result.digits,maximumFractionDigits:result.digits}).format(v);
    $('pricing-main-price').textContent=fmt(result.listPrice);
    $('pricing-main-cny').textContent='约 ¥ '+amount(result.listPrice/fx,'CNY')+' CNY';
    if($('pricing-hero-tax-note')){
      if(result.goodsTaxTreatment==='outside' && result.goodsTax>0){
        $('pricing-hero-tax-note').textContent='买家实付含税成交总额 '+fmt(result.buyerTotal)+'（含价外商品税 '+amount(result.goodsTax)+' '+result.currency+'）';
        $('pricing-hero-tax-note').hidden=false;
      }else{$('pricing-hero-tax-note').hidden=true;$('pricing-hero-tax-note').textContent='';}
    }
    const baseFixed=result.purchase+result.firstLegShipping+result.lastLegShipping+result.other;
    const importTaxInCost=result.goodsTaxTreatment==='included'&&result.cost-baseFixed>1e-6;
    const feesSum=result.fees.reduce((s,f)=>s+f.amount,0);
    const priceTaxInFee=result.goodsTaxTreatment==='included'&&result.feeTotal-feesSum-result.serviceTaxExtra>1e-6;
    if($('pricing-breakdown-bar')&&result.salePrice>0){
      const costPct=Math.max(0,Math.min(100,result.cost/result.salePrice*100)),feePct=Math.max(0,Math.min(100-costPct,result.feeTotal/result.salePrice*100)),profitPct=Math.max(0,100-costPct-feePct);
      $('pricing-breakdown-bar').innerHTML='<div class="pb-labels"><span>'+(importTaxInCost?'成本含进口税 ':'固定成本 ')+costPct.toFixed(1)+'%</span><span>'+(priceTaxInFee||result.serviceTaxExtra>0?'费用及税项 ':'平台费率 ')+feePct.toFixed(1)+'%</span><span>净利润 '+profitPct.toFixed(1)+'%</span></div><div class="pb-track"><span class="pb-cost" style="width:'+costPct.toFixed(1)+'%"></span><span class="pb-fee" style="width:'+feePct.toFixed(1)+'%"></span><span class="pb-profit" style="width:'+profitPct.toFixed(1)+'%"></span></div>';
    }
    const totalsRows=[['折后商品成交价'+(result.goodsTaxTreatment==='outside'?'（商家净成交）':''),result.salePrice]];
    if(result.goodsTaxTreatment==='outside')totalsRows.push(['买家实付总额（含价外税）',result.buyerTotal]);
    totalsRows.push(['单件净利润',result.profit],['保本商品成交价',result.breakEvenPrice]);
    $('pricing-totals').innerHTML=totalsRows.map(([label,value])=>row(label,value,fx)).join('');
    const costRows=[['产品采购成本',result.purchase],['头程运费',result.firstLegShipping],['尾程运费',result.lastLegShipping],['每件其他成本',result.other]];
    if(importTaxInCost)costRows.push(['商品进口税（计入成本 · '+result.taxRuleLabel+'）',result.goodsTax],['固定成本合计',result.cost]);
    for(const f of result.fees)costRows.push([f.label,f.amount]);
    if(result.serviceTaxExtra>0)costRows.push(['平台附加服务税（按佣金与手续费）',result.serviceTaxExtra]);
    if(priceTaxInFee)costRows.push(['商品税（价内分离 · '+result.taxRuleLabel+'）',result.goodsTax]);
    costRows.push(['比例扣除费用小计',result.feeTotal]);
    if(result.goodsTaxTreatment==='outside')costRows.push(['代收商品税（价外买家另付 · '+result.taxRuleLabel+'）',result.goodsTax]);
    $('pricing-costs').innerHTML=costRows.map(([label,value])=>row(label,value,fx)).join('');
    $('pricing-ratios').textContent='实际售价利润率 '+amount(result.margin,'CNY')+'% · 成本加价率 '+amount(result.markup,'CNY')+'%。'+(result.weight?'包裹重量 '+num(result.weight)+' g。':'')+taxSummaryText(result)+'。';
  });
  $('pricing-export').addEventListener('click',()=>{
    if(!lastResult)return;
    const r=lastResult,fx=r.exchangeRate;
    const rows=[['项目',r.currency,'CNY'],...[
      ['建议标价（折扣前）',r.listPrice],['折后成交价',r.salePrice],...(r.goodsTaxTreatment==='outside'?[['买家实付总额（含价外税）',r.buyerTotal]]:[]),['单件净利润',r.profit],['保本成交价',r.breakEvenPrice],
      ['采购成本',r.purchase],['头程运费',r.firstLegShipping],['尾程运费',r.lastLegShipping],['其他成本',r.other],['固定成本合计',r.cost],...r.fees.map(f=>[f.label,f.amount]),['平台附加服务税',r.serviceTaxExtra],['商品税（'+r.taxRuleLabel+'）',r.goodsTax],['比例扣除费用小计',r.feeTotal]
    ].map(([label,value])=>[label,Number(value).toFixed(r.digits),(Number(value)/fx).toFixed(2)]),[],['输入参数','值'],['模板名称',$('price-name').value],...Object.entries(r.input).map(([key,value])=>[key==='discount'?'折扣（%）':key,value]),['汇率模式',fxMode],['参考汇率来源日期',fxMode==='auto'?selectedFx()?.rate_date||'未知':'手动'],[],['税费说明',taxSummaryText(r)]];
    download(r.market+'-pricing-'+localDay()+'.csv','\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  });
  function selectedFx(){const currency=target().currency;return reference.rates?.[currency] || (currency==='SGD'?reference.fx:null);}
  function drawTaxes(){
    const policy=taxPolicy();
    $('pricing-goods-tax-label').textContent=policy?.goods_label||'商品税依据待补充';
    $('pricing-goods-tax-note').textContent=policy?.goods_note||'';
    $('pricing-service-tax-label').textContent=policy?.service_label||'平台服务税依据待补充';
    $('pricing-service-tax-note').textContent=policy?.service_note||'';
    const ruleSelect=$('price-taxGoodsRule'),modeSelect=$('price-taxGoodsMode'),serviceSelect=$('price-taxServiceMode'),importWrap=$('pricing-tax-import-wrap'),importInput=$('price-taxImportBase');
    const rules=policy?.goods_rules||[],policyKey=(policy?.market||target().code)+'|'+rules.map(r=>r.id+':'+r.rate+':'+r.basis).join(',');
    if(ruleSelect && ruleSelect.dataset.policyKey!==policyKey){
      const currentRule=ruleSelect.value;
      ruleSelect.replaceChildren(new Option('请选择适用商品税种',''));
      for(const r of rules)ruleSelect.add(new Option(r.label+'（'+r.rate+'% · '+(r.basis==='import'?'按海关计税基础':'按价内/成交口径')+'）',r.id));
      ruleSelect.value=rules.some(r=>r.id===currentRule)?currentRule:'';
      ruleSelect.dataset.policyKey=policyKey;
    }
    const mode=modeSelect?.value||'';
    if(mode==='excluded'){
      if(ruleSelect)ruleSelect.disabled=true;
    }else{
      if(ruleSelect){
        ruleSelect.disabled=!rules.length;
        if((mode==='included'||mode==='outside')&&!ruleSelect.value&&rules.length===1)ruleSelect.value=rules[0].id;
      }
    }
    const activeRule=mode==='excluded'?null:rules.find(r=>r.id===ruleSelect?.value);
    const needImport=!!activeRule&&activeRule.basis==='import';
    if(importWrap)importWrap.hidden=!needImport;
    if(importInput)importInput.disabled=!needImport;
    const exclusiveOption=$('pricing-service-exclusive-option');
    const hasServiceRate=typeof policy?.service_rate==='number'&&Number.isFinite(policy.service_rate);
    if(exclusiveOption){
      exclusiveOption.disabled=!hasServiceRate;
      exclusiveOption.textContent=hasServiceRate?'税前费率：仅对佣金与交易手续费补算 '+policy.service_rate+'% 服务税':'税前费率：本国无统一附加税率，请按账单填含税费率';
      if(!hasServiceRate&&serviceSelect?.value==='exclusive')serviceSelect.value='';
    }
    const badge=$('pricing-tax-active-badge');
    if(badge){
      const confirmed=$('price-taxConfirmed')?.checked;
      const modeText={included:'价内税',outside:'价外税',excluded:'不纳入商品税'}[mode]||'待选口径';
      badge.textContent=(confirmed?'已确认 · ':'待确认 · ')+modeText+(activeRule?' · '+activeRule.rate+'%':'');
    }
    const status=$('pricing-tax-status');status.replaceChildren();
    for(const part of ['goods','service']){
      const label=part==='goods'?'商品税':'平台服务税',check=reference.tax_checks?.[target().code]?.[part];
      const line=document.createElement('p');line.className='fine';appendCheck(line,check,label,policy?.checked_at);status.append(line);
      const sources=policy?.[part+'_sources']||[];
      for(const source of sources){const link=document.createElement('a');try{const u=new URL(source.url);if(u.protocol!=='https:')continue;link.href=u.href;link.target='_blank';link.rel='noopener noreferrer';link.textContent=source.title+' ';line.append(link);}catch{}}
    }
  }
  function appendFreightSources(element,freight){
    const a=document.createElement('a');a.href=freight.source_url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=' 查看官方来源';element.append(a);
    if(/^reference-sources\/tiktok-sea-\d{8}(?:-[a-f0-9]{12})?\.xlsx$/.test(freight.source_file)){const file=document.createElement('a');file.href=new URL(freight.source_file,marketNavigationUrl('SG',location.href,staticSite,currentMarket.code,7));file.textContent=' 下载官方原表';file.setAttribute('download','');element.append(file);}
  }
  function appendCheck(element,check,label,previous){
    const time=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'尚无记录';
    if(check?.status==='verified')element.append(label+'最近核对：'+time(check.verified_at)+'（北京时间）。');
    else if(check)element.append(label+'本次未确认更新：'+(check.message||check.status)+'；保留此前资料，最近核对 '+time(check.verified_at||previous)+'。');
    else element.append(label+'最近核对：'+time(previous)+'；等待每日脚本联网核对。');
    for(const related of check?.related_sources||[]){try{const u=new URL(related.url);if(u.protocol==='https:'){const a=document.createElement('a');a.href=u.href;a.textContent=' 官方税率依据 ';a.target='_blank';a.rel='noopener noreferrer';element.append(a);}}catch{}}
    if(check?.source_url){try{const u=new URL(check.source_url);if(u.protocol==='https:'){const a=document.createElement('a');a.href=u.href;a.textContent=' 本次官方核对来源 ';a.target='_blank';a.rel='noopener noreferrer';element.append(a);}}catch{}}
  }
  function showReference() {
    $('pricing-fx-mode').value=fxMode;$('price-exchangeRate').readOnly=fxMode==='auto';
    const fx=selectedFx(),currency=target().currency;
    const valid=fx?.base==='CNY'&&fx?.quote===currency&&Number.isFinite(fx.rate)&&fx.rate>0&&Number.isFinite(fx.inverse)&&fx.inverse>0;
    if(fxMode==='auto') {
      const next=valid?String(Number(fx.rate.toPrecision(12))):'';
      if($('price-exchangeRate').value!==next){$('price-exchangeRate').value=next;invalidate('汇率已更新，请重新计算。');}
    }
    const info=$('pricing-fx-info');info.replaceChildren();
    info.append(valid?'1 CNY = '+Number(fx.rate.toPrecision(10))+' '+currency+'；1 '+currency+' = '+Number(fx.inverse.toPrecision(8))+' CNY。源日期 '+fx.rate_date+'，获取于 '+new Date(fx.fetched_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'。':'暂无 '+currency+' 有效参考汇率，可切换手动填写。');
    if(valid){try{const u=new URL(fx.source_url);if(u.protocol==='https:'&&['www.chinamoney.com.cn','api.frankfurter.dev'].includes(u.hostname)){const link=document.createElement('a');link.href=u.href;link.textContent=' '+fx.source+' 来源';link.target='_blank';link.rel='noopener noreferrer';info.append(link);}}catch{}}
    info.append(' 随每日采集更新，计划北京时间 '+String(schedule.hour).padStart(2,'0')+':'+String(schedule.minute).padStart(2,'0')+' 开始；页面每分钟核对网站已发布参考值，非实时成交或结算汇率。');
    const error=reference.fx_errors?.[currency] || (currency==='SGD'?reference.fx_error:null);
    if(error)info.append(' 最近获取失败，正在保留上次有效值：'+error);
    if(valid&&Date.now()-Date.parse(fx.fetched_at)>36*3600000)info.append(staticSite?' 当前参考值已超过一天，请手动填写最新结算汇率。':' 当前获取记录已超过一天，请检查自动任务。');
    if(fxMode==='manual')info.append(' 当前使用你手动填写的结算汇率。');
  }
  function drawFreight() {
    const info=$('pricing-freight-info');info.replaceChildren();
    $('pricing-calculate').disabled=!card;
    if(!card){const raw=reference.freights?.[target().code]||pricingData.freights?.[target().code],conflict=raw?.verification_status==='conflict';info.textContent=conflict?raw.conflict+' 文件版本 '+raw.version+'，国家子表生效日 '+raw.sheet_effective_date+'。':target().name+'：尚无已核验的官方头程价卡。';if(conflict){for(const e of raw.conflict_examples||[])info.append(' '+e.weight_g+'g：汇总公式 '+e.summary_formula_amount+' '+raw.currency+'，'+e.cell+' 原值 '+e.country_sheet_amount+' '+raw.currency+'。');appendFreightSources(info,raw);}$('price-firstLegShipping').value=conflict?'价卡冲突，暂停报价':'待补充官方价卡';$('pricing-head-label').textContent='头程运费（'+(conflict?'待核实':'待补充')+' · 只读）';$('pricing-freight-quote').textContent='当前站点暂停报价，不能使用其他国家运费或 AI 推测金额。';$('pricing-result-empty').querySelector('h3').textContent=target().name+(conflict?'官方价卡存在冲突，待核实':'官方头程价卡待补充');return;}
    info.append(card.route+' · '+card.service+'；文件版本 '+card.version+'，原表标注生效日 '+card.sheet_effective_date+'。'+card.first_weight_g+'g 起价 '+card.currency+' '+amount(card.first_price)+'，每续 '+card.step_g+'g 加 '+card.currency+' '+amount(card.step_price)+'。');
    appendFreightSources(info,card);
    info.append(' '+card.note+' ');appendCheck(info,reference.freight_checks?.[target().code],'官方价卡',card.checked_at);
    const rawWeight=$('price-weight').value,weight=Number(rawWeight);
    const quote=quoteFreight(card,weight),head=$('price-firstLegShipping'),label=$('pricing-head-label');
    if(quote&&quote.currency===target().currency) {
      head.value=amount(quote.amount);label.textContent='头程运费（官方价卡 · 自动计算）';
      $('pricing-freight-quote').textContent='当前重量参考头程：'+quote.currency+' '+amount(quote.amount)+'（计费重 '+quote.billed_weight_g+'g，文件版本 '+quote.version+'）。';
      if(lastQuoteWeight!==weight){lastQuoteWeight=weight;try{localStorage.setItem(freightReferenceKey,JSON.stringify({route:card.route,service:card.service,weight_g:weight}));}catch{}}
    } else if(rawWeight==='') {
      const previous=lastQuoteWeight!=null?quoteFreight(card,lastQuoteWeight):null;
      if(previous){
        head.value=amount(previous.amount);label.textContent='头程运费（上次 '+lastQuoteWeight+'g 报价 · 只读）';
        $('pricing-freight-quote').textContent='上次 '+lastQuoteWeight+'g 的官方头程参考：'+previous.currency+' '+amount(previous.amount)+'（按当前文件版本 '+card.version+' 计算）。当前重量未填写，此金额仅供查看，不能直接用于本次售价试算。';
      }else{
        head.value='首重 '+card.first_weight_g+'g：'+card.first_price+'；续重 '+card.step_g+'g：'+card.step_price;
        label.textContent='头程运费（官方计费标准 · 只读）';
        $('pricing-freight-quote').textContent='官方计费标准保留显示；请填写当前包裹重量，自动计算对应头程金额。';
      }
    }else{
      head.value='重量不在价卡范围内';label.textContent='头程运费（官方价卡 · 自动计算）';
      $('pricing-freight-quote').textContent='请填写大于 0 且不超过 '+card.max_weight_g+'g 的当前重量，不能使用上次报价替代。';
    }
  }
  $('pricing-fx-mode').addEventListener('change',()=>{const next=$('pricing-fx-mode').value;if(next===fxMode)return;fxMode=next;document.body.dataset.pricingEditing='true';showReference();invalidate();});
  async function refreshReference(){
    if(document.hidden||section!=='pricing'||!['http:','https:'].includes(location.protocol))return;
    try {const response=await fetch(new URL('/pricing-reference.json',location.href),{cache:'no-store',signal:AbortSignal.timeout(5000)});if(response.ok){
      const next=await response.json();if(!next||typeof next!=='object'||!next.rates)return;
      const before=JSON.stringify(card);reference=next;card=verifiedCard(target().code);
      showReference();drawTaxes();drawFreight();if(before!==JSON.stringify(card))invalidate('官方价卡已更新，请重新计算。');
    }}catch{}
  }
  function showProductReference(ref){
    const box=$('pricing-product-ref');if(!box)return;
    if(!ref||!ref.product){box.hidden=true;$('pricing-product-ref-name').textContent='';$('pricing-product-ref-meta').textContent='';return;}
    const code=ref.market||target().code;
    if(target().code!==code){
      fxMode='auto';applyValues(defaultsForMarket(code));$('price-name').value='';templateOptions();
      $('pricing-template-status').textContent='已切换至'+target().name+'（来自榜单试算入口），请填写成本与税费口径。';
    }
    const p=ref.product;
    $('pricing-product-ref-market').textContent='榜单参考 · '+target().name+'（'+target().currency+'）';
    $('pricing-product-ref-name').textContent=p.name_zh?p.name_zh+'（'+p.name+'）':p.name;
    const parts=[];
    if(p.price_range)parts.push('源站售价：'+p.price_range);
    if(p.gmv_text)parts.push('GMV：'+p.gmv_text);
    if(p.ctr_text)parts.push('点击率：'+p.ctr_text);
    if(p.category)parts.push('类目：'+p.category);
    $('pricing-product-ref-meta').textContent=parts.join(' · ')||'来源：当前站点热卖榜';
    box.hidden=false;
    $('pricing-panel')?.scrollIntoView({behavior:'smooth',block:'start'});
    $('price-purchase')?.focus({preventScroll:true});
  }
  $('pricing-product-ref-clear')?.addEventListener('click',()=>showProductReference(null));
  window.__applyPricingProductRef=showProductReference;
  if(window.__pendingPricingProduct){const pending=window.__pendingPricingProduct;window.__pendingPricingProduct=null;showProductReference(pending);}
  if(!deferredAssets)refreshReference();
  setInterval(refreshReference,60000);
  window.addEventListener('hashchange',refreshReference);
  if(staticSite)return;
  let researchPolling=false;
  function showResearch(job){
    if((job.market||'SG')!==target().code){$('pricing-research-start').disabled=job.status==='running';$('pricing-research-status').textContent=job.status==='running'?'其他站点的物流检索正在进行，请完成后为当前站点重新检索。':'当前保存的是其他站点的物流检索，请为'+target().name+'重新输入问题。';return;}
    $('pricing-research-status').textContent=job.step+(job.error?'：'+job.error:'');
    $('pricing-research-start').disabled=job.status==='running';
    if(job.status!=='ok')return;
    const question=$('pricing-research-question').value;
    if(question && job.question && job.question!==question){$('pricing-research-status').textContent='已保存上次检索，请点击按钮分析当前问题。';return;}
    if(!question && job.question)$('pricing-research-status').textContent='上次联网解读：'+job.question;
    $('pricing-research-answer').textContent=job.result.summary+'\n\n'+job.result.notes.join('\n');
    const sources=$('pricing-research-sources');sources.replaceChildren();
    sources.append('联网检索于 '+new Date(job.result.searched_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'；本机模型 '+job.result.model+'。');
    for(const source of job.result.sources){try{const u=new URL(source.url);if(u.protocol!=='https:'||!['seller.tiktokglobalshop.com','seller.tiktokshopglobalselling.com','seller-sg.tiktok.com'].includes(u.hostname))continue;const link=document.createElement('a');link.href=u.href;link.textContent=source.title;link.target='_blank';link.rel='noopener noreferrer';sources.append(link);}catch{}}
  }
  async function pollResearch(){
    if(researchPolling)return;researchPolling=true;
    try{const response=await fetch('/api/freight-research',{cache:'no-store',signal:AbortSignal.timeout(5000)});const job=await response.json();showResearch(job);if(job.status==='running')setTimeout(pollResearch,3000);}catch{$('pricing-research-status').textContent='本地网页服务暂不可连接，请确认 npm run web 正在运行。';$('pricing-research-start').disabled=false;}finally{researchPolling=false;}
  }
  $('pricing-research-start').addEventListener('click',async()=>{
    $('pricing-research-answer').textContent='';$('pricing-research-sources').replaceChildren();
    if(!['http:','https:'].includes(location.protocol)){$('pricing-research-status').textContent='联网解读请使用本机网页 http://127.0.0.1:8765/latest.html#pricing；离线文件仍可计算。';return;}
    $('pricing-research-start').disabled=true;$('pricing-research-status').textContent='正在发起联网检索…';
    try {const response=await fetch('/api/freight-research',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:$('pricing-research-question').value,market:target().code}),signal:AbortSignal.timeout(5000)});const job=await response.json();if(!response.ok&&response.status!==409)throw new Error(job.error||'服务不可用');showResearch(job);setTimeout(pollResearch,1000);}catch(error){$('pricing-research-start').disabled=false;$('pricing-research-status').textContent='未启动联网解读：'+error.message+'。请确认 npm run web 正在运行。';}
  });
  $('pricing-research-question').addEventListener('input',()=>{document.body.dataset.pricingEditing='true';$('pricing-research-answer').textContent='';$('pricing-research-sources').replaceChildren();$('pricing-research-status').textContent='问题已修改，请重新联网检索。';});
  if(['http:','https:'].includes(location.protocol))pollResearch();
}
let initializingPricing=false,pricingReady=false;
async function initPricingWhenVisible() {
  if(section!=='pricing')return;
  if(pricingReady){
    if(window.__pendingPricingProduct&&typeof window.__applyPricingProductRef==='function'){const pending=window.__pendingPricingProduct;window.__pendingPricingProduct=null;window.__applyPricingProductRef(pending);}
    return;
  }
  if(initializingPricing)return;
  const status=$('pricing-load-status'),panel=$('pricing-panel');
  initializingPricing=true;
  try{
    if(!pricingData && deferredAssets){
      panel.inert=true;status.hidden=false;
      status.querySelector('span').textContent='正在加载汇率、运费和税费资料…';status.querySelector('button').hidden=true;
      const data=await fetchPageData(deferredAssets.pricing);
      if(!Array.isArray(data?.markets) || !data.reference)throw new Error('定价资料无效');
      pricingData=data;
    }
    initPricing();pricingReady=true;
    panel.inert=false;if(status)status.hidden=true;
    if(window.__pendingPricingProduct&&typeof window.__applyPricingProductRef==='function'){const pending=window.__pendingPricingProduct;window.__pendingPricingProduct=null;window.__applyPricingProductRef(pending);}
  }catch(error){
    if(!status)throw error;
    status.querySelector('span').textContent='定价资料加载失败。';
    status.querySelector('button').hidden=false;status.hidden=section!=='pricing';
  }finally{initializingPricing=false;}
}
$('pricing-load-status')?.querySelector('button').addEventListener('click',initPricingWhenVisible);
window.addEventListener('hashchange',initPricingWhenVisible);
initPricingWhenVisible();
