// 二分矩形树图：按权重分配面积，每次沿长边寻找最接近一半的切分。
// 函数自包含；Node 去除 TS 类型后，可直接嵌入离线页面执行。
export function treemap(items: { key: string; value: number }[], width: number, height: number) {
  const result: { key:string; x:number; y:number; width:number; height:number; value:number }[] = [];
  const valid = items.filter(p => Number.isFinite(p.value) && p.value > 0).sort((a,b) => b.value - a.value);
  function split(rows: typeof valid, x:number, y:number, w:number, h:number): void {
    if (!rows.length) return;
    if (rows.length === 1) { result.push({ key:rows[0]!.key, value:rows[0]!.value, x,y,width:w,height:h }); return; }
    const total = rows.reduce((s,p) => s + p.value,0);
    let accumulated = 0, cut = 1, best = Infinity, part = 0;
    for (let i = 1; i < rows.length; i++) { accumulated += rows[i-1]!.value; const diff = Math.abs(total/2-accumulated); if (diff < best) { best=diff;cut=i;part=accumulated; } }
    const fraction = part / total;
    if (w >= h) { split(rows.slice(0,cut),x,y,w*fraction,h); split(rows.slice(cut),x+w*fraction,y,w*(1-fraction),h); }
    else { split(rows.slice(0,cut),x,y,w,h*fraction); split(rows.slice(cut),x,y+h*fraction,w,h*(1-fraction)); }
  }
  if (width > 0 && height > 0) split(valid,0,0,width,height);
  return result;
}
