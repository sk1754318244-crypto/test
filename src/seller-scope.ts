import type { RankingReport } from "./dashboard-data.ts";
import { categoryRanking } from "./ranking-model.ts";
import {marketSource} from './markets.ts';

export const sellerCenterUrl="https://seller.tiktokshopglobalselling.com/compass/product-analysis/top-selling-products?shop_region=SG";
export function shouldCollectDetails(config: {dataSource?: string;collectCumulativeSales?:boolean},skip=false) {
  return config.dataSource!=="seller_center_only" && config.collectCumulativeSales===true && !skip;
}
// 切换分析来源时移除历史商城观测；保留原采集时间，不把分析重建冒充重新抓取。
export function sellerOnlyReport(input: RankingReport): RankingReport {
  const source=marketSource(input.market);
  if (input.source!==source || !input.coverage.official_boards_complete || input.failure || input.boards.length!==2 || ![7,30].every(d=>input.boards.some(b=>b.period_days===d && b.complete))) throw new Error("没有来自对应国家卖家中心的完整榜单快照，请先运行 npm run daily。");
  const boards=input.boards.map(b=>({...b,products:b.products.map(p=>({...p,product_url:null}))}));
  const categoryBoards=boards.map(b=>({period_days:b.period_days,start_date:b.start_date,end_date:b.end_date,scope:"official_top200_sample_only",classified_count:b.products.filter(p=>p.category).length,unclassified_count:b.products.filter(p=>!p.category).length,categories:categoryRanking(b.products)}));
  const categoryError=input.data_scope==="seller_center_only"?input.category_error:undefined;
  const categoriesComplete=!categoryError && categoryBoards.every(b=>b.unclassified_count===0);
  const warnings:string[]=[];
  if (categoryError) warnings.push("类目核对未完成："+categoryError);
  if (categoryBoards.some(b=>b.unclassified_count>0)) warnings.push("部分上榜商品未能通过卖家中心类别筛选确认归属，保留未归类。");
  if (boards.some(b=>b.products.some(p=>!p.product_id)) && boards.some(b=>b.products.some(p=>p.product_id))) warnings.push("部分条目缺少数字商品 ID，历史排名对比已结合标题+店铺+价格哈希补充匹配。");
  const report: RankingReport={schema_version:input.schema_version,market:input.market,report_date:input.report_date,generated_at:input.generated_at,failure:null,source,data_scope:"seller_center_only",boards,category_boards:categoryBoards,
    observations:[],cumulative_board:[],observed_delta_boards:[],daily_summary:undefined,
    status:categoriesComplete?"complete":"partial",warnings,
    coverage:{official_boards_complete:true,categories_complete:categoriesComplete,cumulative_sales_complete:null,cumulative_sales_applicable:false}};
  // 旧报告的扩展字段不能继续宣称商城销量属于当前分析来源。
  Object.assign(report,{reused_today_observations:false,reused_today_boards:true,definitions:{official_boards:"仅使用指定卖家中心的7/30天热卖榜，保留源站GMV区间、点击次数、点击率等。",category_boards:"仅覆盖这些上榜样本，不代表全站类目总量。",sales:"此页面未提供销量字段，不使用商城商品详情或旧销量观测。"},analysis_rebuilt_at:new Date().toISOString()});
  if (input.data_scope==="seller_center_only") {
    report.daily_summary=input.daily_summary;
    report.category_error=categoryError;
    report.categories_updated_at=input.categories_updated_at;
  }
  return report;
}
