import React, {useEffect, useMemo, useRef, useState} from "react";
import {Minus, Plus, Scan, ExternalLink} from "lucide-react";
import {activityAt, concurrency, endOf, stagesOf, relatedRequests} from "./request-window.js";

const fmt = n => n.toLocaleString("zh-CN",{maximumFractionDigits:2});
const height=29;
const clamp=(x,max)=>Math.max(0,Math.min(max,x));

export function RequestWindow({result,selected,select,inspect,now}){
  const {timeline,span}=result;
  const {requests,cutoff}=timeline;
  const [view,setView]=useState({left:0,width:span});
  const [filter,setFilter]=useState("");
  const [onlyPeers,setOnlyPeers]=useState(false);
  useEffect(()=>{
    if(filter && +filter!==selected.service)setFilter("");
  },[selected.service,filter]);
  const [top,setTop]=useState(0);
  const [pointer,setPointer]=useState(null);
  const anchor=useRef(null);
  const list=useRef(null),drag=useRef(null);
  const {left,width}=view, right=left+width;
  const time=pointer==null ? null : left+pointer*width;
  const counts=useMemo(()=>time==null ? null : activityAt(requests,cutoff,time),[requests,cutoff,time]);
  const overview=useMemo(()=>concurrency(requests,cutoff,span),[timeline,span]);
  const peers=useMemo(()=>relatedRequests(timeline,selected),[timeline,selected]);
  const rows=useMemo(()=>requests.filter(q=>(!filter||q.service===+filter) && q.arrival<right && endOf(q,cutoff)>left &&
    (!onlyPeers || q===selected || peers.has(q.id))),[timeline,left,right,onlyPeers,selected,peers,filter]);
  const first=Math.max(0,Math.floor(top/height)-2);
  const pos=rows.indexOf(selected);
  function zoom(size,center=left+width/2){
    const w=Math.min(span,Math.max(1,size));
    setView({left:clamp(center-w/2,span-w),width:w});
  }
  useEffect(()=>{
    if(now!=null && (now<left || now>right)) zoom(width, now);
  },[now]);
  function locate(){
    const stop=endOf(selected,cutoff);
    zoom(Math.max(5,(stop-selected.arrival)*1.2),(selected.arrival+stop)/2);
  }
  useEffect(()=>{
    const el=list.current;
    if(pos>=0 && (pos*height<el.scrollTop || (pos+1)*height>el.scrollTop+el.clientHeight))
      el.scrollTop=Math.max(0,pos*height-el.clientHeight/2);
    if(pos<0)el.scrollTop=0;
    setTop(el.scrollTop);
  },[selected,onlyPeers,pos,rows.length]);
  function cursor(e){
    const rect=e.currentTarget.getBoundingClientRect();
    return (e.clientX-rect.left)*span/rect.width;
  }
  const tags=[...peers.values()].flat();
  return <section className="panel request-trace request-window">
    <div className="panel-head">
      <div><h2>全局请求时间线</h2><p>{requests.length} 个请求 · 峰值在途 {overview.peak} 个 · 全程 {fmt(span)} ms</p></div>
      <div className="window-controls">
        {result.service.profiles.length>1 && <select aria-label="时间线服务" value={filter} onChange={e=>{
          const value=e.target.value;
          setFilter(value);setOnlyPeers(false);
          if(value)select(requests.find(q=>q.service===+value).id);
          zoom(span);
        }}><option value="">全部服务</option>{result.service.profiles.map((p,i)=>
          <option key={i} value={i}>S{i+1} · {p.model}</option>)}</select>}
        <button className="btn" onClick={()=>{setFilter("");locate()}}>聚焦所选请求</button>
        <button className="btn" aria-label="缩小时间线" disabled={width>=span} onClick={()=>zoom(width*2)}><Minus size={15}/></button>
        <button className="btn" aria-label="放大时间线" disabled={width<=1} onClick={()=>zoom(width/2)}><Plus size={15}/></button>
        <button className="btn" onClick={()=>zoom(span)}><Scan size={15}/>全程</button>
      </div>
    </div>
    <div className="window-row window-overview">
      <span>在途请求数</span>
      <div className="window-brush" role="slider" aria-label="移动可视区间" tabIndex={0}
        aria-valuemin={0} aria-valuemax={Math.round(span-width)} aria-valuenow={Math.round(left)}
        aria-valuetext={fmt(left)+" 至 "+fmt(right)+" 毫秒"}
        onKeyDown={e=>{
          if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
          e.preventDefault();
          const start=e.key==="Home"?0:e.key==="End"?span-width:left+(e.key==="ArrowRight"?1:-1)*width/5;
          zoom(width,start+width/2);
        }}
        onPointerDown={e=>{
          e.currentTarget.setPointerCapture(e.pointerId);
          const t=cursor(e);
          if(width===span){anchor.current=t;return;}
          drag.current=t>=left && t<=right?t-left:width/2;
          zoom(width,t-drag.current+width/2);
        }}
        title="全程下拖选时间段，放大后拖动选区平移"
        onPointerMove={e=>{
          if(anchor.current!=null){
            const end=clamp(cursor(e),span),size=Math.abs(anchor.current-end);
            if(size>span*.005)zoom(size,(anchor.current+end)/2);
          }else if(drag.current!=null)zoom(width,cursor(e)-drag.current+width/2);
        }}
        onLostPointerCapture={()=>{drag.current=null;anchor.current=null;}}>
        <svg viewBox={"0 "+(-overview.peak)+" "+span+" "+(overview.peak||1)} preserveAspectRatio="none">
          <path d={overview.path}/>
        </svg>
        <i style={{left:left/span*100+"%",width:width/span*100+"%"}}/>
        <em className="playhead" style={{left:now/span*100+"%"}}/>
      </div>
      <span>{fmt(width)} ms</span>
    </div>
    <div className="window-row window-scale"><span>请求 · 实例</span>
      <div>{[0,.25,.5,.75,1].map(v=><span style={{left:v*100+"%"}} key={v}>{fmt(left+v*width)}</span>)}</div>
      <span>TTFT / ms</span></div>
    <div className="window-list" ref={list} onScroll={e=>setTop(e.target.scrollTop)}
      onPointerLeave={()=>setPointer(null)}
      onPointerMove={e=>{
        const track=e.currentTarget.querySelector(".window-track")?.getBoundingClientRect();
        setPointer(track && e.clientX>=track.left && e.clientX<track.right ? (e.clientX-track.left)/track.width : null);
      }}>
      {!rows.length && <p>区间内没有匹配请求。可拖动上方区间或返回全程。</p>}
      <div style={{height:height*rows.length,position:"relative"}}>
        {rows.slice(first,first+18).map((r,i)=>{
          const notes=peers.get(r.id);
          const stages=stagesOf(r,cutoff);
          return <button key={r.id} className={"window-row window-request"+(notes?" peer":"")}
            aria-pressed={r===selected} style={{top:(first+i)*height,height}}
            title={["#"+r.id+"　"+result.service.profiles[r.service??0].model+"　"+r.src+" → "+r.dst,...(notes??[]),...stages.map(s=>s.label+" "+fmt(s.b-s.a)+" ms")].join("\n")}
            onClick={e=>{
              const track=e.target.closest(".window-track");
              if(!track || !e.detail) return select(r.id);
              const rect=track.getBoundingClientRect();
              const at=left+(e.clientX-rect.left)*width/rect.width;
              const segment=stages.find(s=>s.label===e.target.dataset.stage);
              select(r.id,segment && (at<segment.a || at>=segment.b)?(segment.a+segment.b)/2:at);
            }} onDoubleClick={()=>inspect(r.id)}>
            <span><u title="打开单请求明细" onClick={e=>{e.stopPropagation();inspect(r.id)}}>#{r.id}</u><small>P{r.producer+1} D{r.consumer+1}</small></span>
            <span className="window-track">
              {stages.filter(s=>s.a<right && s.b>left).map(({a,b,kind,label})=><i key={label} data-stage={label} className={kind}
                title={label+"　"+fmt(a)+" – "+fmt(b)+" ms"}
                style={{left:clamp(a-left,width)/width*100+"%",width:(Math.min(b,right)-Math.max(a,left))*100/width+"%"}}/>)}
              {now>=left && now<=right && <em className="playhead" style={{left:(now-left)/width*100+"%"}}/>}
              {pointer!=null && <em style={{left:pointer*100+"%"}}/>}
              {r.first>=left && r.first<right && <b title={"首 token "+fmt(r.first)+" ms"} style={{left:(r.first-left)/width*100+"%"}}/>}
            </span>
            <span>{r.ttft==null?"—":fmt(r.ttft)}</span>
          </button>;
        })}
      </div>
    </div>
    <div className="window-key">
      <span className="queue">排队</span><span className="compute">Prefill</span>
      <span className="network">KV 交接</span><span className="decode">Decode</span>
      <span className="token">首 token</span>
      <small>{counts
        ? fmt(time)+" ms　全局排队 "+counts.queue+" · Prefill "+counts.compute+" · KV "+counts.network+" · Decode "+counts.decode
        : "区间内 "+rows.length+" 个请求　·　拖选上方曲线可放大"}</small>
    </div>
    <div className="window-selection">
      <strong>#{selected.id}　S{(selected.service??0)+1} · {result.service.profiles[selected.service??0].model}</strong>
      {[...new Set(tags)].map(t=><span key={t}>{t} {tags.filter(x=>x===t).length}</span>)}
      {!peers.size && <span>未发现同批或争用重叠的请求</span>}
      <label><input type="checkbox" checked={onlyPeers} onChange={e=>{setOnlyPeers(e.target.checked);setFilter("");if(pos<0)zoom(span)}}/>只看关联请求</label>
      <button className="text-button" onClick={()=>inspect(selected.id)}>单请求明细 <ExternalLink size={13}/></button>
    </div>
  </section>;
}
