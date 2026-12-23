// All intervals are half-open, in the backend clock's milliseconds.
export const endOf = (r, cutoff) => r.end ?? r.failedAt ?? (r.status==="unreachable" ? r.ready : cutoff);
export function stagesOf(r, cutoff) {
  const end=endOf(r,cutoff);
  return [
    ["Prefill 排队",r.arrival,r.start,"queue"],
    ["Prefill",r.start,r.ready,"compute"],
    ["KV 交接",r.ready,r.received,"network"],
    ["Decode 排队",r.received,r.decodeStart,"queue"],
    ["Decode",r.decodeStart,end,"decode"],
  ].flatMap(([label,a,b,kind])=>a!=null && a<(b??end)?[{label,a,b:b??end,kind}]:[]);
}
export function concurrency(requests,cutoff,span) {
  const times=new Map();
  for (const r of requests) {
    const end=endOf(r,cutoff);
    times.set(r.arrival,(times.get(r.arrival)??0)+1);
    times.set(end,(times.get(end)??0)-1);
  }
  let peak=0,n=0,path="M0 0";
  for(const [t,delta] of [...times].sort(([a],[b])=>a-b)){
    n+=delta;
    peak=Math.max(peak,n);
    path+="H"+t+"V"+(-n);
  }
  return {peak,path:path+"H"+span+"Z"};
}
export function activityAt(requests,cutoff,t) {
  const counts={queue:0,compute:0,network:0,decode:0};
  for(const r of requests){
    if(t<r.arrival || t>=endOf(r,cutoff))continue;
    const stage=stagesOf(r,cutoff).find(s=>s.a<=t && s.b>t);
    if(stage)counts[stage.kind]++;
  }
  return counts;
}
function overlap(a,b,c,d){ return a!=null && c!=null && a<b && c<d && a<d && c<b; }
export function relatedRequests({requests,steps,routes,cutoff,prefillBatches,openSteps},r) {
  const prompt=new Set(prefillBatches?.[r.producer]?.[r.pBatch]?.members);
  const batch=new Set();
  for(const step of [...steps[r.consumer],openSteps?.[r.consumer]]){
    if(!step)continue;
    if(step.members.includes(r.id)) for(const id of step.members)batch.add(id);
  }
  const waiting=new Set(r.waitingOn);
  const peers=new Map();
  for(const q of requests){
    if(r===q)continue;
    const tags=[];
    if(q.producer===r.producer && overlap(r.arrival,r.start??endOf(r,cutoff),q.start,q.ready??endOf(q,cutoff)))
      tags.push("同一 Prefill 实例在执行");
    if(prompt.has(q.id))tags.push("Prefill 同批");
    if(batch.has(q.id))tags.push("Decode 同批");
    if(q.consumer===r.consumer && overlap(r.received,r.decodeStart??endOf(r,cutoff),q.decodeStart,endOf(q,cutoff)))
      tags.push("等待 Decode 时在执行");
    if(waiting.size && q.route!=null && (routes?.[q.route]??[]).some(k=>waiting.has(k)) &&
      overlap(r.ready,r.wireEnd??cutoff,q.ready,q.wireEnd??cutoff))
      tags.push("KV 传输重叠且经过争用资源");
    if(tags.length)peers.set(q.id,tags);
  }
  return peers;
}
