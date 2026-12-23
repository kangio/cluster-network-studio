import React,{useEffect,useMemo,useRef,useState} from "react";
import { fetchOperators, timedOperators } from "./request-trace.jsx";
import { stagesOf } from "./request-window.js";
import { taskAt } from "./replay-events.js";

const fmt = t=>t.toLocaleString("zh-CN",{maximumFractionDigits:4});

// Scope the operator cache to this result. Durations vary with contention,
// even when consecutive batches use the same compiled operator program.
function ActiveOperator({task,time,templates,seek}) {
  const cache=useRef(new Map());
  const [loaded,setLoaded]=useState(null);
  const {shape,batch,cost,interval,origin}=task;
  const width=cost?.width??1;
  const prefillBatch=cost?.prefillBatch??1;
  const delays=templates[cost?.template];
  const key=useMemo(()=>JSON.stringify([shape,batch,width,prefillBatch]),[shape,batch,width,prefillBatch]);
  useEffect(()=>{
    if(!cost || !shape) return;
    let current=true;
    const entries=cache.current;
    if(!entries.has(key)) {
      if(entries.size>=16) entries.delete(entries.keys().next().value);
      entries.set(key,fetchOperators(shape,batch,width,undefined,prefillBatch));
    }
    entries.get(key).then(rows=>{if(current)setLoaded({key,rows});})
      .catch(error=>{entries.delete(key);if(current)setLoaded({key,error:error.message});});
    return ()=>{current=false;};
  },[key,!!cost]);
  const program=useMemo(()=>{
    if(!cost || loaded?.key!==key || !loaded.rows) return null;
    try {return {rows:timedOperators(loaded.rows,delays,interval)};}
    catch(error) {return {error:error.message};}
  },[loaded,key,delays,interval,!!cost]);
  if(!cost) return null;
  if(!program?.rows) return <p>{program?.error || (loaded?.key===key && loaded.error) || "正在加载算子关键路径…"}</p>;
  const index=program.rows.findIndex(row=>origin+row[2]<=time && time<origin+row[3]);
  const op=program.rows[index];
  if(!op) return null;
  return <div className="rp-operator">
    <small>关键路径 · {op[4]} {op[1]!=null?" · Rank "+op[1]:""}</small>
    <b>{op[0]}</b>
    <span>{fmt(origin+op[2])}–{fmt(origin+op[3])} ms</span>
    <div className="rp-op-nav">
      <button disabled={!index} onClick={()=>seek(origin+program.rows[index-1][2])}>‹ 上一项</button>
      <span>{index+1} / {program.rows.length}</span>
      <button disabled={index===program.rows.length-1} onClick={()=>seek(origin+program.rows[index+1][2])}>下一项 ›</button>
    </div>
  </div>;
}

export function ReplayTask({timeline,clock,flows,link,jumpFlow}) {
  const {request:q,select,time}=clock;
  const task=taskAt(timeline,q,time);
  const choices=useMemo(()=>timeline.requests.map(r=>
    <option key={r.id} value={r.id}>#{r.id} · P{r.producer+1} → D{r.consumer+1}</option>),[timeline]);
  const stages=stagesOf(q,timeline.cutoff);
  const related=useMemo(()=>flows.filter(f=>f.path.includes(link.id)),[flows,link]);
  const live=related.filter(f=>f.start<=time && time<f.end);
  const list=live.length?live:related;
  const chunks=useMemo(()=>{
    const trace=timeline.flows;
    if(!trace) return [];
    const routes=new Set(trace.routes.flatMap((route,i)=>route[3].includes(link.id)?[i]:[]));
    return trace.segments.filter(s=>routes.has(s[3])).map(([start,end,rate,route,batch])=>({
      start,end,rate,members:trace.batches[batch],kind:trace.routes[route][2],
    }));
  },[timeline,link]);
  const next=chunks.find(s=>s.start>time);
  return <div className="rp-task">
    <div className="rp-line"><b>请求 DAG · 当前任务</b>
      <select value={q.id} aria-label="追踪请求" onChange={e=>select(e.target.value,time)}>
        {choices}
      </select>
    </div>
    <div className="rp-stages">{stages.map(s=>
      <button key={s.label} className={time>=s.b?"done":time>=s.a?"current":""}
        title={s.label+" · "+fmt(s.a)+"–"+fmt(s.b)+" ms"}
        onClick={()=>select(q.id,s.a)}>{s.label}</button>)}</div>
    <div className="rp-line"><strong>{task.label}</strong><span>S{q.service+1} · {q.src} → {q.dst}</span></div>
    {task.members && <details><summary>{task.kind==="compute"?"Prefill":"Decode"} 同批 · {task.members.length} 个请求</summary>
      {task.members.map(id=><button className="text-button" key={id} onClick={()=>select(id,time)}>#{id}</button>)}
    </details>}
    <ActiveOperator seek={t=>select(q.id,t)} task={task} time={time} templates={timeline.templates}/>
    {task.kind==="network" && <p>{fmt(q.kvBytes/2**20)} MiB · {q.path?.join(" → ") || "机内"}</p>}
    <div className="rp-line"><button className="text-button" onClick={()=>select(q.id,q.arrival)}>请求到达</button>
      <button className="text-button" disabled={q.ready==null} onClick={()=>select(q.id,q.ready)}>KV 交接</button>
      <button className="text-button" disabled={q.decodeStart==null} onClick={()=>select(q.id,q.decodeStart)}>Decode 首步</button>
    </div>
    <div className="rp-flow-list">
      <div className="rp-line">
        <b>{link.id} · {live.length?"此刻传输":"窗口内流段"} {list.length}</b>
        {chunks.length>0 && <button className="text-button" onClick={()=>jumpFlow(next??chunks[0])}>
          {next?"下一流段 →":"首个流段 ↺"}
        </button>}
      </div>
      {list.slice(0,6).map((f,i)=><button className="rp-flow-card" key={i} onClick={()=>jumpFlow(f)}>
        <span>{f.kind} · {f.src} → {f.dst} · #{f.members[0]}{f.members.length>1?" 等 "+f.members.length+" 个请求":""}</span>
        <small>{fmt(f.start)}–{fmt(f.end)} ms · {fmt(f.rate*8)} Gbps</small>
      </button>)}
      {list.length>6 && <small>显示前 6 段</small>}
    </div>
  </div>;
}
