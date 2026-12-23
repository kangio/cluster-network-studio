import React,{useEffect,useState} from "react";
import {Plus,Trash2,ArrowLeftRight,ChevronDown} from "lucide-react";
import {useTopology} from "./use-topology.js";
import {poolChoices,stages,theoryApi} from "./roofline.js";
import {SERVICE_FIELDS,SERVICE_REQUEST_LIMIT,serviceProfile} from "./service.js";
import "./service-editor.css";

const roleNames={prefill:"Prefill",decode:"Decode"};
const defaults={prefillBatch:8,prefillWaitMs:0,decodeSlots:8,batchWaitMs:0,transferMs:0,memoryPercent:100,precision:"W8A8",dispatch:"roundRobin",batching:"continuous"};
const fields=Object.fromEntries([
  ...SERVICE_FIELDS,
  ["input","输入长度","token",1,100000],["output","输出长度","token",2,10000],
  ["prefillBatch","Prefill 最大批量","请求",1,128],
  ["prefillWaitMs","Prefill 空闲组批等待","ms",0,1000,.1],
  ["decodeSlots","Decode 最大活跃序列","请求",1,128],
  ["batchWaitMs","Decode 空闲组批等待","ms",0,1000,.1],
  ["memoryPercent","单卡显存使用上限","%",10,100],
  ["transferMs","KV 收发处理时间","ms/请求",0,10000,.001],
].map(([key,label,suffix,min,max,step])=>[key,{label,suffix,min,max,step}]));

function PoolMatrix({deployments,pipeline,allocation,change,error}){
  function cell(role,pool,name){
    const choices=poolChoices(pipeline[role]);
    const selected=choices.find(x=>x.pool===pool);
    const value=allocation?.[role].filter(x=>x.pool===pool).length;
    const label=name+" "+roleNames[role];
    const set=list=>change({pipeline:{...pipeline,[role]:list}});
    return <div className="claim" key={role}>
      <input type="checkbox" aria-label={label} checked={!!selected}
        onChange={e=>set(e.target.checked?[...choices,{pool}]:choices.filter(x=>x.pool!==pool))}/>
      {selected ? <input type="number" min={1} aria-label={label+" 实例数"}
        placeholder={value?"自动 · "+value:"自动"} value={selected.count??""}
        onChange={e=>set(choices.map(x=>x===selected?{pool,count:e.target.value===""?undefined:+e.target.value}:x))}/>
        : <span>未使用</span>}
    </div>;
  }
  const ids=[...new Set([...deployments.map(x=>x.id),...stages.flatMap(k=>poolChoices(pipeline[k]).map(x=>x.pool))])];
  return <section className="pool-matrix">
    <div className="editor-title"><h3>实例分配</h3>
      <button className="text-button" onClick={()=>change({pipeline:{...pipeline,prefill:pipeline.decode,decode:pipeline.prefill}})}>
        <ArrowLeftRight size={13}/> 交换 P / D</button>
    </div>
    <div className="assignment-row header"><span>资源池</span><span>已部署</span><span>Prefill</span><span>Decode</span></div>
    {ids.map(id=>{
      const rule=deployments.find(d=>d.id===id);
      const cluster=rule?.cluster;
      const name=rule?.label??id;
      const type=rule?.cardModel;
      return <div key={id} className="assignment-row">
        <div><strong>{cluster && cluster+" / "}{name}</strong>
          <small>{rule?(type||"待绑定卡型")+" · "+rule.cardsPerInstance+" 卡/实例":"资源池已移除"}</small></div>
        <span>{rule?.current??"—"}</span>{stages.map(role=>cell(role,id,name))}
      </div>;
    })}
    {error?<p role="alert">{error}</p>:<p>可跨池勾选。留空时，各服务和阶段均分池内剩余实例，按列表顺序分配余数。</p>}
  </section>;
}

export function ServiceLoad({workload:w,update,names,topologyModel:model,Field,Select}){
  const services=w.services??[];
  const [active,setActive]=useState(0);
  const [models,setModels]=useState([]);
  const [error,setError]=useState("");
  useEffect(()=>{theoryApi("models").then(rows=>setModels(rows.map(x=>x.name))).catch(e=>setError(e.message))},[]);
  const index=Math.min(active,Math.max(services.length-1,0));
  const item=services[index];
  const pd=services.some(s=>s.pipeline);
  const scene=useTopology(model?{model}:null,{mode:w.mode,services:services.map(({pipeline})=>({pipeline}))});
  const deployments=scene.deployments??[];
  const allocation={items:scene.data?.allocations,error:scene.error??scene.data?.allocationError};
  const totalRate=services.reduce((n,s)=>n+Number(s.rate),0);
  const count=w.seconds*totalRate;
  const domains=Object.entries(names.display.domains);
  function asPD(s){
    const {domain,model,rate,input,output,precision,memoryPercent,ttftLimit,tpotLimit}=s;
    return {domain,model,rate,input,output,precision,memoryPercent,ttftLimit,tpotLimit,theory:true,
      decodeSlots:8,transferMs:0,pipeline:{prefill:deployments[0].id,decode:(deployments[1]??deployments[0]).id}};
  }
  function asFixed(s){
    const defaults=scene.data?.defaults?.[0];
    const domain=defaults?.domain??domains[0]?.[0];
    const {model,rate,input,output,precision,memoryPercent,ttftLimit,tpotLimit}=s;
    return {...serviceProfile(domain,model),rate,input,output,precision,memoryPercent,ttftLimit,tpotLimit,
      instances:defaults?.instances??1};
  }
  function setLayout(layout){
    setActive(0);
    if(layout==="pd" && !deployments.length)return;
    if(layout==="pd")update({serviceLayout:layout,fixedServices:services,
      services:w.pipelineServices?.length?w.pipelineServices:w.pipelineService?[w.pipelineService]:services.map(asPD)});
    else update({serviceLayout:layout,pipelineServices:services,pipelineService:undefined,
      services:w.fixedServices?.length?w.fixedServices:services.map(asFixed)});
  }
  function add(){
    const nextModel=models.find(m=>!services.some(s=>s.model===m))??item?.model??"Qwen3-32B";
    const base=serviceProfile(domains.at(-1)?.[0],nextModel);
    const next=pd?{...base,theory:true,decodeSlots:8,transferMs:0}:{...base,instances:1};
    if(pd){
      next.pipeline={...item.pipeline};
      for(const role of stages)next.pipeline[role]=poolChoices(item.pipeline[role]).map(({pool})=>({pool}));
    }
    if(item)for(const key of ["rate","input","output","ttftLimit","tpotLimit","decodeSlots"])
      if(item[key]!=null)next[key]=item[key];
    setActive(services.length);
    update({services:[...services,next]});
  }
  function change(values){update({services:services.map((s,i)=>i===index?{...s,...values}:s)})}
  const input=key=><Field key={key} {...fields[key]} value={item[key]??defaults[key]} onChange={v=>change({[key]:v})}/>;
  const select=(key,label,options)=><Select label={label} value={item[key]??defaults[key]} options={options} onChange={v=>change({[key]:v})}/>;
  const options=item&&!models.includes(item.model)?[[item.model,item.model+(models.length?" · 未注册":"")],...models]:models;
  return <div className="service-editor">
    <div className="load-controls">
      {(deployments.length || pd)?<Select label="部署方式" value={pd?"pd":"fixed"}
        options={[["fixed","固定实例"],["pd","Prefill / Decode 分离"]]} onChange={setLayout}/>:null}
      <Field label="请求投放时长" suffix="秒" min={2} max={30} value={w.seconds} onChange={seconds=>update({seconds})}/>
      <output aria-live="polite">{services.length} 个服务　·　{totalRate} 请求/s　·　共 {count.toLocaleString()} 个请求
        {count>SERVICE_REQUEST_LIMIT&&<b role="alert">　超出 5,000 个请求上限</b>}</output>
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="service-layout">
      <aside className="service-list">
        <div className="editor-title"><h3>推理服务</h3><button className="text-button" disabled={services.length>=8 || (pd && !item?.pipeline)} onClick={add}><Plus size={14}/>添加服务</button></div>
        {services.map((s,i)=>{
          const a=allocation.items?.[i];
          return <button key={i} className="service-tab" aria-pressed={i===index} onClick={()=>setActive(i)}>
            <strong><small>S{i+1}</small>{s.model}</strong>
            <span>{s.precision??"W8A8"}　·　{s.rate} 请求/s</span>
            <span>{pd?(a?"P "+a.prefill.length+" 实例　D "+a.decode.length+" 实例":"待分配实例"):names.domain(s.domain)+" · "+s.instances+" 实例"}</span>
          </button>;
        })}
      </aside>
      {item&&<div className="service-content" key={index+":"+pd}>
        <div className="editor-title"><h3>S{index+1}　模型与请求</h3>
          {services.length>1&&<button className="text-button remove" onClick={()=>{
            update({services:services.filter((_,i)=>i!==index)});setActive(Math.max(0,index-1));
          }}><Trash2 size={13}/>移除服务</button>}
        </div>
        <div className="form-grid three">
          {select("model","模型",options)}
          {select("precision","数据类型",["W8A8","BF16","FP16"])}
          {input("rate")}{input("input")}{input("output")}{input(pd?"decodeSlots":"instances")}
          {input("ttftLimit")}{input("tpotLimit")}
          {!pd && select("domain","网络域",domains)}
        </div>
        {pd && !scene.deployments && <p>{scene.error??"正在加载实例池…"}</p>}
        {pd&&item.pipeline&&scene.deployments&&<PoolMatrix {...{deployments,change}} pipeline={item.pipeline} allocation={allocation.items?.[index]} error={allocation.error}/>}
        <details className="service-advanced">
          <summary><ChevronDown size={15}/>高级配置 <span>{pd?((item.dispatch==="leastBusy"?"按负载分配":"轮转分配")+" · "+(item.batching==="static"?"静态组批":"连续组批")):"存储依赖"}</span></summary>
          <div className="form-grid three">
            {pd?<>{select("dispatch","请求分配",[["roundRobin","轮转分配"],["leastBusy","按负载分配"]])}
              {select("batching","Decode 组批",[["continuous","连续组批"],["static","静态组批"]])}
              {input("prefillBatch")}{input("prefillWaitMs")}{input("batchWaitMs")}{input("transferMs")}</>:<>{input("readMB")}{input("background")}</>}
            {input("memoryPercent")}
          </div>
          {pd&&<p>Prefill 按完整输入组批，Decode 按步生成。两端上限均按实例计算，显存不足时自动下调。空闲时等待 0 ms 表示立即启动，有积压仍会组批。等待期间满批提前启动。KV 收发处理时间每次交接加一次。</p>}
        </details>
      </div>}
    </div>
  </div>;
}
