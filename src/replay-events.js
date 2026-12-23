import { frameAt } from "./replay.js";
import { endOf, stagesOf } from "./request-window.js";

// Each segment carries a constant allocated MB/ms rate. Keep the same object
// across windows so a long-running transfer is not counted as multiple flows.
export function flowWindows(timeline, rows) {
  const windows = rows.map(()=>[]);
  const trace = timeline?.flows;
  if (!trace || !rows.length) return windows;
  for (const [start,end,rate,route,batch] of trace.segments) {
    const [src,dst,kind,path] = trace.routes[route];
    const flow = {start,end,rate,src,dst,kind,path,members:trace.batches[batch]};
    for (let i=frameAt(rows,start); i<rows.length && (i?rows[i-1].t:0)<end; i++)
      windows[i].push(flow);
  }
  return windows;
}

export function directions(flows, byId, requestId, time) {
  const load = new Map();
  for(const f of flows) {
    let from = f.src;
    for(const id of f.path) {
      const link = byId.get(id);
      if(!link) break;
      const forward = link.a===from;
      const dir = forward ? "ab" : "ba";
      if(!load.has(id)) load.set(id,{ab:0,ba:0});
      const mark = load.get(id);
      const active = f.start<=time && time<f.end;
      mark[dir] = Math.max(mark[dir], active ? (f.members.includes(requestId)?3:2) : 1);
      from=forward?link.b:link.a;
    }
  }
  return load;
}

// Decode runs with unchanged membership are stored as intervals, not one
// record per token. Prefer the actual next boundary to accumulated rounding.
export function stepAt(timeline, instance, time) {
  const steps=timeline.steps[instance];
  const open=timeline.openSteps?.[instance];
  if(open && open.start<=time && time<timeline.cutoff)
    return {...open,stop:timeline.cutoff,unfinished:true};
  let lo=0,hi=steps.length;
  while(lo<hi) {
    const mid=(lo+hi)>>>1;
    if(steps[mid].start<=time)lo=mid+1;
    else hi=mid;
  }
  const run=steps[lo-1];
  if(!run)return null;
  const end=run.end??run.start+run.count*run.interval;
  if(time>=end)return null;
  if(run.failed)return {...run,stop:end,unfinished:true};
  const offset=Math.min(run.count-1,Math.floor((time-run.start+1e-9)/run.interval));
  const start=run.start+offset*run.interval;
  return {...run,start,stop:offset===run.count-1?end:start+run.interval,index:run.index+offset};
}

export function taskAt(timeline, request, time) {
  const {cutoff,shapes,shape} = timeline;
  if(time<request.arrival || time>=endOf(request,cutoff)) return {label:time<request.arrival?"尚未到达":request.status==="completed"?"已完成":
    request.status.includes("unreachable")?"无路由":"已截断"};
  const stage=stagesOf(request,cutoff).find(s=>s.a<=time && time<s.b);
  if (stage.kind==="network") {
    return {...stage,label:time<(request.wireEnd??cutoff) ? (request.path?.length?"KV 传输":"机内交接"):"传播与交接"};
  }
  if (stage.kind==="compute") {
    return {...stage,origin:request.start,interval:request.ready-request.start,
      members:timeline.prefillBatches?.[request.producer]?.[request.pBatch]?.members,
      cost:request.pCost,batch:0,shape:shapes?.[0]?.[request.producer]??shape};
  }
  if (stage.kind!=="decode") return stage;
  const group=stepAt(timeline,request.consumer,time);
  if(!group?.members.includes(request.id))return {...stage,label:"Decode · 未完成步"};
  const token=group.index-request.firstStep+1;
  return {...stage,label:"Decode · 第 "+token+" 个 token"+(group.unfinished?"（未完成）":""),
    origin:group.start,interval:group.interval,cost:group.cost,token,
    batch:group.members.length,members:group.members,shape:shapes?.[1]?.[request.consumer]??shape};
}

export function peakInfo(link,rows) {
  const first=link.series.indexOf(link.peak);
  if(!link.peak || first<0) return null;
  const begin=i=>i===0?0:rows[i-1].t;
  let count=0, duration=0;
  for(let i=0;i<rows.length;i++) if(link.series[i]===link.peak) {
    count++;
    duration+=rows[i].t-begin(i);
  }
  return {first,start:begin(first),end:rows[first].t,count,duration};
}

export function nodeActivity(timeline,time) {
  const active=new Map();
  if (!timeline) return active;
  for(const q of timeline.requests) {
    if(time<q.arrival || time>=endOf(q,timeline.cutoff)) continue;
    const role=time<(q.ready??Infinity)?0:1;
    if(role && time<(q.received??Infinity)) continue;
    const instance=role?q.consumer:q.producer;
    const hosts=timeline.placements?.[role]?.[instance]?.hosts??[role?q.dst:q.src];
    const kind=time<((role?q.decodeStart:q.start)??Infinity)?"queue":role?"decode":"prefill";
    for(const host of hosts) {
      if(!active.has(host)) active.set(host,{queue:[],prefill:[],decode:[]});
      active.get(host)[kind].push(q.id);
    }
  }
  return active;
}
