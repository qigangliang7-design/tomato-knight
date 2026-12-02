import React, { useState } from "react";
import { familyRecovery, type RecoveryItem } from "./family-recovery";
import type { OfflineIdentity } from "./family-offline";
export function Recovery({verify}:{verify:()=>Promise<OfflineIdentity>}) {
  const [items,setItems]=useState<RecoveryItem[]>([]), [message,setMessage]=useState(""), [busy,setBusy]=useState(false);
  const service=familyRecovery(verify);
  async function action(work:()=>Promise<void>) {
    setBusy(true);setItems([]);setMessage("");
    try {await work();const next=await service.list();setItems(next);if(!next.length)setMessage("本机没有可处理的历史暂存记录。");}
    catch(e:any){setMessage(e.message);}finally{setBusy(false);}
  }
  async function download(key:string) {
    // Revalidate and reread at click time, rather than exporting a stale UI copy.
    const item=(await service.list()).find(i=>i.key===key);
    if(!item)throw new Error("记录或登录身份已变化，请刷新");
    const blob=new Blob([JSON.stringify({说明:"本机历史暂存操作，仅供核对，不会自动提交",操作:item.operations,处理时间:item.reviewedAt ?? null},null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="家庭暂存操作核对.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <section className="surface spaced">
    <h2>本机历史暂存记录</h2>
    <p>这里只查看本家庭在当前浏览器留下的旧操作。请先核对任务、积分和计时记录；确认后可标记已处理，系统不会自动补交。</p>
    <button disabled={busy} onClick={()=>void action(async()=>{})}>查看或刷新</button>
    {message && <p role="status">{message}</p>}
    {items.map((item,index)=><div className="spaced" key={item.key}>
      <strong>记录 {index+1} · {item.operations.length} 项 · {item.reviewedAt ? "已处理，副本保留":"待核对"}</strong>
      <details><summary>查看操作内容</summary><ol>{item.operations.map((op,n)=><li key={n}>
        {op.path.endsWith("/complete") ? "确认任务完成" : op.path==="/focus" ? "开始计时" : ({pause:"暂停计时",resume:"继续计时",finish:"结束计时",abandon:"重置计时"}[String(op.body.action)] || "计时操作")}
        {typeof (op.body.occurred_at || op.body.client_occurred_at || op.body.started_at)==="string" ? ` · ${String(op.body.occurred_at || op.body.client_occurred_at || op.body.started_at)}` : ""}
      </li>)}</ol><p>具体任务和原始记录可导出后核对。</p></details>
      <button disabled={busy} onClick={()=>void action(()=>download(item.key))}>导出核对副本</button>
      {!item.reviewedAt && <button disabled={busy} onClick={()=>{if(confirm("已核对服务器记录？标记后这些旧操作不再待提交，副本仍保留。"))void action(()=>service.resolve(item.key));}}>已核对，标记处理</button>}
    </div>)}
  </section>;
}
