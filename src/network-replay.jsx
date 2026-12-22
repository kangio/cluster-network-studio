import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { ObjectGraphView } from "./topology-view.jsx";
import { useTopology } from "./use-topology.js";
import { activityAt } from "./request-window.js";
import { frameAt, heatBands, heatColor, linkLabel, replayData } from "./replay.js";
import "./network-replay.css";

const fmt = (n, digits = 2) => n == null ? "—" : n.toLocaleString("zh-CN", {maximumFractionDigits:digits});
const pct = n => n == null ? "—" : fmt(n,3) + "%";
const startOf = (rows, i) => rows[i-1]?.t ?? 0;
const interval = (rows, i) => fmt(startOf(rows,i)) + "–" + fmt(rows[i].t) + " ms";
const modes = {
  util: ["链路利用率","%"], rate: ["全网传输速率"," GB/s"],
  latency: ["通信 P99"," ms"], queue: ["全网待传量"," MB"],
};

function pointerTime(e, end) {
  const box = e.currentTarget.getBoundingClientRect();
  return end * Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
}

// Horizontal segments describe whole buckets. Missing P99 samples stay blank.
function stepPath(rows, values, end, max) {
  return values.map((v,i) => {
    if (v == null) return "";
    const y = 100 - v * 98 / max;
    return (values[i-1] == null ? "M" + startOf(rows,i)*1000/end + " " : "V") +
      y + "H" + rows[i].t*1000/end;
  }).join("");
}

function Trend({rows, frame, seek, peak, link, duration, span, pd}) {
  const [mode, setMode] = useState("util");
  const util = mode === "util";
  const end = rows.at(-1).t;
  const values = useMemo(() => mode==="util" ? peak : rows.map(row => row[mode]), [rows,mode,peak]);
  const max = Math.max(0.001, ...values);
  const path = useMemo(() => stepPath(rows, values, end, max), [rows,values,end,max]);
  const selected = useMemo(() => util && stepPath(rows,link.series,end,max), [rows,link,end,max,util]);
  const left = startOf(rows,frame)/end*100;
  const width = rows[frame].t/end*100-left;
  const boundary = Math.min(100, duration/end*100);
  return <div className="rp-trend">
    <div className="segmented">{Object.entries(modes).map(([id,[label]]) =>
      <button key={id} className={mode===id?"selected":""} onClick={()=>setMode(id)}>{label}</button>)}</div>
    <div className="rp-readout">
      <span>{util ? "全网最高" : modes[mode][0]} <b>{values[frame]==null?"无完成样本":fmt(values[frame],3)+modes[mode][1]}</b></span>
      {util && <span>{link.id} <b>{pct(link.series[frame])}</b></span>}
    </div>
    <div className="rp-plot" onPointerDown={e=>{
      e.currentTarget.setPointerCapture(e.pointerId);
      seek(frameAt(rows,pointerTime(e,end)));
    }} onPointerMove={e=>{
      if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(frameAt(rows,pointerTime(e,end)));
    }}>
      <div className="rp-phase" style={{left:boundary+"%",right:Math.max(0,100-100*span/end)+"%"}}/>
      <span className="rp-y">{fmt(max,3)}{modes[mode][1]}</span>
      <svg viewBox="0 0 1000 104" preserveAspectRatio="none" aria-label="带宽与时延时序">
        <path d={path} stroke={util?"#8098b7":"#215ac0"} />
        {selected && <path d={selected} stroke="#185ad0"/>}
      </svg>
      <i className="rp-cursor" style={{left:left+"%",width:width+"%"}}/>
      <div className="rp-ticks">{[0,.25,.5,.75,1].map(n=><span key={n}>{fmt(n*end,1)}</span>)}</div>
    </div>
    <div className="rp-caption">时间（ms） · 投放至 {fmt(duration)} ms
      {span>duration && <> · 阴影为排空阶段</>} · 运行结束 {fmt(span)} ms
      {pd && end>span && " · 尾窗按完整窗口统计"}</div>
  </div>;
}

const Strip = memo(function Strip({link, rows, scale}) {
  const ref = useRef(null);
  useEffect(()=>{
    const ctx = ref.current.getContext("2d");
    const end = rows.at(-1).t;
    for (let i=0;i<rows.length;i++) {
      const x = Math.round(startOf(rows,i)/end*ctx.canvas.width);
      ctx.fillStyle = heatColor(link.series[i]*scale);
      ctx.fillRect(x,0,Math.round(rows[i].t/end*ctx.canvas.width)-x,1);
    }
  },[link,rows,scale]);
  return <canvas ref={ref} width={Math.max(1000,rows.length*2)} height={1}/>;
});

function Matrix({groups, rows, frame, selected, peaks, choose, scale}) {
  const end = rows.at(-1).t;
  return <div className="rp-matrix">
    <div className="rp-row rp-header"><span>物理链路</span><span>当前窗口</span>
      <span>0 ms　→　{fmt(end)} ms · 点击色带定位</span><span>全程峰值 · 首次出现</span></div>
    {groups.map(([name,links])=><React.Fragment key={name}>
      <div className="rp-group">{name} · {links.length} 条</div>
      {links.map(link=>{
        const index = peaks.get(link.id);
        return <div className={"rp-row"+(selected===link?" active":"")} key={link.id}>
          <button className="rp-name" title={link.a+" ↔ "+link.b} onClick={()=>choose(link,frame)}>
            {linkLabel(link)}{linkLabel(link)!==link.id && <small>{link.id}</small>}
          </button>
          <span><i style={{background:heatColor(link.down?null:link.series[frame]*scale)}}/>{link.down?"停用":pct(link.series[frame])}</span>
          <button className="rp-strip" disabled={link.down} aria-label={link.id+" 时间热力图"}
            onPointerMove={e=>{
              const i=frameAt(rows,pointerTime(e,end));
              e.currentTarget.title=link.id+" · "+interval(rows,i)+" · "+pct(link.series[i]);
            }}
            onClick={e=>choose(link,e.detail ? frameAt(rows,pointerTime(e,end)) : frame)}>
            {!link.down && <><Strip link={link} rows={rows} scale={scale}/>
              <i style={{left:((startOf(rows,frame)+rows[frame].t)/2/end*100)+"%"}}/></>}
          </button>
          <button className="rp-jump" disabled={index==null} onClick={()=>choose(link,index)}>
            {link.down?"—":index==null?"无流量":pct(link.peak)+" · "+interval(rows,index)}
          </button>
        </div>;
      })}
    </React.Fragment>)}
  </div>;
}

function LoadTopology({config, links, frame, selected, choose, scale}) {
  const {data,error} = useTopology(config);
  const graph = useMemo(()=>data && {...data.graph,links},[data,links]);
  const byId = useMemo(()=>new Map(links.map(l=>[l.id,l])),[links]);
  const hottest = list => list.filter(l=>!l.down).reduce((best,l)=>
    !best || l.series[frame]>best.series[frame] ? l : best, null) ?? list[0];
  const fromIds = ids=>hottest(ids.map(id=>byId.get(id)).filter(Boolean));
  if (!graph) return <div className="panel-body">{error || "正在加载评估快照拓扑…"}</div>;
  return <ObjectGraphView graph={graph} selection={{type:"link",ids:[selected.id]}}
    edgeLoad={ids=>{
      const l=fromIds(ids);
      const label=l.down?"停用":pct(l.series[frame]);
      return {color:heatColor(l.down?null:l.series[frame]*scale),title:l.id+" · "+label,label};
    }}
    onSelect={item=>{
      const l = ["edge","link"].includes(item.type) ? fromIds(item.ids) :
        hottest(links.filter(x=>item.ids.includes(x.a)||item.ids.includes(x.b)));
      if(l) choose(l,frame);
    }}/>;
}

export function NetworkReplay({entry,onPick}) {
  const {result,input} = entry;
  const {links,series:rows,timeline} = result;
  const data = useMemo(()=>replayData(links,rows),[links,rows]);
  const [frame,setFrame] = useState(data.peak);
  const [playing,setPlaying] = useState(false);
  const [speed,setSpeed] = useState(1);
  const [network,setNetwork] = useState("");
  const [topology,setTopology] = useState(false);
  const [relative,setRelative] = useState(false);
  const scale = relative && data.max[data.peak] ? 100/data.max[data.peak] : 1;
  const [selected,setSelected] = useState(data.busiest[data.peak] ?? links[0]);
  const visible = useMemo(()=>network?links.filter(l=>l.network===network):links,[network,links]);
  const groups = useMemo(()=>data.groups.map(([name,list])=>[name,network?list.filter(l=>l.network===network):list])
    .filter(([,list])=>list.length),[data,network]);
  const stats = useMemo(()=>{
    const values = selected?.series ?? [];
    const first = data.peaks.get(selected?.id);
    const highs = [], active = [];
    values.forEach((v,i)=>{
      if (v>0) active.push(i);
      if (first!=null && v===values[first]) highs.push(i);
    });
    return {highs,active:active.length};
  },[selected,data]);
  const last = rows.length-1;
  useEffect(()=>{
    if(!playing) return;
    if(frame>=last) { setPlaying(false); return; }
    const timer=setTimeout(()=>setFrame(i=>Math.min(last,i+1)),200/speed);
    return ()=>clearTimeout(timer);
  },[playing,frame,last,speed]);
  if(!selected || !rows.length) return <div className="notice">本次仿真没有链路采样。</div>;
  const seek = i=>{setPlaying(false);setFrame(i);};
  const choose = (link,i)=>{setSelected(link);seek(i);};
  const peak = data.peaks.get(selected.id);
  const sources = selected.windowSources?.[frame] ?? [];
  const other = selected.windowOtherMB?.[frame] ?? 0;
  const duration = input.workload.mode==="service" ? input.workload.seconds*1000 : input.workload.duration;
  const counts = timeline && activityAt(timeline.requests,timeline.cutoff,(startOf(rows,frame)+rows[frame].t)/2);
  const networks = [...new Set(links.map(l=>l.network).filter(Boolean))];
  return <section className="panel replay">
    <div className="panel-head">
      <div><h2>网络负载回放</h2><p>{result.engine?"50 ms 窗口 · 单向平均利用率取较大方向":"每个采样窗口内的单向峰值"} · 点击曲线或拖动时间轴查看同一窗口的全网负载</p></div>
      <button className="btn" disabled={!data.busiest[data.peak]} onClick={()=>{
        setNetwork("");choose(data.busiest[data.peak],data.peak);
      }}>全网峰值 {pct(data.max[data.peak])} · {interval(rows,data.peak)}</button>
    </div>
    <div className="rp-controls">
      <button disabled={frame===0} aria-label="上一窗口" onClick={()=>seek(frame-1)}><SkipBack size={15}/></button>
      <button className="btn primary" disabled={!last} onClick={()=>{
        if(!playing && frame===last) setFrame(0);
        setPlaying(!playing);
      }}>{playing?<Pause size={14}/>:<Play size={14}/>}{playing?"暂停":"播放"}</button>
      <button disabled={frame===last} aria-label="下一窗口" onClick={()=>seek(frame+1)}><SkipForward size={15}/></button>
      <select aria-label="回放速度" value={speed} onChange={e=>setSpeed(+e.target.value)}>
        {[.5,1,2,4].map(n=><option value={n} key={n}>{n*5} 窗/秒</option>)}
      </select>
      <input type="range" min="0" max={last} value={frame} aria-label="回放窗口" aria-valuetext={interval(rows,frame)} onChange={e=>seek(+e.target.value)}/>
      <strong>{interval(rows,frame)}</strong>
    </div>
    <div className="rp-body">
      <Trend pd={!!result.engine} rows={rows} frame={frame} peak={data.max} link={selected} seek={seek} duration={duration} span={result.span}/>
      <div className="rp-inspector">
        <div className="rp-line"><b>{linkLabel(selected)}</b><button className="text-button" onClick={()=>{setPlaying(false);onPick(selected);}}>全程详情</button></div>
        <p>{selected.id} · {selected.gbps} Gbps · {selected.a} ↔ {selected.b}</p>
        <div className="rp-line"><strong>{selected.down?"停用":pct(selected.series[frame])}</strong>
          {peak!=null && <button className="text-button" onClick={()=>choose(selected,peak)}>峰值 {pct(selected.peak)} · {interval(rows,peak)}</button>}</div>
        <div className="rp-line">
          <span>活跃 {stats.active} / {rows.length} 窗 · 峰值 {stats.highs.length} 窗</span>
          {stats.highs.length>1 && <button className="text-button" onClick={()=>seek(stats.highs.find(i=>i>frame)??stats.highs[0])}>下一峰值 →</button>}
        </div>
        <b>本窗口流量来源{sources.length>0 && " · 合计 "+fmt(sources.reduce((sum,[,mb])=>sum+mb,other),3)+" MB"}</b>
        {sources.length ? sources.map(([name,amount])=><div key={name} className="rp-line"><span>{name}</span><b>{fmt(amount,3)} MB</b></div>) :
          <p>{selected.series[frame]>0?"当前服务未提供分窗来源，可查看全程详情。":"本窗口无传输"}</p>}
        {other>0 && <div className="rp-line"><span>其他来源</span><b>{fmt(other,3)} MB</b></div>}
      </div>
    </div>
    <div className="rp-activity">
      <span>全网活跃链路 <b>{links.filter(l=>!l.down && l.series[frame]>0).length}</b></span>
      <span>最忙链路之一 <b>{data.busiest[frame]?.id ?? "—"}</b></span>
      {counts && <span>窗口中点在途请求　排队 <b>{counts.queue}</b>　Prefill <b>{counts.compute}</b>　KV 交接 <b>{counts.network}</b>　Decode <b>{counts.decode}</b></span>}
    </div>
    <div className="rp-switch">
      <div className="segmented">
        <button className={!topology?"selected":""} onClick={()=>setTopology(false)}>链路 × 时间热力图</button>
        {result.objectModel && <button className={topology?"selected":""} onClick={()=>setTopology(true)}>拓扑热力图</button>}
      </div>
      {networks.length>1 && <select aria-label="热力图网络" value={network} onChange={e=>{
        const n=e.target.value; setNetwork(n);
        if(n && selected.network!==n) choose(links.find(l=>l.network===n),frame);
      }}><option value="">全部网络</option>{networks.map(n=><option key={n} value={n}>{result.networkNames?.[n]??n}</option>)}</select>}
      <select aria-label="热力图色阶" value={relative?"relative":"absolute"} onChange={e=>setRelative(e.target.value==="relative")}>
        <option value="absolute">按链路利用率</option>
        <option disabled={!data.max[data.peak]} value="relative">相对全网峰值 {pct(data.max[data.peak])}</option>
      </select>
      <div className="rp-key">{heatBands.map(([,color,label])=><span key={label}><i style={{background:color}}/>{label}</span>)}</div>
    </div>
    {relative && <div className="rp-relative">色阶表示相对强度，当前全网峰值 {pct(data.max[data.peak])} 对应色阶 100%。文字仍显示实际利用率。</div>}
    {topology ? <LoadTopology scale={scale} config={input.config} links={visible} selected={selected} frame={frame} choose={choose}/> :
      <Matrix scale={scale} groups={groups} rows={rows} frame={frame} selected={selected} peaks={data.peaks} choose={choose}/>}
  </section>;
}
