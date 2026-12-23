import React,{useState} from "react";

export const labels={
  prefillQueue:"Prefill 排队",prefillCompute:"Prefill 算子",prefillLocal:"Prefill 机内通信",
  prefillRemote:"Prefill 跨机集合通信",prefillWait:"Prefill 集合通信竞争",
  kvWire:"KV 独占传输",kvWait:"KV 带宽竞争",propagation:"线缆传播",forwarding:"转发与交接开销",
  decodeQueue:"Decode 排队",decodeCompute:"Decode 算子",decodeLocal:"Decode 机内通信",
  decodeRemote:"Decode 跨机集合通信",decodeWait:"Decode 集合通信竞争"
};
const states={prefill_queue:"Prefill 排队",prefill:"Prefill 执行中",decode_queue:"Decode 排队",
  decode:"Decode 执行中",network:"KV 交接中",unreachable:"KV 无路由",collective_unreachable:"集合通信无路由"};
const fmt=v=>v.toLocaleString("zh-CN",{maximumFractionDigits:4});
const name=k=>k.startsWith("sw/")?"交换机 "+k.slice(3):"链路 "+k.slice(3);
const captions={ttft:"P99 TTFT",tpot:"P99 TPOT",e2e:"P99 端到端"};
const classify=k=>k.endsWith("Queue")||k.endsWith("Wait")?"queue":k.startsWith("kv")||k.endsWith("Remote")||k.endsWith("Local")||["forwarding","propagation"].includes(k)?"network":k.startsWith("decode")?"decode":"compute";
export function Attribution({result,onPick,select,onReplay}) {
  const [metric,setMetric]=useState("ttft");
  const [all,setAll]=useState(false);
  const [scope,setScope]=useState("");
  const {dag}=result;
  const attribution=result.timeline.serviceAttribution?.[scope]??result.attribution;
  const point=attribution[metric];
  const parts=Object.entries(point?.parts??{}).filter(([,v])=>v>1e-7).sort((a,b)=>b[1]-a[1]);
  const incomplete=Object.entries(attribution.incomplete);
  const pathButtons=path=><div className="trace-path">{path.map(k=><button key={k} onClick={()=>onPick(result.links.find(l=>l.id===k))}>{k}</button>)}</div>;
  return <section className="panel request-trace attribution">
    <div className="panel-head"><h2>P99 请求耗时分解</h2>
      {result.service.profiles.length>1 && <div className="window-controls">
        <select aria-label="归因服务" value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="">全部请求</option>
          {result.service.profiles.map((p,i)=><option key={i} value={i}>S{i+1} · {p.model}</option>)}
        </select>
      </div>}
      <div className="segmented">{Object.entries(captions).map(([id,title])=>
        <button key={id} className={metric===id?"selected":""} onClick={()=>setMetric(id)}>{title}</button>)}</div>
    </div>
    {!!incomplete.length && <p className="trace-alert">未完成请求　{incomplete.map(([k,n])=>states[k]+" "+n+" 个").join("　")}。分位数仅统计已完成请求。</p>}
    {point && <div className="attribution-grid">
      <div>
        <div className="trace-tools"><strong>{captions[metric]}　{fmt(point.total)} ms</strong>
          <button className="text-button" onClick={()=>select(point.request,metric!=="ttft")}>请求 #{point.request} 明细</button>
          <button className="text-button" onClick={()=>onReplay({requestId:point.request,metric})}>回放请求 →</button></div>
        {parts.slice(0,all?undefined:5).map(([k,v])=><div className="trace-line" key={k}>
          <span>{labels[k]}</span><div className="trace-range"><i className={classify(k)} style={{width:100*v/point.total+"%"}}/></div>
          <b>{fmt(v)} ms</b><span>{(100*v/point.total).toFixed(1)}%</span></div>)}
        {parts.length>5 && <button className="text-button" onClick={()=>setAll(!all)}>{all?"收起":"展开全部 "+parts.length+" 项"}</button>}
      </div>
      <div className="constraint-notes">
        <strong>最大耗时项　{labels[point.largest]}</strong>
        <p>{metric==="tpot"?"按该请求首 token 之后的生成步取平均。":"按该请求实际执行路径分解，排队、传输与竞争分别计时。"}</p>
        {point.waitingOn.length>0 && <p>KV 竞争资源　{point.waitingOn.map(name).join("、")}</p>}
        {point.limitedBy.length>0 && <p>KV 独占速率上限由 {point.limitedBy.map(name).join("、")} 共同决定。</p>}
        {result.coreRatios?.map(row=><p key={row.network+row.id}>{row.id}　{row.ratio?row.ratio+":1":"无上联"}　{row.down} / {row.up} Gbps</p>)}
        <p>占比反映时延构成。扩容收益需通过独立运行对比验证。</p>
      </div>
    </div>}
    <details className="dag-routes"><summary>集合通信与物理路径　{fmt(dag.executions)} 个计算批次 · {fmt(dag.transfers??0)} 次跨机传输</summary>
      {!dag.routes.length ? <p>未产生跨机集合流量。单节点实例的集合通信在机内完成。</p> :
      <div className="table-wrap"><table><thead><tr><th>通信类型</th><th>物理端点</th><th>提交量</th><th>经过链路 · 按提交量展示前 50 项</th></tr></thead>
        <tbody>{dag.routes.map((row,i)=><tr key={i}><td>{row.traffic}</td><td>{row.src} → {row.dst}</td>
          <td>{fmt(row.bytes/2**20)} MiB</td><td>{pathButtons(row.path)}</td></tr>)}</tbody></table></div>}
    </details>
  </section>;
}
