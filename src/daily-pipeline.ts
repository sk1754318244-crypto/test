export type CollectionResult={code:number;sourceGeneratedAt?:string;error?:string};
export type MarketProgress={market:string;phase:'pending'|'collecting'|'rankings-ready'|'queued'|'analyzing'|'enriching'|'complete'|'partial'|'failed';collectionCode?:number;analysisCode?:number;enrichmentCode?:number;sourceGeneratedAt?:string;error?:string};
export type PipelineHooks={collect:(market:string)=>Promise<CollectionResult>;summarize?:(market:string,source:string)=>Promise<number>;enrich?:(market:string,source:string)=>Promise<number>;progress?:(states:MarketProgress[])=>void};
export async function dailyPipeline(markets:string[],hooks:PipelineHooks,concurrency=5){
 if(!markets.length||!Number.isInteger(concurrency)||concurrency<1||concurrency>5||new Set(markets).size!==markets.length)throw new Error('国家列表或并行数无效。');
 const states:MarketProgress[]=markets.map(market=>({market,phase:'pending'}));let cursor=0,queue=Promise.resolve();
 const {summarize}=hooks;
 const notify=()=>hooks.progress?.(states.map(state=>({...state})));
 const partial=(s:MarketProgress)=>s.collectionCode!==0||s.analysisCode!==0||(s.enrichmentCode!==undefined&&s.enrichmentCode!==0);
 async function worker(){
  while(cursor<states.length){
   const state=states[cursor++]!;state.phase='collecting';notify();
   try{
    const result=await hooks.collect(state.market);state.collectionCode=result.code;state.sourceGeneratedAt=result.sourceGeneratedAt;
    if(![0,2].includes(result.code)||!result.sourceGeneratedAt){state.phase='failed';state.error=result.error||'没有取得本次新的完整榜单';notify();continue;}
    if(!summarize){state.phase=result.code===0?'rankings-ready':'partial';notify();continue;}
    state.phase='queued';notify();
    // 只将成功的新快照加入单一总结队列；某国失败不会中断其他国家。
    queue=queue.then(async()=>{
     state.phase='analyzing';notify();
     try{state.analysisCode=await summarize(state.market,result.sourceGeneratedAt!);}
     catch(error){state.analysisCode=1;state.error=(error as Error).message;}
     state.phase=partial(state)?'partial':'complete';notify();
    });
   }catch(error){state.phase='failed';state.collectionCode=1;state.error=(error as Error).message;notify();}
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,markets.length)},worker));await queue;
 // 所有日报完成后才补图片与译名，避免翻译长队列占住总结的本机模型。
 if(hooks.enrich)for(const state of states.filter(s=>s.sourceGeneratedAt&&s.phase!=='failed')){
  state.phase='enriching';notify();try{state.enrichmentCode=await hooks.enrich(state.market,state.sourceGeneratedAt!);}catch(error){state.enrichmentCode=1;state.error=(error as Error).message;}
  state.phase=partial(state)?'partial':'complete';notify();
 }
 return states;
}
