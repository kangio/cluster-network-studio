import React, {useEffect, useMemo, useState} from "react";
import {theoryApi} from "./roofline.js";
import "./request-trace.css";
import {RequestWindow} from "./request-window.jsx";
import {endOf} from "./request-window.js";
import { Attribution } from "./attribution.jsx";

const ms = n => n == null ? "—" : n.toLocaleString("zh-CN",{maximumFractionDigits:4});
const status = {collective_unreachable:"集合通信无路由",completed:"已完成",unreachable:"无路由",network:"交接中",decode:"生成中",
  prefill:"预填充中",prefill_queue:"等待 Prefill",decode_queue:"等待 Decode"};

export function timedOperators(rows, delays, expected) {
  let shift=0,index=0;
  const ops=rows.map(([name,rank,a,b,kind,...rest])=>{
    const start=a+shift;
    if(delays && kind==="network") shift+=delays[index++]-(b-a);
    return [name,rank,start,b+shift,kind,...rest];
  });
  if ((delays && index!==delays.length) || !ops.length ||
      !Number.isFinite(ops.at(-1)[3]) || Math.abs(ops.at(-1)[3]-expected)>1e-6)
    throw Error("算子估时已变化，请重新评估后再打开明细。");
  return ops;
}

export function fetchOperators(shape,batch,width,signal,prefillBatch=1) {
  return theoryApi("operators?batch="+batch+"&width="+width+"&prefillBatch="+prefillBatch,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(shape),signal});
}

function Operators({shape:baseShape, shapes, request, segments, templates, placements, pick}) {
  const [token,setToken]=useState(0);
  const [list,setList]=useState([]);
  const [error,setError]=useState("");
  const [page,setPage]=useState(0);
  const [query,setQuery]=useState("");
  const shape=(token?shapes?.[1]?.[request.consumer]:shapes?.[0]?.[request.producer])??baseShape;
  const index=request.firstStep+token-1;
  const group=token ? segments.find(s=>s.index<=index && s.index+s.count>index) : null;
  const batch=group?.members.length ?? 0;
  const origin=group ? group.start+(index-group.index)*group.interval : request.start;
  const expected=group?.interval ?? request.ready-request.start;
  const cost=group?.cost ?? request.pCost;
  const delays=templates[cost?.template];
  const width=cost?.width??1;
  const map=group?placements[1][request.consumer]:placements[0][request.producer];
  useEffect(()=>{
    const controller=new AbortController();
    setList([]);setError("");
    fetchOperators(shape,batch,width,controller.signal,cost?.prefillBatch).then(ops=>{
      if(!controller.signal.aborted)setList(timedOperators(ops,delays,expected));
    })
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[shape,batch,expected,width,delays,cost?.prefillBatch]);
  const rows=list.filter(row=>row[0].toLowerCase().includes(query.toLowerCase()));
  const start=Math.min(page*10,Math.max(0,Math.floor((rows.length-1)/10)*10));
  return <div className="trace-ops">
    <div className="trace-tools">
      <label>计算阶段<select aria-label="查看算子的计算阶段" value={token} onChange={e=>{setToken(+e.target.value);setPage(0);}}>
        <option value="0">Prefill</option>
        {Array.from({length:request.tokens??0},(_,i)=><option key={i} value={i+1}>Decode · 第 {i+1} 个 token</option>)}
      </select></label>
      <input type="search" aria-label="筛选算子" placeholder="按层或算子名筛选" value={query}
        onChange={e=>{setQuery(e.target.value);setPage(0)}}/>
      <span>{group ? "实例 "+(request.consumer+1)+" · 第 "+(index+1)+" 步 · 同批 "+group.members.join("、") : "实例 "+(request.producer+1)+" · 同批 "+(cost?.prefillBatch??1)+" 个请求"}</span>
    </div>
    {error || !list.length ? <p>{error || "正在加载算子…"}</p> :
      <><p>关键路径共 {list.length} 项，合计 {ms(list.at(-1)[3])} ms。各项为理论估时，起止时间与请求使用同一仿真时钟。</p>
      <div className="table-wrap"><table><thead><tr>
        <th>算子 / 通信</th><th>执行单元</th><th>Rank</th><th>开始 ms</th><th>结束 ms</th><th>耗时 μs</th><th>HBM MiB</th>
      </tr></thead><tbody>{rows.slice(start,start+10).map(([name,rank,a,b,engine,flops,hbm,moves],i)=>
        <tr key={i}><td title={flops+" FLOPs"}>{name}
            {moves?.length>0 && map && <details>
              <summary>物理路径 · {moves.length}</summary>
              {moves.map(([a,b,n])=><div className="trace-path" key={a+"-"+b}>
                {map.hosts[a]} → {map.hosts[b]} · {ms(n/2**20)} MiB
                {map.paths[a][b].map(id=><button key={id} onClick={()=>pick(id)}>{id}</button>)}
              </div>)}
            </details>}</td><td>{engine}</td><td>{rank??"—"}</td>
          <td>{ms(origin+a)}</td><td>{ms(origin+b)}</td><td>{ms((b-a)*1000)}</td><td>{ms(hbm/2**20)}</td></tr>)}
      </tbody></table></div>
      <div className="trace-tools">{rows.length ? start+1 : 0}–{Math.min(start+10,rows.length)} / {rows.length}
        <button className="btn" disabled={!start} onClick={()=>setPage(page-1)}>上一页</button>
        <button className="btn" disabled={start+10>=rows.length} onClick={()=>setPage(page+1)}>下一页</button>
      </div></>}
  </div>;
}

export function RequestTrace({result,onPick,Modal,clock,onReplay}){
  const [open,setOpen]=useState(false);
  const {requests,steps,shape,cutoff}=result.timeline;
  const worst = key=>requests.reduce((a,b)=>(a[key]??-1)>=(b[key]??-1)?a:b);
  const [id,setId]=useState(()=>worst("ttft").id);
  const [full,setFull]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const r=clock?.request??requests.find(x=>x.id===id)??requests[0];
  const profile=result.service.profiles[r.service??0];
  const segments=useMemo(()=>steps[r.consumer].filter(s=>s.members.includes(r.id)),[steps,r]);
  const end=endOf(r,cutoff);
  const last=full ? end : r.first??end;
  const span=Math.max(1e-9,last-r.arrival);
  const stages=[
    ["Prefill 排队",r.arrival,r.start,"queue"],
    ["Prefill",r.start,r.ready,"compute"],
    ["KV 传输",r.ready,r.wireEnd,"network"],
    ["线缆传播",r.wireEnd,r.wireEnd==null?null:Math.min(last,r.wireEnd+r.propagationMs),"network"],
    ["转发与交接",r.wireEnd==null||r.wireEnd+r.propagationMs>last?null:r.wireEnd+r.propagationMs,r.received,"network"],
    ["Decode 排队",r.received,r.decodeStart,"queue"],
    ["Decode 首步",r.decodeStart,r.first,"decode"],
    ...(full?[["后续生成",r.first,r.end,"decode"]]:[]),
  ];
  return <>
    {clock ? <RequestWindow result={result} selected={r} select={clock.select} now={clock.time}
      inspect={id=>{clock.select(id,clock.time);setOpen(true)}}/> :
    <Attribution onReplay={onReplay} result={result} onPick={onPick} select={(id,full)=>{
      setId(id);setFull(full);setOpen(true);
    }}/>}
    {open && <Modal title={"单请求明细 · #"+r.id+"　"+profile.model+" / "+profile.roofline.precision} className="trace-modal" close={()=>setOpen(false)}>
    <section id="trace-view" className="panel request-trace">
    <div className="panel-head"><strong>S{(r.service??0)+1}　P{r.producer+1} → D{r.consumer+1}</strong>
      <div className="segmented">
        <button className={!full?"selected":""} onClick={()=>setFull(false)}>到首 token</button>
        <button className={full?"selected":""} onClick={()=>setFull(true)}>完整请求</button>
      </div>
    </div>
    <div className="trace-tools">
      <label>请求<select aria-label="请求编号" value={r.id} onChange={e=>clock?clock.select(e.target.value):setId(e.target.value)}>
        {requests.map(x=><option key={x.id} value={x.id}>#{x.id}　{result.service.profiles[x.service??0].model}　{status[x.status]}　{ms(x.ttft)} ms</option>)}
      </select></label>
      <button className="text-button" onClick={()=>(clock?.select??setId)(worst("ttft").id)}>最慢首 token</button>
      <button className="text-button" disabled={!requests.some(r=>r.waitMs>0)} onClick={()=>(clock?.select??setId)(worst("waitMs").id)}>最长 KV 等待</button>
      <strong>{r.src} → {r.dst}</strong>
      <span>TTFT {ms(r.ttft)} ms　TPOT {ms(r.tpot)} ms</span>
    </div>
    <div className="trace-chart">
      <div className="trace-line"><small>仿真时间</small>
        <div className="trace-axis">{[0,.25,.5,.75,1].map(n=><span key={n}>{ms(r.arrival+span*n)}</span>)}</div><small>耗时 ms</small></div>
      {stages.map(([label,a,b,kind])=>{
        const stop=a==null?null:Math.min(last,b??last);
        const duration=stop==null||a>last?null:stop-a;
        return <div key={label} className="trace-line"><span>{label}</span>
          <div className="trace-range">{duration>0 && <i className={kind} title={ms(a)+" → "+ms(stop)+" ms"}
            style={{left:(a-r.arrival)*100/span+"%",width:duration*100/span+"%"}}/>}</div>
          <b>{ms(duration)}{a!=null && b==null && r.status!=="unreachable"?"*":""}</b>
        </div>;
      })}
    </div>
    {r.status!=="completed" && <p>{r.failure ? "集合通信无法到达 "+r.failure : r.status==="unreachable"?"无可用路径，KV 未送达。":"到达排空上限，* 表示截断的阶段。"} 已生成 {r.tokens??0} 个 token。</p>}
    <div className="trace-foot">
      <span>KV {ms((r.kvBytes??profile.roofline.kvBytes)/2**20)} MiB</span>
      {r.lengthKm!=null && <span>路径 {ms(r.lengthKm)} km · 传播 {ms(r.propagationMs*1000)} μs</span>}
      <span>独占传输 {ms(r.soloMs)} ms</span><span>带宽竞争增加 {ms(r.waitMs)} ms</span>
      <button className="text-button" disabled={!r.ready} onClick={()=>setExpanded(!expanded)}>{expanded?"收起算子":"查看算子关键路径"}</button>
    </div>
    {r.waitingOn?.length>0 && <p>竞争资源　{r.waitingOn.map(k=>(k.startsWith("sw/")?"交换机 ":"链路 ")+k.slice(3)).join("、")}</p>}
    {r.path?.length>0 && <div className="trace-path">
      {r.path.map((k,i)=><React.Fragment key={k}>{i>0 && <span>→</span>}
        <button onClick={()=>onPick(result.links.find(l=>l.id===k))}>{k}</button></React.Fragment>)}
    </div>}
    {expanded && r.ready && <Operators key={r.id} request={r} templates={result.timeline.templates} placements={result.timeline.placements} pick={id=>onPick(result.links.find(l=>l.id===id))} shapes={result.timeline.shapes} shape={shape} segments={segments}/>}
  </section></Modal>}</>;
}
