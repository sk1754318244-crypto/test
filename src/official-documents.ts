import type {Browser} from 'playwright';
import {connectSunBrowser} from './browser.ts';
import {createHash} from 'node:crypto';

export function referenceDay(now=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
export type OfficialDocument={url:string;title:string;text:string;sha256:string;fetched_at:string;content?:unknown};
export const freightArticle='https://seller.tiktokglobalshop.com/university/essay?knowledge_id=6837847978411778&default_language=zh-CN';
const universityHosts=['seller.tiktokglobalshop.com','seller.tiktokshopglobalselling.com','seller-sg.tiktok.com'];
export function officialDocumentUrl(raw:string){const u=new URL(raw);const governments=['www.iras.gov.sg','www.customs.gov.sg','mysst.customs.gov.my','mylvg.customs.gov.my','lvg.customs.gov.my','www.rd.go.th','rd.go.th','en.baochinhphu.vn','www2.en.baochinhphu.vn','customs.gov.ph','www.bir.gov.ph','baochinhphu.vn','bir-cdn.bir.gov.ph','boi.gov.ph','www.boi.gov.ph','pia.gov.ph','pheiti.dof.gov.ph'];if(u.protocol!=='https:'||u.username||u.password||u.port||![...governments,...universityHosts].includes(u.hostname))throw new Error('资料来源不是配置的官方 HTTPS 域名');return u;}
export function plainHtml(html:string){return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(0x10ffff,Number(n)))).replace(/\s+/g,' ').trim();}
export function documentRecord(url:string,title:string,text:string,content?:unknown):OfficialDocument{if(text.length<40||/checking your browser|verify you are human|Access Denied|403 Forbidden|404 Not Found|enable JavaScript to continue/i.test(text))throw new Error('官方资料未正常加载或要求验证');return {url,title,text,sha256:createHash('sha256').update(text).digest('hex'),fetched_at:new Date().toISOString(),...(content?{content}:{})};}
export function richDocumentText(raw:string){const value=JSON.parse(raw) as {deltas?:Record<string,{ops?:{insert?:unknown}[]}>};return Object.values(value.deltas||{}).flatMap(d=>(d.ops||[]).map(op=>typeof op.insert==='string'?op.insert:'')).join(' ').replace(/\u200b/g,'').replace(/\s+/g,' ').trim();}
export async function pdfText(bytes:Uint8Array){
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');const task=getDocument({data:bytes,disableFontFace:true,verbosity:0});
 try{const doc=await task.promise;if(doc.numPages>300)throw new Error('官方PDF页数超过自动核对上限');let text='';for(let n=1;n<=doc.numPages;n++){const page=await doc.getPage(n),content=await page.getTextContent();text+=content.items.map(item=>'str'in item?item.str:'').join(' ')+'\n';page.cleanup();}if(text.trim().length<40)throw new Error('官方PDF为扫描件，未取得可直接核对的文本');return text;}finally{await task.destroy();}
}
export async function officialReader(options:{connect?:()=>Promise<{browser:Browser}>;timeoutMs?:number;pollMs?:number}={}){
 let browser:Browser|undefined,connecting:Promise<Browser>|undefined;
 let queue=Promise.resolve();
 const serialize=<T>(work:()=>Promise<T>)=>{const next=queue.then(work,work);queue=next.then(()=>{},()=>{});return next;};
 async function connected(){return connecting??=(options.connect?options.connect():connectSunBrowser()).then(c=>{browser=c.browser;return browser;});}
 async function readWithBrowser(url:string,u:URL):Promise<OfficialDocument>{
  return serialize(async()=>{
   for(let attempt=0;attempt<2;attempt++){
    const b=await connected();
    const context=b.contexts()[0];
    if(!context){connecting=undefined;browser=undefined;if(attempt===0)continue;throw new Error('SunBrowser 上下文不可用');}
    const page=await context.newPage();
    let detail:Record<string,unknown>|undefined;
    page.on('response',async response=>{
     try{
      const path=new URL(response.url()).pathname;if(!['/api/v1/seller/learning_center/knowledge_detail/get','/api/v1/seller/learning_center/course_detail/get'].includes(path))return;
      const data=(await response.json()).data;let value=data?.knowledge_detail;
      if(path.endsWith('/course_detail/get')){const expected=u.searchParams.get('content_id');value=data?.course_detail?.course?.find((c:{content_id?:string})=>String(c.content_id)===expected)?.knowledge;}
      const expected=u.searchParams.get('knowledge_id');if(value&&(!expected||String(value.knowledge_id)===expected)){detail={...value,knowledge_plain_content:value.knowledge_plain_content||richDocumentText(value.knowledge_content)};}
     }catch{}
    });
    try{
     await page.goto(url,{waitUntil:'domcontentloaded',timeout:options.timeoutMs??45000});
     for(let n=0;n<60;n++){
      if(detail?.knowledge_plain_content){return documentRecord(url,String(detail.knowledge_name||''),String(detail.knowledge_plain_content),detail.knowledge_content?JSON.parse(String(detail.knowledge_content)):undefined);}
      if(!universityHosts.includes(u.hostname)&&n>=3){const text=await page.locator('body').innerText();return documentRecord(url,await page.title(),text);}
      await new Promise(r=>setTimeout(r,options.pollMs??500));
     }
     // 课程页无 essay 接口；限定在课程正文，不把导航或登录页作为税费证据。
     const article=page.locator('article,[class*="knowledge-content"],[class*="course-content"],[class*="article-content"]').first();
     if(await article.count())return documentRecord(url,await page.title(),await article.innerText());
     throw new Error('未取得官方文章正文，请检查资料页面或登录状态');
    }catch(error){
     const message=error instanceof Error?error.message:String(error);
     if(attempt===0&&/has been closed|Target page|context or browser/i.test(message)){
      browser=undefined;connecting=undefined;continue;
     }
     throw error;
    }finally{await page.close().catch(()=>{});}
   }
   throw new Error('官方资料读取未能完成');
  });
 }
 async function read(url:string):Promise<OfficialDocument>{
  const u=officialDocumentUrl(url);
  if(!universityHosts.includes(u.hostname)){
   try{const response=await fetch(u,{redirect:'follow',signal:AbortSignal.timeout(20000)});officialDocumentUrl(response.url);if(!response.ok)throw new Error('HTTP '+response.status);const type=response.headers.get('content-type')||'';if(type.includes('application/pdf')){const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>20_000_000)throw new Error('官方PDF过大');return documentRecord(url,'官方税务PDF',await pdfText(bytes));}if(!type.includes('text/html'))throw new Error('官方资料格式不是 HTML');const html=await response.text();if(html.length>5_000_000)throw new Error('官方页面过大');return documentRecord(url,plainHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||''),plainHtml(html));}catch{/* JavaScript 页面使用同一已授权浏览器读取，不改变榜单标签。 */}
  }
  return readWithBrowser(url,u);
 }
 return {read,close:async()=>{await serialize(async()=>{if(browser)await browser.close().catch(()=>{});browser=undefined;connecting=undefined;});}};
}
export type FreightAttachment={name:string;url:string;version:string};
export function freightAttachment(content:unknown,now=new Date()):FreightAttachment{
 const doc=content as {deltas?:Record<string,{ops?:{attributes?:Record<string,string>}[]}>},files:FreightAttachment[]=[];
 for(const delta of Object.values(doc?.deltas||{}))for(const op of delta.ops||[]){const a=op.attributes,match=a?.fileName?.match(/^东南亚跨境物流运费价格表(20\d{6})(?:\([^)]*\))?\.xlsx$/);if(!a||!match)continue;const digits=match[1]!,version=digits.slice(0,4)+'-'+digits.slice(4,6)+'-'+digits.slice(6);if(new Date(version).toISOString().slice(0,10)!==version||version>referenceDay(now))throw new Error('官方附件版本日期异常');const u=new URL(a.fileSrc||'');if(u.protocol!=='https:'||u.username||u.password||u.port||!/^p\d+-oec-university-file-sign-sg\.ibyteimg\.com$/.test(u.hostname))throw new Error('官方运价附件域名异常');files.push({name:a.fileName!,url:u.href,version});}
 files.sort((a,b)=>b.version.localeCompare(a.version));if(!files.length)throw new Error('官方正文中没有中国大陆发货的 XLSX 价卡');const latest=files[0]!;if(files.some(f=>f.version===latest.version&&f.url!==latest.url))throw new Error('同一最新版本出现多个不同附件，待核对');return latest;
}
