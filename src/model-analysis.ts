import {marketInfo} from './markets.ts';
import { gmvTotals, summaryFacts } from "./dashboard-data.ts";
import type { RankingReport } from "./dashboard-data.ts";

type Analysis = { category_focus:string; category_reason:string; product_focus:string; product_reason:string; actions:string[] };
export function analysisContext(report: RankingReport) {
  const categoryChoices=report.category_boards.flatMap(b=>b.categories.slice(0,6).map((c,i)=>({id:`${b.period_days}d-category-${i+1}`,days:b.period_days,name:c.category,listed_products:c.listed_products})));
  const productChoices=report.boards.flatMap(b=>b.products.slice(0,2).map((p,i)=>({id:`${b.period_days}d-product-${i+1}`,days:b.period_days,rank:p.rank,name:p.name,gmv:p.gmv_text,category:p.category,clicks:p.clicks_text,ctr:p.ctr_text,price_range:p.price_range,rating:p.rating,shop:p.shop})));
  return {facts:summaryFacts(report),category_choices:categoryChoices,product_choices:productChoices};
}
export function analysisSchema(report: RankingReport) {
  const context=analysisContext(report);
  return {type:"object",additionalProperties:false,required:["category_focus","category_reason","product_focus","product_reason","actions"],properties:{
    category_focus:{type:"string",enum:["none",...context.category_choices.map(c=>c.id)]},
    category_reason:{type:"string",minLength:1,maxLength:120,pattern:"^[^0-9０-９$%％]{1,120}$",description:"只对选中类目写中文定性解读，不写数字或金额，不复述名称；没有选择时说明无法判断的原因。"},
    product_focus:{type:"string",enum:["none",...context.product_choices.map(p=>p.id)]},
    product_reason:{type:"string",minLength:1,maxLength:120,pattern:"^[^0-9０-９$%％]{1,120}$",description:"只对选中商品写中文定性关注理由，不写数字、型号或金额；没有选择时说明无法判断的原因。"},
    actions:{type:"array",minItems:1,maxItems:3,items:{type:"string",minLength:1,maxLength:80,pattern:"^[^0-9０-９$%％]{1,80}$",description:"中文建议，不写数字、金额或收益承诺。"}}
  }};
}
export function extractJsonObject(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const candidates = [clean.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()];
  for (const match of clean.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]) candidates.push(match[1].trim());
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch { /* 尝试扫描正文中的 JSON 对象 */ }
  }
  for (let start = clean.indexOf("{"); start >= 0; start = clean.indexOf("{", start + 1)) {
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < clean.length; i++) {
      const ch = clean[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(clean.slice(start, i + 1)); } catch { break; }
        }
      }
    }
  }
  throw new Error("模型未返回有效的结构化分析，请重试。");
}

function unwrapAnalysisObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if ("category_focus" in record || "product_focus" in record) return record;
  for (const wrapper of ["analysis", "content", "data", "result"]) {
    const inner = record[wrapper];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) return inner as Record<string, unknown>;
  }
  return record;
}

export function decodeAnalysis(text: string, report: RankingReport): Analysis {
  const extracted = unwrapAnalysisObject(extractJsonObject(text));
  const rawActions = extracted?.actions;
  const actions = Array.isArray(rawActions)
    ? rawActions.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map(item => item.trim())
    : typeof rawActions === "string" && rawActions.trim()
      ? [rawActions.trim()]
      : null;
  const value = extracted && actions ? { ...extracted, actions } as Analysis : null;
  const context=analysisContext(report);
  if (!value || !["none",...context.category_choices.map(c=>c.id)].includes(value.category_focus) || !["none",...context.product_choices.map(p=>p.id)].includes(value.product_focus) || typeof value.category_reason!=="string" || typeof value.product_reason!=="string" || !Array.isArray(value.actions) || value.actions.length<1 || value.actions.length>3) throw new Error("模型未返回完整的分析字段，请重试。");
  for (const sentence of [value.category_reason,value.product_reason,...value.actions]) {
    if (typeof sentence!=="string" || !sentence.trim() || sentence.length>600) throw new Error("模型未按要求提供定性解读；数量与金额由程序统计，请重试。");
    const bad=sentence.match(/(?:[0-9０-９$%％]+|百分之|[零一二三四五六七八九十百千万亿]+(?:件|元|美元|成))/);
    if (bad) throw new Error(`模型未按要求提供定性解读（不得包含“${bad[0]}”等数字或金额词）；数量与金额由程序统计，请重试。`);
  }
  return value;
}
// 日期、窗口、商品名、GMV、覆盖率由程序直接引用快照；AI 只负责单独标注的解读与建议。
export function composeAnalysis(report: RankingReport, analysis: Analysis): string {
  const context=analysisContext(report),money=(n:number|null)=>n===null?"未完整读取":"$"+n.toLocaleString("en-US",{maximumFractionDigits:2});
  const overview=report.boards.map(b=>{const totals=gmvTotals(b);return `近 ${b.period_days} 天（${b.start_date} 至 ${b.end_date}，UTC）：${b.products.length} 件上榜商品；样本 GMV 区间 ${money(totals.low)} 至 ${money(totals.high)}。`;}).join("\n");
  const category=context.category_choices.find(c=>c.id===analysis.category_focus),product=context.product_choices.find(p=>p.id===analysis.product_focus);
  const categoryText=category?`近 ${category.days} 天 · ${category.name}（上榜 ${category.listed_products} 件）：${analysis.category_reason}`:`未选择重点类目。${analysis.category_reason}`;
  const productText=product?`近 ${product.days} 天源站第 ${product.rank} 名：${product.name}\n源站 GMV 区间：${product.gmv}；点击次数：${product.clicks || "未显示"}；点击率：${product.ctr || "未显示"}。${analysis.product_reason}`:`未选择重点商品。${analysis.product_reason}`;
  const ok=report.observations.filter(o=>o.status==="ok" && o.count!==null).length;
  const missing=report.boards.map(b=>`近 ${b.period_days} 天未归类 ${b.products.filter(p=>!p.category).length} 件`).join("；");
  const comparable=report.observed_delta_boards.map(b=>`${b.period_days} 天观测增量榜有 ${b.products.length} 件可比商品`).join("；");
  const sales=report.data_scope==="seller_center_only"?`数据仅来自指定${marketInfo(report.market).name}卖家中心热卖榜。该页面未提供累计已售及期间销量字段，不从商城详情补充或推算。`:`累计已售成功读取 ${ok}/${report.observations.length} 件候选；未读成功的值不代表零。${comparable || "尚无可比销量基线"}。`;
  return `【数据概况（程序统计）】\n采集日期：${report.report_date}。\n${overview}\n\n【类目结构（AI 解读）】\n${categoryText}\n\n【商品关注（AI 解读）】\n${productText}\n\n【明日行动（AI 建议）】\n${analysis.actions.map((action,i)=>`${i+1}. ${action}`).join("\n")}\n\n【数据限制（程序统计）】\n${sales}${missing}。以上仅覆盖官方 Top200 样本，非全站市场份额或真实期间销量；GMV 为源站区间。`;
}
