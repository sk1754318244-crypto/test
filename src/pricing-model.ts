import { quoteFreight } from "./freight-model.ts";
import type { FreightCard,ShopCurrency } from "./freight-model.ts";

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
};

// 与 quoteFreight 一起嵌入网页；头程只读官方价卡，忽略模板或外部输入中的头程金额。
// 费用统一按折后成交价计算；不额外加收税，实际其他支出填入固定成本。
export function calculatePricing(input: PricingInput, card: FreightCard | null) {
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
  const official=quoteFreight(card,n("weight"));
  if(!official) return {ok:false as const,errors:[{field:"weight",message:"重量不在当前官方价卡范围内，无法计算头程运费。"}]};

  const fx = n("exchangeRate"), target = n("target") / 100;
  const purchase = input.purchaseCurrency === "CNY" ? n("purchase") * fx : n("purchase");
  const firstLegShipping=official.amount;
  const lastLegShipping=n("lastLegShipping")*(input.lastLegCurrency==="CNY"?fx:1);
  const other = n("otherCost") * fx;
  const cost = purchase + firstLegShipping + lastLegShipping + other;
  if (!(cost > 0)) return { ok: false as const, errors: [{ field: "purchase", message: "采购、物流与其他成本合计须大于 0。" }] };
  const feeFraction = rates.reduce((sum, key) => sum + n(key) / 100, 0);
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
  const feeTotal = fees.reduce((sum, fee) => sum + fee.amount, 0);
  const profit = salePrice - cost - feeTotal;
  const breakEvenPrice = cost / retained;
  const numbers = [listPrice, salePrice, feeBasis, feeTotal, profit, cost, breakEvenPrice];
  if (!numbers.every(Number.isFinite) || numbers.some(value => Math.abs(value) > 1e12)) return { ok: false as const, errors: [{ field: "target", message: "计算金额超出可用范围，请检查汇率、费率和目标。" }] };
  return { ok: true as const, market,currency,digits,exchangeRate: fx, purchase, firstLegShipping,lastLegShipping, other, cost, listPrice, salePrice,
    feeBasis, fees, feeTotal, profit, margin: profit / salePrice * 100, markup: profit / cost * 100,
    breakEvenPrice, weight: n("weight"), freight_version:official.version, input: { ...input,market,firstLegShipping,firstLegCurrency:currency,freight_version:official.version } };
}

