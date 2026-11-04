export type ShopCurrency="SGD"|"MYR"|"VND"|"THB"|"PHP";
export type FreightCard={market?:string;verification_status?:'verified'|'conflict';conflict?:string;conflict_examples?:{weight_g:number;summary_formula_amount:number;country_sheet_amount:number;cell:string}[];version:string;source_url:string;source_file:string;sheet_effective_date:string;currency:ShopCurrency;route:string;service:string;first_weight_g:number;first_price:number;step_g:number;step_price:number;max_weight_g:number;checked_at:string;note:string};
// 只按已核对的官方价卡计算；不以 AI 返回的金额作为报价。
export function quoteFreight(card:FreightCard,weight:number) {
  if (card.verification_status==='conflict' || !Number.isFinite(weight) || weight<=0 || weight>card.max_weight_g || !(card.first_weight_g>0) || !(card.step_g>0) || !Number.isFinite(card.first_price) || !Number.isFinite(card.step_price) || card.first_price<0 || card.step_price<0) return null;
  const steps=Math.ceil(Math.max(0,weight-card.first_weight_g)/card.step_g);
  const factor=card.currency==='VND'?1:100;
  return {amount:Math.round((card.first_price+steps*card.step_price)*factor)/factor,currency:card.currency,billed_weight_g:card.first_weight_g+steps*card.step_g,version:card.version};
}
