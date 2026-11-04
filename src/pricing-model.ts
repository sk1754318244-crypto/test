import { quoteFreight } from "./freight-model.ts";
import type { FreightCard,ShopCurrency } from "./freight-model.ts";
import type {TaxPolicy} from './tax-policy.ts';

// 版本1/2用“折”，版本3用成交价占标价的百分比；仅按版本迁移，避免重复放大。
export function migratePricingDiscount(raw: Record<string, unknown> | null | undefined, version: number) {
  const result={...raw};
  if(version<3 && (typeof result.discount==="number" || typeof result.discount==="string" && result.discount.trim()!=="" && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(result.discount.trim()))) {
    const value=Number(result.discount);
    if(Number.isFinite(value))result.discount=String(Number((value*10).toFixed(8)));
  }
  return result;
}
export function migratePricingTemplate(raw:Record<string,unknown>|null|undefined,version:number){
  const result=migratePricingDiscount(raw,version);
  if(version<5)result.market='SG';
  if(version<6){result.taxGoodsRule='';result.taxGoodsMode='';result.taxServiceMode='';result.taxImportBase='';}
  result.taxConfirmed='';
  return result;
}

export type PricingInput = {
  market?:string;
  purchase: string | number;
  purchaseCurrency: "CNY" | ShopCurrency;
  exchangeRate: string | number;
  lastLegShipping: string | number;
  lastLegCurrency: "CNY" | ShopCurrency;
  otherCost: string | number;
  weight: string | number;
  profitMode: "margin" | "markup";
  target: string | number;
  discount: string | number;
  commissionRate: string | number;
  transactionRate: string | number;
  withdrawalRate: string | number;
  affiliateRate: string | number;
  campaignRate: string | number;
  taxGoodsRule?:string;
  taxGoodsMode?:string;
  taxServiceMode?:string;
  taxImportBase?:string|number;
  taxConfirmed?:string;
};

// 与 quoteFreight 一起嵌入网页；头程只读官方价卡，忽略模板或外部输入中的头程金额。
// 税率只取核验后的本站规则；价内税、价外税、进口计税基础与平台已含税分别处理。
export function calculatePricing(input: PricingInput, card: FreightCard | null,taxPolicy:TaxPolicy|null=null) {
  const market=input.market ?? 'SG';
  const currencies:Record<string,ShopCurrency>={SG:'SGD',MY:'MYR',VN:'VND',TH:'THB',PH:'PHP'};
  const currency=Object.hasOwn(currencies,market)?currencies[market]:undefined,digits=currency==='VND'?0:2,factor=10**digits;
  const labels = {
    purchase: "采购价", exchangeRate: "汇率", lastLegShipping:"尾程运费", otherCost: "每件其他成本",
    weight: "包裹重量", target: "目标利润比例", discount: "折扣",
    commissionRate: "平台佣金费率", transactionRate: "交易手续费率", withdrawalRate: "提现手续费率",
    affiliateRate: "达人佣金费率", campaignRate: "活动费率"
  };
  const errors: { field: string; message: string }[] = [];
  const values: Record<string, number> = {};
  for (const [key, label] of Object.entries(labels)) {
    const raw = input[key as keyof PricingInput];
    const value = typeof raw === "number" ? raw : typeof raw === "string" && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim()) ? Number(raw) : NaN;
    values[key] = value;
    if (!Number.isFinite(value) || value < 0) errors.push({ field: key, message: key==="weight"?"请填写当前包裹重量，不能用上次官方报价代替当前重量试算。":label + "请填写不小于零的数字；不适用费用请填 0。" });
  }
  const n = (key: string) => values[key]!;
  let goodsRule:TaxPolicy['goods_rules'][number]|undefined,goodsRate=0,serviceRate=0,importBase=0;
  const taxEnabled=taxPolicy!==null || ['taxGoodsRule','taxGoodsMode','taxServiceMode'].some(k=>Object.hasOwn(input,k));
  if(taxEnabled){
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if(!taxPolicy || taxPolicy.market!==market)errors.push({field:'market',message:'缺少当前国家的官方税费依据，暂停试算。'});
    if(input.taxConfirmed!=='confirmed')errors.push({field:'taxConfirmed',message:'请先按当前商品类目、货值、进口方式及账单确认税费适用条件。'});
    if(!['included','outside','excluded'].includes(input.taxGoodsMode||''))errors.push({field:'taxGoodsMode',message:'请选择商品税的含税口径。'});
    if(!['included','exclusive'].includes(input.taxServiceMode||''))errors.push({field:'taxServiceMode',message:'请选择平台佣金及交易手续费是否已含税。'});
    goodsRule=taxPolicy?.goods_rules.find(rule=>rule.id===input.taxGoodsRule);
    if(input.taxGoodsMode!=='excluded'){
      if(!goodsRule || !Number.isFinite(goodsRule.rate) || goodsRule.rate<0 || goodsRule.rate>100 || !['price','import'].includes(goodsRule.basis))errors.push({field:'taxGoodsRule',message:'请选择已核实适用的官方商品税种。'});
      else if(goodsRule.valid_until && today>goodsRule.valid_until || goodsRule.effective_from && today<goodsRule.effective_from)errors.push({field:'taxGoodsRule',message:'所选商品税规则不在当前有效期内，请核对新的官方政策。'});
      else{goodsRate=goodsRule.rate/100;if(goodsRule.basis==='import'){
        const raw=input.taxImportBase;importBase=typeof raw==='number'?raw:typeof raw==='string'&&/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim())?Number(raw):NaN;
        if(!Number.isFinite(importBase)||importBase<=0)errors.push({field:'taxImportBase',message:'请填写当地币种的已核定进口计税基础，不能用采购价或售价自动替代。'});
      }}
    }
    if(input.taxServiceMode==='exclusive'){
      if(!taxPolicy || typeof taxPolicy.service_rate!=='number' || !Number.isFinite(taxPolicy.service_rate) || taxPolicy.service_rate<0 || taxPolicy.service_rate>100)errors.push({field:'taxServiceMode',message:'当前国家未核实统一的平台附加税率，请改填账单上的含税费率。'});
      else if(taxPolicy.service_valid_until && today>taxPolicy.service_valid_until)errors.push({field:'taxServiceMode',message:'平台税率已超过已核验有效期，请核对新政策。'});
      else serviceRate=taxPolicy.service_rate/100;
    }
  }
  if(!currency)errors.push({field:'market',message:'定价站点无效。'});
  for(const key of ["purchaseCurrency","lastLegCurrency"] as const) if (!["CNY", currency].includes(input[key])) errors.push({ field: key, message: "采购或运费币种必须为 CNY 或当前站点币种。" });
  if (!["margin", "markup"].includes(input.profitMode)) errors.push({ field: "profitMode", message: "利润方式无效。" });
  if (n("exchangeRate") <= 0) errors.push({ field: "exchangeRate", message: "汇率必须大于 0，方向为 1 CNY = 多少 "+(currency||'当地货币')+"。" });
  if (n("discount") <= 0 || n("discount") > 100) errors.push({ field: "discount", message: "折扣须大于 0% 且不超过 100%；100% 为原价，80% 为八折。" });
  if (input.profitMode === "margin" && n("target") >= 100) errors.push({ field: "target", message: "售价利润率须小于 100%。" });
  const rates = ["commissionRate", "transactionRate", "withdrawalRate", "affiliateRate", "campaignRate"] as const;
  const feeLabels = { commissionRate:"平台佣金", transactionRate:"交易手续费", withdrawalRate:"提现手续费", affiliateRate:"达人佣金", campaignRate:"活动费" };
  for (const key of rates) if (n(key) > 100) errors.push({ field: key, message: labels[key] + "不能超过 100%。" });
  if (errors.length) return { ok: false as const, errors };
  if(!card || (card.market ?? 'SG')!==market || card.currency!==currency)return {ok:false as const,errors:[{field:'market',message:'当前站点官方头程价卡待补充，暂不能报价；不能套用其他国家运费。'}]};
  if(card.verification_status==='conflict')return {ok:false as const,errors:[{field:'market',message:'官方头程价卡的原始数据存在冲突，核实前暂停报价。'}]};
  const official=quoteFreight(card,n("weight"));
  if(!official) return {ok:false as const,errors:[{field:"weight",message:"重量不在当前官方价卡范围内，无法计算头程运费。"}]};

  const fx = n("exchangeRate"), target = n("target") / 100;
  const purchase = input.purchaseCurrency === "CNY" ? n("purchase") * fx : n("purchase");
  const firstLegShipping=official.amount;
  const lastLegShipping=n("lastLegShipping")*(input.lastLegCurrency==="CNY"?fx:1);
  const other = n("otherCost") * fx;
  const importTax=goodsRule?.basis==='import'?importBase*goodsRate:0;
  const goodsTaxCost=input.taxGoodsMode==='included'&&goodsRule?.basis==='import'?importTax:0;
  const goodsFraction=input.taxGoodsMode==='included'&&goodsRule?.basis==='price'?goodsRate/(1+goodsRate):0;
  const cost = purchase + firstLegShipping + lastLegShipping + other + goodsTaxCost;
  if (!(cost > 0)) return { ok: false as const, errors: [{ field: "purchase", message: "采购、物流与其他成本合计须大于 0。" }] };
  const serviceFraction=(n('commissionRate')+n('transactionRate'))/100*serviceRate;
  const feeFraction = rates.reduce((sum, key) => sum + n(key) / 100, 0)+serviceFraction+goodsFraction;
  const retained = 1 - feeFraction;
  const divisor = retained - (input.profitMode === "margin" ? target : 0);
  if (divisor <= 0) return { ok: false as const, errors: [{ field: "target", message: "当前费率与利润目标没有可行售价，请降低目标或检查费率。" }] };
  const theoreticalNet = cost * (input.profitMode === "markup" ? 1 + target : 1) / divisor;
  const roundUpCent = (value: number) => Math.ceil(value * factor) / factor;
  // 折扣前标价向上取分，再按实际折后成交价核算费用和利润。
  const minimumGross = roundUpCent(theoreticalNet);
  const discountFactor=n("discount")/100;
  const listPrice = roundUpCent(minimumGross / discountFactor);
  const salePrice = Math.round(listPrice * discountFactor * factor) / factor;
  const feeBasis = salePrice;
  const fees = rates.map(key => ({ key, label: feeLabels[key], rate: n(key), amount: feeBasis * n(key) / 100 }));
  const serviceTaxExtra=feeBasis*serviceFraction;
  const goodsTax=input.taxGoodsMode==='excluded'?0:goodsRule?.basis==='import'?importTax:input.taxGoodsMode==='outside'?salePrice*goodsRate:salePrice*goodsFraction;
  const feeTotal = fees.reduce((sum, fee) => sum + fee.amount, 0)+serviceTaxExtra+salePrice*goodsFraction;
  const buyerTotal=salePrice+(input.taxGoodsMode==='outside'?goodsTax:0);
  const profit = salePrice - cost - feeTotal;
  const breakEvenPrice = cost / retained;
  const numbers = [listPrice, salePrice, feeBasis, feeTotal, profit, cost, breakEvenPrice,goodsTax,serviceTaxExtra,buyerTotal];
  if (!numbers.every(Number.isFinite) || numbers.some(value => Math.abs(value) > 1e12)) return { ok: false as const, errors: [{ field: "target", message: "计算金额超出可用范围，请检查汇率、费率和目标。" }] };
  return { ok: true as const, market,currency,digits,exchangeRate: fx, purchase, firstLegShipping,lastLegShipping, other, cost, listPrice, salePrice,
    feeBasis, fees, feeTotal,goodsTax,serviceTaxExtra,buyerTotal,taxEnabled,taxRuleLabel:goodsRule?.label||'本次不纳入商品税',taxPolicyCheckedAt:taxPolicy?.checked_at,
    goodsTaxTreatment:input.taxGoodsMode||'legacy',serviceTaxTreatment:input.taxServiceMode||'legacy',profit, margin: profit / salePrice * 100, markup: profit / cost * 100,
    breakEvenPrice, weight: n("weight"), freight_version:official.version, input: { ...input,market,firstLegShipping,firstLegCurrency:currency,freight_version:official.version } };
}

