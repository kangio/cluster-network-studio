import React,{memo,useMemo,useState} from "react";
import {batchLanes,snapshotAt} from "./batch-snapshot.js";
import "./batch-snapshot.css";

const fmt=n=>n.toLocaleString("zh-CN",{maximumFractionDigits:4});
const filters={active:"在途",done:"已完成",stopped:"失败或截断",future:"未到达",all:"全部"};
const batchName=(lane,b)=>lane.id+" · 第 "+(b.index+1)+(lane.prompt?" 批":" 步");
const barInfo=(lane,b)=>batchName(lane,b)+" · "+b.members.length+" 个请求 · "+fmt(b.start)+"–"+fmt(b.end)+" ms"+
  (b.failed?" · 失败":b.unfinished?" · 截断":"");
const Strip=memo(function Strip({lane,span}){
  return lane.bars.map((b,i)=><i key={i} title={barInfo(lane,b)}
    style={{left:100*b.start/span+"%",width:100*(b.end-b.start)/span+"%",
      opacity:Math.min(1,.45+.18*Math.log2(b.members.length))}}/>);
});

function Lane({lane,source,clock,byId,span}){
  const {time,select,go,request}=clock;
  const {id,prompt,batch:b,prev,next,waiting,added,removed}=lane;
  function chip(rid){
    const q=byId.get(rid);
    const token=!prompt && b?.members.includes(rid)?b.index-q.firstStep+1:null;
    return <button className={rid===request.id?"picked":""} key={rid} onClick={()=>select(rid,time)}
      title={"服务 "+(q.service+1)+" · "+q.src+" → "+q.dst}>#{rid}{token!=null?" · T"+token:""}</button>;
  }
  const jump=bar=>select(bar.members.includes(request.id)?request.id:bar.members[0],bar.start);
  return <div className={"bs-row "+(prompt?"bs-p":"bs-d")}>
    <b>{id}</b>
    <div className="bs-rail">
      <button title={prev?barInfo(lane,prev):"无上一批"} aria-label={id+" 上一批"} disabled={!prev} onClick={()=>jump(prev)}>‹</button>
      <button className="bs-track" aria-label={id+" 全程组批时间线"} onClick={e=>{
        const rect=e.currentTarget.getBoundingClientRect();
        const t=span*(e.clientX-rect.left)/rect.width;
        const hit=lane.bars.find(x=>x.start<=t && t<x.end);
        if(hit)select(hit.members.includes(request.id)?request.id:hit.members[0],t);
        else go(t);
      }}>
        <Strip lane={source} span={span}/><em className="playhead" style={{left:100*time/span+"%"}}/>
      </button>
      <button title={next?barInfo(lane,next):"无下一批"} aria-label={id+" 下一批"} disabled={!next} onClick={()=>jump(next)}>›</button>
    </div>
    <div>{b?<><strong>第 {b.index+1} {prompt?"批":"步"} · BS {b.members.length}</strong>
      {prompt && <span> · {fmt(b.tokens)} tokens</span>}
      <small>{fmt(b.start)}–{fmt(prompt?b.end:b.stop)} ms{b.failed?" · 失败":b.unfinished?" · 截断":""}</small></>:
      <span className="muted">{waiting.length?"等待组批":"空闲"}</span>}</div>
    <div className="bs-chips">{b?b.members.map(chip):"—"}
      {(added.length>0 || removed.length>0) && <small>本批变化
        {added.length>0 && "　加入 #"+added.join("、#")}{removed.length>0 && "　退出 #"+removed.join("、#")}</small>}</div>
    <div className="bs-chips">{waiting.length?<><b>{waiting.length} 个 </b>{waiting.map(q=>chip(q.id))}</>:"—"}</div>
  </div>;
}

function Requests({snapshot,clock}){
  const [filter,setFilter]=useState("active");
  const [query,setQuery]=useState("");
  const [page,setPage]=useState(0);
  const rows=snapshot.rows.filter(({state,q})=>(filter==="all" || filter===state) && q.id.includes(query.trim().replace(/^#/,"")));
  const start=Math.min(page*12,Math.max(0,Math.floor((rows.length-1)/12)*12));
  return <>
    <div className="bs-tools">
      <select aria-label="请求状态" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
        {Object.entries(filters).map(([k,label])=><option key={k} value={k}>{label} · {snapshot.totals[k]??snapshot.rows.length}</option>)}
      </select>
      <input type="search" aria-label="查找请求编号" placeholder="查找请求编号" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      <span>{rows.length?start+1:0}–{Math.min(rows.length,start+12)} / {rows.length}</span>
      <button disabled={!start} onClick={()=>setPage(start/12-1)}>上一页</button>
      <button disabled={start+12>=rows.length} onClick={()=>setPage(start/12+1)}>下一页</button>
    </div>
    <div className="bs-table">
      <div className="bs-req bs-head"><span>请求</span><span>服务与实例</span><span>此刻任务</span><span>当前 Batch</span><span>阶段起止（ms）</span></div>
      {rows.slice(start,start+12).map(({q,task,instance})=>{
        const b=instance?.batch;
        return <button key={q.id} className={"bs-req"+(q===clock.request?" picked":"")} onClick={()=>clock.select(q.id,clock.time)}>
          <b>#{q.id}</b><span>S{q.service+1} · P{q.producer+1} → D{q.consumer+1}</span>
          <span>{task.label}</span>
          <span>{task.kind==="queue"?instance.id+" · 排队":b?batchName(instance,b)+" · BS "+b.members.length:"—"}</span>
          <span>{task.a!=null?fmt(task.a)+"–"+fmt(task.b):"—"}</span>
        </button>;
      })}
      {!rows.length && <p>此刻没有符合条件的请求。</p>}
    </div>
  </>;
}

export function BatchSnapshot({timeline,span,clock}){
  const [requests,setRequests]=useState(false);
  const [target,setTarget]=useState("");
  const lanes=useMemo(()=>batchLanes(timeline),[timeline]);
  const byId=useMemo(()=>new Map(timeline.requests.map(q=>[q.id,q])),[timeline]);
  const snapshot=useMemo(()=>snapshotAt(timeline,lanes,clock.time),[timeline,lanes,clock.time]);
  return <section className="bs-panel">
    <div className="rp-line">
      <div className="segmented">
        <button className={requests?"":"selected"} onClick={()=>setRequests(false)}>实例与批次</button>
        <button className={requests?"selected":""} onClick={()=>setRequests(true)}>请求状态 · {snapshot.totals.active} 在途</button>
      </div>
      <form className="bs-tools" onSubmit={e=>{e.preventDefault();if(target!=="")clock.go(+target);setTarget("");}}>
        <b>{fmt(clock.time)} ms</b>
        <input type="number" min={0} max={span} step="any" aria-label="定位仿真时刻" placeholder="输入时刻 ms" value={target} onChange={e=>setTarget(e.target.value)}/>
        <button disabled={target===""}>跳转</button>
      </form>
    </div>
    {requests?<Requests snapshot={snapshot} clock={clock}/>:<>
      <p>点击时间带定位，左右箭头切换成员不同的批次。颜色越深，批量越大。BS 为请求数，T 为各请求正在生成的 token 序号。点击编号可同步追踪请求 DAG。</p>
      <div className="bs-table">
        <div className="bs-row bs-head"><span>实例</span><span>全程组批　0 – {fmt(span)} ms</span><span>当前批次 / 步</span><span>执行中</span><span>排队中</span></div>
        {snapshot.instances.map((lane,i)=><Lane key={lane.id} lane={lane} source={lanes[i]} {...{clock,byId,span}}/>)}
      </div>
    </>}
  </section>;
}
