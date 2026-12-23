import React, { useEffect, useState } from "react";
import { theoryApi } from "./roofline.js";
import { useTopology } from "./use-topology.js";
import "./experiments.css";

const roles = [["prefill", "Prefill"], ["decode", "Decode"]];
export function CardBindings({model,adopt}) {
  const [cards,setCards] = useState([]);
  const [error,setError] = useState("");
  useEffect(()=>{ theoryApi("cards").then(setCards).catch(e=>setError(e.message)); },[]);
  const hosts = model.models.filter(s=>s.kind==="compute");
  if(!hosts.length) return null;
  return <div className="card-bindings">
    {hosts.map(spec=><label key={spec.id}>{spec.name}
      <select aria-label={spec.name+" 卡型"} value={spec.cardModel || ""} disabled={!cards.length}
        onChange={e=>adopt({...model, models:model.models.map(x=>x.id===spec.id?{...x,cardModel:e.target.value}:x)})}>
        <option value="" disabled>选择卡型</option>
        {[...new Set([...cards,spec.cardModel].filter(Boolean))].map(c=><option key={c}>{c}</option>)}
      </select>
      {spec.cards ? " · "+spec.cards+" 卡/台" : <input type="number" min="1" aria-label={spec.name+" 每节点卡数"} placeholder="卡数"
        onBlur={e=>{const cards=e.target.valueAsNumber;
          if(Number.isInteger(cards)&&cards>0)adopt({...model,models:model.models.map(x=>x.id===spec.id?{...x,cards}:x)});
        }}/>}
    </label>)}
    <small>{error}</small>
  </div>
}

const fmt = v => v == null ? "—" : v.toLocaleString("zh-CN",{maximumFractionDigits:3});
const metrics = [
  ["达标吞吐", "请求/s", r => r.service.throughput, 1],
  ["P99 首 token", "ms", r => r.service.p99, -1],
  ["P99 TPOT", "ms", r => worst(r,"tpot"), -1],
  ["请求完成率", "%", r => Math.min(...r.service.profiles.map(s => s.completion)), 1],
  ["网络消息 P99", "ms", r => r.p99, -1],
  ["链路峰值", "%", r => r.util, 0],
  ["无路由消息", "条", r => r.dropped, -1],
];
function worst(r,k) {
  const values = r.service.profiles.map(s => s[k]);
  return values.some(v => v == null) ? null : Math.max(...values);
}
function workloadKey(entry) {
  const w = entry.input.workload;
  return JSON.stringify([w.seconds,w.services.map(s =>
    [s.model,s.precision??"W8A8",s.input,s.output,s.rate,s.ttftLimit,s.tpotLimit])]);
}
function details(entry, network) {
  const {config,workload} = entry.input;
  const profile = entry.summary.service.profiles[0];
  const t = profile.roofline;
  const rows = [
    ["模型",workload.services.map(x => x.model).join(" · ")],
    ["数据类型",workload.services.map(s=>s.precision??"W8A8").join(" · ")],
    ["投放",workload.services.map(x => x.rate).join(" + ")+" 请求/s × "+workload.seconds+" s"],
    ["输入 / 输出",workload.services.map(x => x.input+" / "+x.output).join(" · ")],
    ["TTFT / TPOT 目标",workload.services.map(x => x.ttftLimit+" / "+x.tpotLimit+" ms").join(" · ")],
    ["执行引擎",entry.summary.engine || "时间步仿真"],
    ["计算方式",t || profile.estimateVersion ? "Roofline · "+(t?.version??profile.estimateVersion) : "历史输入"],
  ];
  for(const [i,p] of entry.summary.service.profiles.entries()){
    const s=workload.services[i],prefix="S"+(i+1)+" · ";
    rows.push([prefix+"达标吞吐",fmt(p.goodput)+" 请求/s"],[prefix+"P99 TTFT / TPOT",fmt(p.ttft)+" / "+fmt(p.tpot)+" ms"]);
    if(!p.deployment)continue;
    rows.push([prefix+"Prefill 组批",p.prefillLimits?
      "上限 "+(s.prefillBatch??8)+" / 有效 "+[...new Set(p.prefillLimits)].join("、")+" / 等待 "+(s.prefillWaitMs??0)+" ms":"历史单请求"]);
    rows.push([prefix+"分配 / Decode 组批",(s.dispatch==="leastBusy"?"按负载":"轮转")+" / "+(s.batching==="static"?"静态":"连续")+
      " / 等待 "+(s.batchWaitMs??0)+" ms / 活跃上限 "+s.decodeSlots],
      [prefix+"显存上限",(s.memoryPercent??100)+"%"],[prefix+"KV / 请求",p.roofline?fmt(p.roofline.kvBytes/2**20)+" MiB":"—"]);
    if(p.roofline && roles.every(([k])=>(p.deployment[k].pools?.length??1)===1)){
      rows.push([prefix+"Prefill 单机参考 · 单请求",fmt(p.roofline.prefillMs)+" ms"],
        [prefix+"Decode 单机参考 · 单请求 / 满批",fmt(p.roofline.decodeMs[0])+" / "+fmt(p.roofline.decodeMs.at(-1))+" ms"]);
    }
    for(const [role,label] of roles){
      const d=p.deployment[role];
      rows.push([prefix+label,d.pools?.map(g=>g.pool+" · "+g.cardModel+" · "+g.count+" × "+g.cards+" 卡 · "+g.hosts+" 台/实例").join(" / ")
        ?? d.instances+" 实例 · "+d.cards+" 卡"]);
    }
  }
  if (config.model) {
    for(const side of entry.summary.coreRatios??[])
      rows.push([side.id+" · Core 收敛比",(side.ratio?side.ratio+":1":"不可达")+" · "+side.up+" Gbps"]);
    rows.push(["启用线缆总长",network?fmt(network.lengthKm)+" km":"—"]);
    rows.push(["启用链路",network?network.count+" 条 · "+fmt(network.gbps)+" Gbit/s 线速合计":"—"]);
  }
  return Object.fromEntries(rows);
}

export function CompareRuns({projects, go}) {
  const runs = projects.flatMap(p => p.history.filter(h => h.summary?.service && !h.fault)
    .map(h => ({...h,project:p.name}))).sort((a,b)=>b.time-a.time);
  // Duplicated projects retain the same immutable historical run IDs.
  const records = Array.from(new Map(runs.map(r => [r.id,r])).values());
  const [left,setLeft] = useState(records[1]?.id);
  const [right,setRight] = useState(records[0]?.id);
  const pair = [left,right].map(id => records.find(r=>r.id===id));
  const valid = pair.every(Boolean) && left!==right;
  const a = useTopology(valid ? pair[0].input.config : null);
  const b = useTopology(valid ? pair[1].input.config : null);
  const info = valid ? pair.map((entry,i)=>details(entry,[a,b][i].data?.network)) : [];
  const consistent = valid && pair[0].summary.engine===pair[1].summary.engine && workloadKey(pair[0])===workloadKey(pair[1]);
  return <div className="experiment">
    <div className="compare-title"><div><h1>运行对比</h1>
      <p>从所有项目中选择两次独立的推理评估，核对输入变化和业务表现。</p></div>
      <button className="btn primary" onClick={()=>go("simulation")}>返回评估工作台</button></div>
    {records.length<2 ? <section className="panel panel-body">已记录 {records.length} 次推理评估。修改模型、设备或组网后再次运行，即可对比。</section> :
    <>
      <div className="compare-pair">{pair.map((h,i)=><section className="panel panel-body" key={i}>
        <b>{i?"B　对照运行":"A　基准运行"}</b>
        <select aria-label={i?"对照运行":"基准运行"} value={h?.id} onChange={e=>(i?setRight:setLeft)(e.target.value)}>
          {records.map(x=><option value={x.id} key={x.id}>{x.project} · {x.summary.service.profiles.map(y=>y.model).join("/")} · {new Date(x.time).toLocaleString()} · {x.id.slice(0,5)}</option>)}
        </select>
        <strong>{fmt(h.summary.service.throughput)} <small>达标请求/s</small></strong>
        <span>{h.summary.pass?"正常场景通过":"存在未达标项"}</span>
      </section>)}</div>
      {!valid ? <p>请选择两次不同运行。</p> : <>
        <p className="compare-notice">{consistent?"模型、请求量、长度与服务目标一致。请核对卡数和其余配置，再判断变化原因。":"执行引擎、模型、请求量、长度或服务目标不同。以下仅比较观测值，不能将差异归因于硬件或组网。"}</p>
        <section className="panel table-wrap"><table><thead><tr><th>业务指标</th><th>基准 A</th><th>对照 B</th><th>变化 B − A</th></tr></thead>
          <tbody>{metrics.map(([label,unit,get,direction])=>{
            const [a,b] = pair.map(r=>get(r.summary)),delta = a==null||b==null?null:b-a;
            return <tr key={label}><td>{label} · {unit}</td><td>{fmt(a)}</td><td>{fmt(b)}</td>
              <td className={delta*direction>0?"better":delta*direction<0?"worse":""}>{delta>0?"+":""}{fmt(delta)}</td></tr>;
          })}</tbody></table></section>
        <section className="panel table-wrap"><table><thead><tr><th>输入与估时</th><th>基准 A</th><th>对照 B</th></tr></thead>
          <tbody>{[...new Set(info.flatMap(Object.keys))].map(k=><tr key={k} className={info[0][k]!==info[1][k]?"changed":""}><td>{k}</td>{info.map((x,i)=><td key={i}>{x[k]??"—"}</td>)}</tr>)}</tbody></table></section>
        <p>多服务显示总吞吐及最差服务时延和完成率，达标吞吐按包含排空的时长计算。</p>
        <details><summary>查看两次完整输入快照</summary><div className="compare-pair">{pair.map(x=><pre key={x.id}>{JSON.stringify(x.input,null,2)}</pre>)}</div></details>
      </>}
    </>}
  </div>;
}
