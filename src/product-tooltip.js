/* 译名在本机预生成并嵌入快照；线上悬停不访问本机接口，也不上传标题。 */
let productTooltipTimer=null, productTooltipTarget=null;
const productTooltip=document.createElement('div');
productTooltip.id='product-name-translation';productTooltip.className='product-tooltip';productTooltip.setAttribute('role','tooltip');productTooltip.setAttribute('aria-hidden','true');
const productTooltipLabel=document.createElement('span');productTooltipLabel.className='product-tooltip-label';productTooltipLabel.textContent='中文译名';
const productTooltipText=document.createElement('div');productTooltip.append(productTooltipLabel,productTooltipText);document.body.append(productTooltip);
function hideProductTooltip(){
  clearTimeout(productTooltipTimer);productTooltipTimer=null;
  productTooltipTarget?.removeAttribute('aria-describedby');productTooltipTarget=null;
  productTooltip.classList.remove('visible');productTooltip.setAttribute('aria-hidden','true');
}
function queueProductTooltip(target){
  if(document.getElementById('product-detail')?.open)return;
  hideProductTooltip();productTooltipTarget=target;
  productTooltipTimer=setTimeout(()=>{
    if(productTooltipTarget!==target || !target.isConnected)return;
    const rect=target.getBoundingClientRect();
    if(rect.bottom<0 || rect.top>innerHeight || rect.right<0 || rect.left>innerWidth)return;
    productTooltipText.textContent=target.dataset.translation || '这件商品的中文译名暂未生成。';
    productTooltip.style.width=Math.min(400,innerWidth-24)+'px';
    productTooltip.style.left=Math.max(12,Math.min(rect.left,innerWidth-productTooltip.offsetWidth-12))+'px';
    const above=rect.top-productTooltip.offsetHeight-10;
    productTooltip.dataset.placement=above>=8?'above':'below';
    productTooltip.style.top=Math.max(8,above>=8?above:rect.bottom+10)+'px';
    target.setAttribute('aria-describedby',productTooltip.id);
    productTooltip.setAttribute('aria-hidden','false');productTooltip.classList.add('visible');
  },1000);
}
const productTable=document.getElementById('table-body');
productTable.addEventListener('pointerover',event=>{
  const target=event.target.closest('.product-name');
  if(target && !target.contains(event.relatedTarget))queueProductTooltip(target);
});
productTable.addEventListener('pointerout',event=>{
  const target=event.target.closest('.product-name');
  if(target && !target.contains(event.relatedTarget))hideProductTooltip();
});
productTable.addEventListener('focusin',event=>{const target=event.target.closest('.product-name');if(target)queueProductTooltip(target);});
productTable.addEventListener('focusout',hideProductTooltip);
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideProductTooltip();});
document.addEventListener('scroll',()=>{
  const target=productTooltipTarget;hideProductTooltip();
  if(target && (document.activeElement===target || target.matches(':hover')))queueProductTooltip(target);
},true);
window.addEventListener('resize',hideProductTooltip);
