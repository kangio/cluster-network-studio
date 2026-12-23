import {endOf} from "./request-window.js";
import {stepAt,taskAt} from "./replay-events.js";

// One lane per physical replica. Adjacent Decode steps with the same members
// share a bar, even if contention made their individual durations different.
export function batchLanes(timeline) {
  const {prefillBatches,steps,openSteps,cutoff}=timeline;
  const lanes=prefillBatches.map((batches,i)=>({
    id:"P"+(i+1),i,prompt:true,
    bars:batches.map((b,index)=>({...b,index,end:b.end??cutoff,unfinished:b.end==null})),
  }));
  steps.forEach((runs,i)=>{
    const bars=[];
    for(const run of runs){
      const end=run.end??run.start+run.interval*run.count;
      const prev=bars.at(-1);
      if(prev && !run.failed && Math.abs(prev.end-run.start)<1e-7 &&
        prev.members.length===run.members.length && prev.members.every((id,k)=>id===run.members[k])){
        prev.count+=run.count;
        prev.end=end;
      }else bars.push({...run,end});
    }
    const open=openSteps?.[i];
    if(open)bars.push({...open,end:cutoff,unfinished:true});
    lanes.push({id:"D"+(i+1),i,prompt:false,bars});
  });
  return lanes;
}

export function snapshotAt(timeline,lanes,time) {
  const instances=new Map();
  for(const lane of lanes){
    const {bars,i,prompt}=lane;
    let lo=0,hi=bars.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(bars[mid].start<=time)lo=mid+1;
      else hi=mid;
    }
    const bar=bars[lo-1];
    const batch=prompt?(bar && time<bar.end?bar:null):stepAt(timeline,i,time);
    const last=bars[lo-2];
    const changed=batch && !prompt && last && Math.abs(last.end-bar.start)<1e-7;
    instances.set(lane.id,{...lane,batch,waiting:[],prev:bars[batch?lo-2:lo-1],next:bars[lo],
      added:changed?bar.members.filter(id=>!last.members.includes(id)):[],
      removed:changed?last.members.filter(id=>!bar.members.includes(id)):[]});
  }
  const rows=[];
  const totals={active:0,done:0,future:0,stopped:0};
  for(const q of timeline.requests){
    const state=time<q.arrival?"future":time<endOf(q,timeline.cutoff)?"active":
      q.status==="completed"?"done":"stopped";
    totals[state]++;
    const task=taskAt(timeline,q,time);
    const instance=state==="active" && task.kind!=="network"?
      instances.get(time<(q.ready??Infinity)?"P"+(1+q.producer):"D"+(1+q.consumer)):null;
    if(task.kind==="queue")instance?.waiting.push(q);
    rows.push({q,state,task,instance});
  }
  for(const lane of instances.values())
    if(!lane.prompt)lane.waiting.sort((a,b)=>a.received-b.received);
  return {instances:[...instances.values()],rows,totals};
}
