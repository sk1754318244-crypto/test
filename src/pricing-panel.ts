import {MARKETS,marketInfo} from './markets.ts';
// 复用既有设计系统；金额与官方运费按定价站点隔离。
export function pricingPanel(scheduleTime="07:30", staticSite=false,code='SG') {
  const market=marketInfo(code),currency=market.currency;
  const units=`<span data-pricing-currency>${currency}</span>`;
  const numberField = (id: string, label: string, unit: string, options = "") => `<label class="pricing-field" for="price-${id}"><span>${label}</span><span class="pricing-input"><input id="price-${id}" name="${id}" type="number" min="0" step="any" inputmode="decimal" ${options}>${unit===currency?units:`<span>${unit}</span>`}</span></label>`;
  const freightField=(id:string,label:string,currencyField:string)=>`<label class="pricing-field" for="price-${id}"><span>${label}</span><span class="pricing-input"><input id="price-${id}" name="${id}" type="number" min="0" step="any" inputmode="decimal"><select id="price-${currencyField}" name="${currencyField}" aria-label="${label}币种"><option value="CNY">CNY</option><option value="${currency}">${currency}</option></select></span></label>`;
  return `<section id="pricing-panel" aria-label="定价计算器" hidden>
  <div class="pricing-layout">
    <form id="pricing-form" class="panel pricing-parameters" autocomplete="off" novalidate>
      <div class="section-head"><div><h2>定价参数配置</h2><p class="pricing-intro muted">填写单件成本与目标利润，试算<span id="pricing-target-name">${market.name}</span>站售价。${"汇率、官方头程与税费随每日采集核对，计划北京时间 "+scheduleTime+" 开始"}；平台费率按实际填写。</p></div><span class="badge" id="pricing-market-badge">${market.name} · ${currency}</span></div>
      <div class="pricing-top-cards">
        <div class="pricing-subcard"><label class="pricing-field" for="price-market"><span>定价站点 / 售价币种</span><select id="price-market" name="market">${MARKETS.map(m=>`<option value="${m.code}" ${m.code===code?'selected':''}>${m.name} · ${m.currency}</option>`).join('')}</select></label><p class="fine">切换定价站点会清空当前输入，已保存模板保留。官方价卡缺失或存在冲突时暂停报价。</p></div>
        <div class="pricing-subcard"><div class="pricing-template-bar"><label for="pricing-template">已保存模板<select id="pricing-template"><option value="">选择模板</option></select></label><button type="button" id="pricing-load">载入</button><button type="button" id="pricing-delete">删除模板</button></div><label class="pricing-field" for="price-name"><span>模板名称</span><input id="price-name" maxlength="64" placeholder="例如：宠物玩具 · 达人带货"></label></div>
      </div>
      <div id="pricing-product-ref" class="pricing-product-ref" hidden><div class="pricing-product-ref-copy"><span class="badge" id="pricing-product-ref-market">参考商品</span><strong id="pricing-product-ref-name"></strong><span id="pricing-product-ref-meta" class="fine"></span></div><button type="button" id="pricing-product-ref-clear" class="quiet">清除参考</button></div>
      <p id="pricing-storage" class="fine" role="status">刷新会清空输入，已保存模板保留且需手动载入（重新载入需再次确认税费条件）；使用计算器时暂停自动重载。不会上传数据。</p>
      <fieldset><legend><span class="step-pill">01</span> 商品与物流成本</legend><div class="pricing-grid">
        <label class="pricing-field" for="price-purchase"><span>产品采购价</span><span class="pricing-input"><input id="price-purchase" name="purchase" type="number" min="0" step="any" inputmode="decimal"><select id="price-purchaseCurrency" name="purchaseCurrency" aria-label="采购币种"><option value="CNY">CNY</option><option value="${currency}">${currency}</option></select></span></label>
        ${numberField("exchangeRate", "汇率：1 CNY =", currency, 'placeholder="手动填写汇率"')}
        <label class="pricing-field" for="price-firstLegShipping"><span id="pricing-head-label">头程运费（官方价卡 · 自动计算）</span><span class="pricing-input"><input id="price-firstLegShipping" type="text" readonly aria-readonly="true" aria-describedby="pricing-freight-info pricing-freight-quote">${units}</span></label>
        ${freightField("lastLegShipping","尾程运费（每件商家成本）","lastLegCurrency")}
        ${numberField("otherCost", "每件其他成本（包材等）", "CNY")}
        ${numberField("weight", "包裹重量（必填，计算官方头程）", "g", 'required')}
      </div>
      <div class="pricing-reference-controls"><label for="pricing-fx-mode">汇率模式 <select id="pricing-fx-mode"><option value="auto">每日参考汇率</option><option value="manual">手动填写结算汇率</option></select></label><p id="pricing-fx-info" class="fine" role="status"></p></div>
      <div class="freight-reference"><h3 id="pricing-freight-title">官方头程参考 · 中国大陆 → ${market.name}</h3><p id="pricing-freight-info" class="fine"></p><p id="pricing-freight-quote" class="freight-quote" role="status">填写重量后自动计算官方头程。</p><p class="fine">头程金额与币种由对应站点的官方价卡确定，不可手动修改；重量变化后自动更新。尾程填写商家实际承担金额，不适用填 0。</p></div>
      </fieldset>
      <fieldset><legend><span class="step-pill">02</span> 利润模式与展示折扣</legend><div class="pricing-grid three-cols">
        <label class="pricing-field" for="price-profitMode"><span>利润方式</span><select id="price-profitMode" name="profitMode"><option value="margin">售价利润率</option><option value="markup">成本加价率</option></select></label>
        ${numberField("target", "目标利润比例", "%")}
        ${numberField("discount", "折扣（100% 为原价）", "%", 'max="100"')}
      </div><p id="pricing-mode-note" class="fine"></p></fieldset>
      <fieldset><legend><span class="step-pill">03</span> 按比例收取的费用</legend>
        <div class="pricing-grid pricing-fees">
          ${numberField("commissionRate", "平台佣金费率", "%", 'max="100"')}
          ${numberField("transactionRate", "交易手续费率", "%", 'max="100"')}
          ${numberField("withdrawalRate", "提现手续费率", "%", 'max="100"')}
          ${numberField("affiliateRate", "达人佣金费率", "%", 'max="100"')}
          ${numberField("campaignRate", "活动费率", "%", 'max="100"')}
        </div><p class="fine">五项费率按折后商品成交价测算，不适用项目填 0。若平台佣金与手续费按税前填写且当前站点支持服务税补算，可在下方第 04 步选择另加平台服务税。</p>
      </fieldset>
      <fieldset class="pricing-tax-section"><legend><span class="step-pill">04</span> 五国税费试算与含税口径</legend>
        <div class="pricing-grid">
          <label class="pricing-field" for="price-taxGoodsMode"><span>商品税含税口径（VAT / GST / LVG）</span><select id="price-taxGoodsMode" name="taxGoodsMode"><option value="">请选择商品税含税口径</option><option value="included">价内税（标价/成交价含税，按价内公式计入）</option><option value="outside">价外税（商家售价不含税，买家结算另加税）</option><option value="excluded">不纳入商品税试算（免税门槛或另行核算）</option></select></label>
          <label class="pricing-field" for="price-taxGoodsRule"><span>官方商品税规则（按当前站点核验）</span><select id="price-taxGoodsRule" name="taxGoodsRule"><option value="">请选择适用商品税种</option></select></label>
          <div class="pricing-field" id="pricing-tax-import-wrap" hidden><label class="pricing-field" for="price-taxImportBase"><span>海关进口计税基础（当地币种，含关税/运费）</span><span class="pricing-input"><input id="price-taxImportBase" name="taxImportBase" type="number" min="0" step="any" inputmode="decimal" placeholder="填写已核定计税基础">${units}</span></label></div>
          <label class="pricing-field" for="price-taxServiceMode"><span>平台佣金与手续费含税口径</span><select id="price-taxServiceMode" name="taxServiceMode"><option value="">请选择平台费是否已含税</option><option value="included">已按含税费率填写（不再另加服务税）</option><option value="exclusive" id="pricing-service-exclusive-option">税前费率：仅对佣金与交易手续费补算服务税</option></select></label>
        </div>
        <div class="pricing-tax-confirm-row">
          <label class="pricing-tax-confirm" for="price-taxConfirmed"><input type="checkbox" id="price-taxConfirmed" name="taxConfirmed" value="confirmed"><span>我已按当前商品类目、货值门槛、进口方式及平台账单确认上述税费适用条件（每次载入模板后需重新勾选确认）</span></label>
          <button type="button" id="pricing-tax-preset-free" class="quiet">一键填为：不纳入商品税 + 已含税费率</button>
        </div>
        <div class="official-tax-summary pricing-tax-reference">
          <div class="official-tax-head"><span>官方税费政策依据 · 每日核验</span><span class="badge" id="pricing-tax-active-badge">待选择税费口径</span></div>
          <div class="official-tax-value"><strong id="pricing-goods-tax-label"></strong><p id="pricing-goods-tax-note" class="fine"></p><span id="pricing-service-tax-label"></span><p id="pricing-service-tax-note" class="fine"></p></div>
          <details><summary>官方来源与每日核对记录</summary><div id="pricing-tax-status"></div></details>
        </div>
      </fieldset>
      <div class="pricing-actions"><button type="button" id="pricing-save">保存为模板</button><button type="button" id="pricing-reset" class="quiet">清空输入</button><button type="submit" class="active" id="pricing-calculate">计算售价</button></div>
      <p id="pricing-template-status" role="status" class="fine"></p>
    </form>
    <aside class="panel pricing-results" aria-label="售价试算结果">
      <div class="section-head"><h2>售价试算</h2><span class="badge">单件 · 双币种</span></div>
      <p id="pricing-error" role="alert" class="pricing-error" hidden></p>
      <div id="pricing-result-empty" class="pricing-empty"><h3>填好参数，开始试算</h3><p>输入采购成本、汇率和目标利润，并确认税费适用口径；不适用费用填 0。</p></div>
      <div id="pricing-result" hidden>
        <div class="pricing-hero"><span id="pricing-main-caption">建议标价（折扣前）</span><strong id="pricing-main-price"></strong><span id="pricing-main-cny"></span><span id="pricing-hero-tax-note" class="pricing-hero-note" hidden></span></div>
        <div class="pricing-breakdown-bar" id="pricing-breakdown-bar" aria-label="成交价结构占比"></div>
        <table class="pricing-summary"><caption>计算结果</caption><thead><tr><th scope="col">项目</th><th scope="col" data-pricing-currency>${currency}</th><th scope="col">CNY</th></tr></thead><tbody id="pricing-totals"></tbody></table>
        <table class="pricing-summary"><caption>成本、费率与税费明细</caption><thead><tr><th scope="col">项目</th><th scope="col" data-pricing-currency>${currency}</th><th scope="col">CNY</th></tr></thead><tbody id="pricing-costs"></tbody></table>
        <p id="pricing-ratios" class="pricing-ratios"></p><div class="pricing-export-row"><button type="button" id="pricing-export" class="quiet">导出本次试算 CSV</button></div>
      </div>
      <details class="pricing-formula"><summary>计算口径与公式</summary>
        <p>固定成本 C = 采购价 + 头程运费 + 尾程运费 + 其他成本（若选择“进口计税基础 + 价内税”，再加进口税额；统一换算${units}）。利润 = 折后商家成交价 P − C − 比例扣除总额 F。</p>
        <p>比例扣除总额 F = 五项费率之和 + 平台附加服务税（仅当选择税前费率时，对平台佣金与交易手续费乘以本站服务税率）+ 价内商品税占比 r÷(1+r)（仅按成交价计税且选价内税时）。选择价外税时，商家收入仍按 P 核算，买家实付总额 = P + 商品税。</p>
        <p>售价利润率 m：P = C ÷ (1 − f − m)。成本加价率 u：P = C × (1 + u) ÷ (1 − f)。建议标价 = P ÷ 折扣系数。</p>
        <p>标价按当地货币最小单位向上取整，折后成交价四舍五入后再核算费用、税费与利润。越南盾按整数显示，其他货币保留两位小数；明细可能有舍入尾差。</p>
      </details>
      ${staticSite?"<section class=\"freight-research\"><h3>官方物流资料</h3><p class=\"fine\">本页可使用已发布价卡计算运费。DeepSeek 联网解读需在本机网页使用。</p></section>":`<section class="freight-research"><h3>DeepSeek 联网查官方物流</h3><label class="pricing-field" for="pricing-research-question"><span>物流问题（只检索公开官方资料）</span><input id="pricing-research-question" maxlength="180" autocomplete="off" placeholder="例如：中国大陆直邮新加坡头程运费"></label><button type="button" id="pricing-research-start" class="quiet">联网搜索并用本机 DeepSeek 解读</button><p id="pricing-research-status" class="fine" role="status"></p><div id="pricing-research-answer" class="ai-summary"></div><div id="pricing-research-sources"></div><p class="fine">只发送物流问题给搜索引擎，采购价、利润和模板不外传。运费按原始价卡展示，AI 仅解释资料。</p></section>`}
    </aside>
  </div></section>`;
}
