// Integration checks against the real local operator service. No customer data.
import assert from "node:assert/strict";
import { test } from "node:test";
import example from "../src/dual-pool.json" with { type: "json" };
import { activityAt, concurrency, stagesOf, relatedRequests } from "../src/request-window.js";
import { serviceProfile } from "../src/service.js";
import { normalizeBundle } from "../src/roofline.js";
import { evaluationMode, evaluationResult, planningApi } from "../src/planning.js";
import { flowWindows, directions, peakInfo, taskAt, nodeActivity } from "../src/replay-events.js";
import { batchLanes, snapshotAt } from "../src/batch-snapshot.js";
import { frameAt, replayData } from "../src/replay.js";
import single from "./single-cluster.json" with {type:"json"};
import { crossClusterProject } from "../src/project-presets.js";

const fetchReal = globalThis.fetch;
globalThis.fetch = (url, options) => fetchReal(new URL(url, process.env.ROOFLINE_URL || "http://127.0.0.1:8008"), options);
const config = {model:example.model};
const simulate = async (config,workload,limits,fault=null) =>
  (await planningApi("simulate",{config,workload,limits,fault})).result;
const optimize = (config,workload,limits,search,options={}) =>
  planningApi("optimize",{config,workload,limits,search,...options});
const evaluateFaults = async (config,workload,limits,faults) =>
  (await planningApi("simulate",{config,workload,limits,faults})).faultResults;
const validate = (config,workload) => planningApi("validate",{config,workload});
const run = w => simulate(config,w,example.limits);
for (const model of ["DeepSeek-V4-Pro","GLM-5.3"]) {
  test(model+" · independent snapshots and candidate replay", async () => {
    const input = structuredClone(example.workload);
    const item = input.services[0];
    item.model = model;
    await validate(config,input);
    const first = input;
    const result = await run(first);
    const base = result.service.profiles[0];
    assert.equal(result.engine,"event-pd-v1");
    for(const r of result.timeline.requests){
      assert.equal(r.path.length,6);
      assert.equal(r.tokens,item.output);
      assert.ok(Math.abs(r.ttft-(r.first-r.arrival))<1e-8);
      assert.ok(Math.abs(r.wireEnd-r.ready-r.soloMs-r.waitMs)<1e-8);
      assert.ok(r.received<=r.decodeStart && r.ready>r.start);
      const steps=result.timeline.steps[r.consumer].filter(s=>s.members.includes(r.id));
      assert.equal(steps.reduce((n,s)=>n+s.count,0),item.output);
      assert.ok(Math.abs(steps.at(-1).start+steps.at(-1).interval*steps.at(-1).count-r.end)<1e-8);
    }
    for(const batch of [0,1,4]){
      const res=await fetch("/api/roofline/operators?batch="+batch,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(result.timeline.shape)});
      const ops=await res.json();
      assert.ok(ops.length>100);
      assert.equal(ops.at(-1)[3],batch?base.roofline.decodeMs[batch-1]:base.roofline.prefillMs);
      assert.ok(ops.every((op,i)=>!i || ops[i-1][3]===op[2]));
    }
    assert.equal(base.completed,60);
    assert.equal(base.roofline.kvBytes,model==="GLM-5.3"?184025088:28164096);
    const changed=structuredClone(config);
    changed.model.models.find(d=>d.id==="D-node").cardModel="950 PR";
    const second=(await simulate(changed,input,example.limits)).service.profiles[0];
    assert.notEqual(base.tpot,second.tpot);
    assert.equal(base.roofline.prefillMs,second.roofline.prefillMs);
    assert.equal(base.roofline.kvBytes,second.roofline.kvBytes);
    assert.equal(input.services[0].profile,undefined);
    const search = {objective:"resources",object:{
      "batchRules/P-count/current":{enabled:true,values:"2,3"},
      "batchRules/D-count/current":{enabled:true,values:"3,4"},
      "links/P-core-1/gbps":{enabled:true,values:"200,400"},
    }};
    const results = await optimize(config,first,example.limits,search);
    assert.equal(results.total,8);
    assert.equal(results.filtered,0);
    assert.ok(results.rows.every(r=>r.result.service.profiles[0].roofline.kvBytes===base.roofline.kvBytes));
    assert.ok(results.recommended);
    console.log(model, results.feasible,"feasible of 8", [base,second].map(x=>[x.ttft,x.tpot,x.goodput]));
  });
}
test("unrecognized model and insufficient memory fail instead of using manual timings",async()=>{
  const w=structuredClone(example.workload);
  const small=structuredClone(config);
  small.model.batchRules[0].cardsPerInstance=4;
  await assert.rejects(validate(small,w),/显存不足/);
  w.services[0].model="unregistered";
  await assert.rejects(validate(config,w),/未注册/);
});
test("route selection honors a specified physical network without fallback",async()=>{
  const {model,workload}=structuredClone(example);
  model.networks.push({id:"other",name:"独立网络"});
  workload.services[0].pipeline.networkId="other";
  const r=await simulate({model},workload,example.limits);
  assert.equal(r.dropped,60);
  assert.ok(r.timeline.requests.every(x=>x.status==="unreachable"));
});
test("PD presets and fixed placement use the card catalog, ignoring manual overrides",async()=>{
  const p=crossClusterProject();
  const pd=await simulate(p.config,p.workload,p.limits);
  assert.equal(pd.service.profiles[0].completed,100);
  assert.equal(pd.timeline.shape.decode.cardModel,"950 DT");
  const fixed={mode:"service",seconds:2,services:[{...serviceProfile("prefill"),instances:2,rate:1,output:4,decodeMs:999}]};
  const a=await simulate(p.config,fixed,p.limits);
  assert.ok(a.service.profiles[0].tpot<999);
  p.config.model.models[1].cardModel="950 DT";
  const b=await simulate(p.config,fixed,p.limits);
  assert.notEqual(a.service.profiles[0].tpot,b.service.profiles[0].tpot);
  assert.equal(b.service.profiles[0].checks.length,2);
});

test("old service thresholds and performance fields are removed on import, even for inactive layouts",async()=>{
  const {model,workload:w}=structuredClone(example);
  const old={prefillRate:100,goodputLimit:999,completionLimit:100,decodeMs:2};
  Object.assign(w.services[0],old,{theory:false});
  w.fixedServices=[{...old}];
  w.pipelineService=structuredClone(w.services[0]);
  normalizeBundle(model,w);
  for(const item of [w.services[0],w.fixedServices[0],w.pipelineService]){
    assert.ok(Object.keys(old).every(k=>!(k in item)));
  }
  const result=await run(w);
  assert.equal(result.pass,true);
  assert.deepEqual(result.checks.map(c=>c.key),["service-0-ttft","service-0-tpot","util"]);
  assert.ok(result.service.profiles[0].goodput>0);
  assert.equal(result.service.profiles[0].completion,100);
  assert.equal(concurrency(result.timeline.requests,result.timeline.cutoff,result.span).peak,20);
  const r=result.timeline.requests[36];
  const peers=relatedRequests(result.timeline,r);
  assert.ok(peers.get("0:32").includes("Decode 同批"));
  assert.ok(!peers.has("0:37"));
  w.services[0].transferMs=3;
  const delayed=await run(w);
  assert.ok(Math.abs(delayed.timeline.requests[0].received-result.timeline.requests[0].received-3)<1e-7);
});

test("timeline clips failed and queued requests, and groups only overlapping shared resources",()=>{
  const a={id:"a",arrival:0,start:2,ready:4,route:0,waitingOn:["sw/core"],wireEnd:8,received:9};
  const b={id:"b",arrival:1,start:1,ready:5,route:1,wireEnd:7};
  const c={...b,id:"c",route:2};
  const d={...b,id:"d",ready:8,wireEnd:10};
  const timeline={requests:[a,b,c,d],steps:[[]],routes:[["sw/core"],["sw/core"],["sw/other"]],cutoff:10};
  for(const [i,r] of timeline.requests.entries())Object.assign(r,{consumer:0,producer:i});
  assert.deepEqual([...relatedRequests(timeline,a).keys()],["b"]);
  assert.deepEqual(stagesOf(a,10).map(s=>[s.a,s.b]),[[0,2],[2,4],[4,9],[9,10]]);
  assert.equal(stagesOf({...b,status:"unreachable"},10).at(-1).b,5);
  assert.equal(stagesOf({...a,ready:undefined,failedAt:3,received:undefined},10).at(-1).b,3);
  assert.deepEqual(activityAt([a,b],10,5),{queue:0,compute:0,network:2,decode:0});
  assert.equal(concurrency([{arrival:0,end:2},{arrival:2,end:3}],4,3).peak,1);
});

test("shared Core causes measurable waiting and drain cutoff, recovery preserves Prefill",async()=>{
  const c=structuredClone(config), w=structuredClone(example.workload);
  w.services[0].model="GLM-5.3";
  const baseline=await run(w);
  const core=c.model.models.find(m=>m.id==="core");
  core.switchGbps=15;
  const slow=await simulate(c,w,example.limits);
  assert.equal(slow.switchPeaks["core-1"],100);
  assert.ok(slow.networkPressure>0);
  assert.ok(slow.timeline.requests.some(r=>[...relatedRequests(slow.timeline,r).values()]
    .flat().some(t=>t.includes("经过争用资源"))));
  assert.ok(slow.timeline.requests.some(r=>r.waitingOn?.includes("sw/core-1") && r.waitMs>1));
  for(const [i,r] of slow.timeline.requests.entries()){
    assert.equal(r.ready,baseline.timeline.requests[i].ready);
    if(r.received)assert.ok(Math.abs(r.received-r.ready-r.delayMs-r.soloMs-r.waitMs)<1e-7);
  }
  core.switchGbps=1;
  const cutoff=await simulate(c,w,example.limits);
  assert.ok(cutoff.unfinished>0 && !cutoff.pass);
  assert.equal(cutoff.span,10000);
  console.log("Core 15 Gbps",slow.service.p99,slow.networkPressure,slow.service.profiles[0].completed);
});
test("Core outage and recovery apply to all requests, unavailable route cannot start Decode",async()=>{
  const target={type:"device",id:"core-1"};
  const failed=await simulate(config,example.workload,example.limits,target);
  assert.equal(failed.dropped,60);
  assert.equal(failed.service.p99,null);
  assert.ok(failed.timeline.requests.every(r=>r.status==="unreachable" && r.first===undefined));
  const cases=await evaluateFaults(config,example.workload,example.limits,[target,{type:"link",id:"P-core-1"}]);
  assert.equal(cases[0].status,"failed");
  assert.equal(cases[1].status,"passed");
  assert.ok(cases.every(x=>!x.summary.timeline));
});
test("card type is taken from the topology, never from arbitrary workload overrides", async()=>{
  const c=structuredClone(config), w=structuredClone(example.workload);
  w.services[0].theory={prefill:{memoryGiB:1}};
  const before=await run(w);
  assert.equal(before.service.profiles[0].roofline.cards.prefill,"950 PR");
  delete c.model.models[2].cardModel;
  await assert.rejects(simulate(c,w,example.limits),/卡型/);
  c.model.models[2].cardModel="unregistered";
  await assert.rejects(simulate(c,w,example.limits),/未注册的卡型/);
});
test("Core target applies to real ports on both sides; lengths are one-way on the chosen path",async()=>{
  const search={objective:"resources",object:{"core/fabric/ratio":{enabled:true,values:"1:1,2:1,3:1,6:1,4:1"}}};
  const res=await optimize(config,example.workload,example.limits,search);
  assert.equal(res.feasible,4);
  assert.match(res.rows[4].issues.join(""),/无法/);
  for(const [i,n] of [1,2,3,6].entries()){
    assert.ok(res.rows[i].result.coreRatios.every(x=>x.ratio===n && x.up===2400/n));
    assert.equal(res.rows[i].resources.uplinks,12+12/n);
  }
  assert.equal(res.recommended,"P004");
  const base=await run(example.workload);
  const c=structuredClone(config);
  for(const l of c.model.links)if(l.lengthKm)l.lengthKm=4;
  const far=await simulate(c,example.workload,example.limits);
  const a=base.timeline.requests[0], b=far.timeline.requests[0];
  assert.equal(a.lengthKm,4);
  assert.equal(a.propagationMs,.02);
  assert.equal(b.propagationMs,.04);
  assert.ok(Math.abs(b.ttft-a.ttft-.02)<1e-8);
  assert.equal(a.soloMs,b.soloMs);
  assert.equal(a.pCost.width,1);
  assert.deepEqual(base.dag.trafficBytes,{});
  assert.equal(base.coreRatios[0].ratio,3);
  const fault=await simulate(config,example.workload,example.limits,{type:"link",id:"P-core-2"});
  assert.deepEqual(fault.coreRatios.map(r=>r.ratio),[6,3]);
  console.log("Core sweep",res.rows.map(r=>[r.result?.coreRatios[0].ratio,r.result?.service.throughput,r.result?.util]));
});
test("rank DAG maps TP and EP onto physical routes, actual collective time reconciles with P99",async()=>{
  const c=structuredClone(config),w=structuredClone(example.workload);
  w.seconds=2;
  Object.assign(w.services[0],{rate:1,output:2});
  for(const rule of c.model.batchRules) Object.assign(rule,{current:1,hostsPerInstance:2});
  const result=await simulate(c,w,example.limits);
  assert.equal(result.service.profiles[0].completed,2);
  assert.ok(result.dag.trafficBytes.tp_reduce_scatter>0 && result.dag.trafficBytes.ep_dispatch>0);
  const trace=result.timeline.flows;
  const bytes={};
  for(const [a,b,rate,route,group] of trace.segments) {
    const kind=trace.routes[route][2];
    if(kind==="KV") continue;
    assert.ok(trace.batches[group].length>0);
    bytes[kind]=(bytes[kind]??0)+(b-a)*rate*1e6;
  }
  for(const [kind,total] of Object.entries(result.dag.trafficBytes))
    assert.ok(Math.abs(bytes[kind]-total)<total*1e-6);
  assert.ok(result.dag.routes.every(r=>r.path.length===2 && r.path.every(k=>k.includes("access"))));
  assert.ok(result.links.some(l=>l.types.tp_all_gather>0 && l.types.KV>0));
  for(const metric of ["ttft","tpot","e2e"]){
    const point=result.attribution[metric];
    assert.ok(Math.abs(point.total-Object.values(point.parts).reduce((s,v)=>s+v,0))<1e-6);
  }
  assert.equal(result.attribution.ttft.largest,"prefillRemote");
  const r=result.timeline.requests[0];
  const response=await fetch("/api/roofline/operators?batch=0&width=2",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(result.timeline.shape)});
  const ops=await response.json(),durations=result.timeline.templates[r.pCost.template];
  let idx=0;
  const elapsed=ops.reduce((t,[,,a,b,kind])=>t+(kind==="network"?durations[idx++]:b-a),0);
  assert.equal(durations.length,idx);
  assert.ok(Math.abs(elapsed-(r.ready-r.start))<1e-6);
  const out=await simulate(c,w,example.limits,{type:"link",id:"P-node-2-access"});
  assert.equal(out.collectiveFailures,2);
  assert.equal(out.service.profiles[0].completed,0);
  assert.equal(out.pass,false);
  assert.ok(out.timeline.requests.every(q=>!q.ready));
  console.log("Two hosts",result.service.p99,result.service.profiles[0].tpot,result.dag.transfers);
});

test("per-Spine targets, conflicting dimensions and cable validation", async()=>{
  const left="core/fabric/P-spine/ratio", right="core/fabric/D-spine/ratio";
  const setting=values=>({enabled:true,values});
  const search={objective:"resources",object:{[left]:setting("2"),[right]:setting("6")}};
  const run=await optimize(config,example.workload,example.limits,search);
  assert.deepEqual(run.rows[0].result.coreRatios.map(x=>x.ratio),[2,6]);
  search.object["core/fabric/ratio"]=setting("3");
  await assert.rejects(optimize(config,example.workload,example.limits,search),/统一收敛比/);
  const bad=structuredClone(config);
  bad.model.links[0].lengthKm=-2;
  await assert.rejects(simulate(bad,example.workload,example.limits),/线缆长度/);
});
test("two independent single-uplink failures change smallest feasible build for both models",async()=>{
  for(const model of ["DeepSeek-V4-Pro","GLM-5.3"]){
    const w=structuredClone(example.workload);
    w.services[0].model=model;
    const faults=["P-core-1","D-core-1"].map(id=>({id,type:"link"}));
    const search={objective:"resources",object:{"core/fabric/ratio":{enabled:true,values:"1,2,3,6"}}};
    const r=await optimize(config,w,example.limits,search,{faults});
    assert.equal(r.recommended,"P003");
    assert.equal(r.feasible,3);
    assert.equal(r.rows[3].pass,false);
    assert.deepEqual(r.rows[2].faultResults.map(x=>x.summary.coreRatios.map(s=>s.ratio)),[[6,3],[3,6]]);
    assert.ok(r.rows[3].faultResults.every(x=>x.summary.dropped===60));
  }
});

test("two models share the same Core, keep distinct queues, IDs, paths and SLOs",async()=>{
  const {workload:w,model}=structuredClone(example);
  model.models.find(m=>m.id==="core").switchGbps=5;
  w.seconds=2;
  const first=w.services[0];
  Object.assign(first,{model:"GLM-5.3",rate:3,output:4,ttftLimit:5000});
  w.services.push({...first,model:"DeepSeek-V4-Pro",rate:2,ttftLimit:1});
  const result=await simulate({model},w,example.limits);
  const {timeline:t,service:{profiles}}=result;
  assert.deepEqual(profiles.map(p=>[p.deployment.prefill.instances,p.deployment.decode.instances]),[[2,2],[1,2]]);
  assert.equal(t.requests.length,10);
  assert.equal(new Set(t.requests.map(q=>q.id)).size,10);
  assert.equal(new Set(t.placements.flat().map(m=>m.pool+"/"+m.slot)).size,7);
  assert.equal(profiles[0].checks[0].pass,true);
  assert.equal(profiles[1].checks[0].pass,false);
  assert.equal(result.pass,false);
  assert.equal(t.serviceAttribution[1].ttft.request.split(":")[0],"1");
  const firstRequest=t.requests[0];
  assert.ok(firstRequest.waitMs>1);
  assert.ok(relatedRequests(t,firstRequest).has("1:0"));
  for(const r of t.requests){
    assert.equal(r.src,t.placements[0][r.producer].hosts[0]);
    assert.equal(r.dst,t.placements[1][r.consumer].hosts[0]);
    assert.equal(r.kvBytes,profiles[r.service].roofline.kvBytes);
    assert.ok(t.routes[r.route].includes("sw/core-1"));
    assert.ok(t.steps[r.consumer].some(batch=>batch.members.includes(r.id)));
    assert.equal(t.shapes[0][r.producer].model,profiles[r.service].model);
  }
  w.services.pop();
  const solo=await simulate({model},w,example.limits);
  assert.equal(solo.timeline.requests[0].waitMs,0);
});

test("a single service spans dissimilar pools with disjoint slots and dynamic routes",async()=>{
  const w=structuredClone(example.workload);
  w.seconds=2;
  Object.assign(w.services[0],{rate:20,output:8,dispatch:"leastBusy",pipeline:{
    prefill:[{pool:"D-count",count:1},{pool:"P-count",count:1}],
    decode:[{pool:"D-count",count:1}]
  }});
  const {timeline:t}=await run(w);
  assert.deepEqual(t.shapes[0].map(x=>x.prefill.cardModel),["950 DT","950 PR"]);
  assert.ok(t.requests.some((r,i)=>r.producer!==i%2));
  assert.ok(t.requests.some(q=>q.path.length===2));
  assert.ok(t.requests.some(q=>q.path.length===6));
  for(const q of t.requests){
    assert.equal(q.dst,"D-node-2");
    assert.ok(q.path[0].startsWith(q.src));
    const shape=t.shapes[0][q.producer];
    assert.equal(shape.prefill.cardModel,q.src.startsWith("P")?"950 PR":"950 DT");
  }
  w.services[0].pipeline.prefill[0].count=4;
  await assert.rejects(run(w),/至少需要 5/);
});

test("precision, memory cap and model context are checked by the operator service",async()=>{
  const w=structuredClone(example.workload),s=w.services[0];
  s.precision="BF16";
  await assert.rejects(run(w),/DeepSeek-V4-Pro.*BF16.*显存不足/);
  s.precision="W8A8";s.memoryPercent=50;
  await assert.rejects(run(w),/可用 64.00 GiB/);
  Object.assign(s,{memoryPercent:100,model:"GLM-5.3",rate:1,output:4});
  const values=[];
  for(const precision of ["W8A8","BF16","FP16"]){
    s.precision=precision;
    const r=await run(w);
    const f=r.service.profiles[0].roofline;
    assert.equal(f.precision,precision);
    assert.equal(r.timeline.shapes[1][0].precision,precision);
    values.push(f);
  }
  assert.ok(values[1].weightGiB[0]>values[0].weightGiB[0]);
  assert.equal(values[2].kvBytes,values[0].kvBytes);
  assert.equal(values[1].decodeMs[0],values[2].decodeMs[0]);
  s.precision="W4A4";
  await assert.rejects(run(w),/precision/);
});

test("static batches, idle wait, full batch early release and active request limit",async()=>{
  const w=structuredClone(example.workload),s=w.services[0];
  w.seconds=2;
  Object.assign(s,{model:"GLM-5.3",rate:9,output:18,decodeSlots:3,
    pipeline:{prefill:"P-count",decode:[{pool:"D-count",count:1}]}});
  const continuous=await run(w);
  s.batching="static";
  const fixed=await run(w);
  assert.ok(continuous.timeline.steps[0].some(q=>q.members.includes("0:0")&&q.members.includes("0:1")));
  assert.ok(fixed.timeline.steps[0].every(q=>q.members.length<=3 && q.count===18));
  assert.ok(fixed.service.p99>continuous.service.p99);
  s.batchWaitMs=350;
  const waited=await run(w);
  const first=waited.timeline.requests[0];
  assert.ok(first.decodeStart-first.received<350);
  assert.equal(waited.timeline.steps[0][0].members.length,3);
  s.batchWaitMs=5;
  const delayed=(await run(w)).timeline.requests[0];
  assert.ok(Math.abs(delayed.decodeStart-delayed.received-5)<1e-7);
});

test("undersized multi-model candidates fail independently and combined load is bounded",async()=>{
  const w=structuredClone(example.workload);
  w.seconds=2;
  Object.assign(w.services[0],{output:3,rate:1});
  w.services.push({...w.services[0],model:"GLM-5.3"});
  const r=await optimize(config,w,example.limits,{objective:"resources",object:{
    "batchRules/P-count/current":{enabled:true,values:"1,2,3"}
  }});
  assert.match(r.rows[0].issues.join(""),/至少需要/);
  assert.ok(r.rows[1].pass && r.rows[2].pass);
  for(const row of r.rows.slice(1))assert.equal(row.result.service.profiles.length,2);
  w.seconds=30;
  w.services.forEach(s=>s.rate=100);
  await assert.rejects(run(w),/5,000/);
});

test("fixed instances, matrix and profile preserve pre-migration results over HTTP",async()=>{
  for(const [mode,expected] of Object.entries({
    service:[7387.21,100,3430.653,6832.529,3.12,180],
    matrix:[205.21,100,205.209,null,3.12,5],
    profile:[180.21,100,141.209,null,2.84,54],
  })){
    const workload={...single.workload,mode};
    const checked=await planningApi("validate",{...single,workload});
    assert.ok(checked.valid);
    const r=await simulate({model:single.model},workload,single.limits);
    assert.deepEqual([r.span,r.util,r.p99,r.service?.profiles[0].ttft??null,r.throughput,r.flowCount],expected);
    verifyReplay(r);
  }
});

test("streamed search provides a replayable recommendation and server ordering",async()=>{
  const progress=[];
  const search={objective:"resources",object:{"core/fabric/ratio":{enabled:true,values:"1,2,3,6"}}};
  const result=await planningApi("optimize",{...example,search},{onProgress:p=>progress.push(p)});
  assert.deepEqual(progress.at(-1),{done:4,total:4,feasible:4});
  assert.equal(result.order[0],"P004");
  assert.equal(result.recommended,result.order[0]);
  const row=result.rows.find(r=>r.id===result.recommended);
  const scene=await planningApi("topology",{config,changes:row.changes,workload:example.workload});
  assert.deepEqual(scene.resources,row.resources);
  assert.deepEqual(scene.graph.coreRatios.map(x=>x.ratio),[6,6]);
  assert.equal(scene.allocations[0].decode.length,4);
  const replay=await simulate(scene.config,example.workload,example.limits);
  assert.deepEqual(replay.service,row.result.service);
  await assert.rejects(planningApi("optimize",example,{onProgress:()=>{}}),/寻优维度/);
});

test("project generation, workbook import and validation use the HTTP boundary",async()=>{
  const blank=await planningApi("template",{start:"blank"});
  assert.equal(blank.config.model.devices.length,0);
  const clos=await planningApi("template",{start:"clos",clusterCount:2});
  assert.equal(clos.config.model.clusters.length,2);
  const sheets=Object.fromEntries(Object.entries(example.model)
    .filter(([,v])=>Array.isArray(v))
    .map(([key,rows])=>[key[0].toUpperCase()+key.slice(1), rows.map(row=>
      Object.fromEntries(Object.entries(row).map(([k,v])=>[k,Array.isArray(v)?v.join(","):v])))]));
  const {config:parsed}=await planningApi("workbook",{sheets});
  const scene=await planningApi("topology",{config:parsed,changes:[
    {collection:"links",id:"P-core-1",field:"lengthKm",value:4},
    {collection:"batchRules",id:"P-count",field:"current",value:2},
  ],workload:example.workload});
  assert.equal(scene.graph.links.find(l=>l.id==="P-core-1").propagationUs,20);
  assert.equal(scene.allocations[0].prefill.length,2);
  await assert.rejects(planningApi("topology",{config,changes:[
    {collection:"links",id:"P-core-1",field:"a",value:"fake-port"}
  ]}),/无法修改/);
  await assert.rejects(planningApi("topology",{config,model:config.model}),/只提供一项/);
});

test("fixed inputs and selected snapshots run once, even when the project has a search", () => {
  const search = { object: { link: { enabled: false }, instances: { enabled: false } } };
  assert.equal(evaluationMode(search).searching, false);
  search.object.instances.enabled = true;
  assert.deepEqual(evaluationMode(search), { dimensionCount: 1, searching: true });
  assert.equal(evaluationMode(search, { id: "saved" }).searching, false);
  assert.equal(evaluationMode(search, { preview: true }).searching, false);
});

test("results stay with their plan and the baseline belongs to the displayed search", () => {
  const analysis = { time: 42, result: { baseline: { util: 10 }, baselineFaultResults: [] } };
  const fixed = { plan: "", result: { util: 20 } };
  const candidate = { plan: "preview", result: { util: 30 } };
  const full = { ...fixed, searchTime: 42, result: { util: 10, links: [] } };
  assert.equal(evaluationResult(fixed, "", false, analysis), fixed);
  assert.equal(evaluationResult(full, "", false, analysis), null);
  assert.equal(evaluationResult(candidate, "saved", false, analysis), null);
  assert.equal(evaluationResult(candidate, "preview", false, analysis), candidate);
  assert.equal(evaluationResult(full, "", true, analysis), full);
  assert.equal(evaluationResult(fixed, "", true, null), null);
  assert.equal(evaluationResult(full, "", true, { time: 43, result: { baseline: null } }), null);
  for (const latest of [null, fixed, candidate, { ...full, searchTime: 41 }]) {
    const restored = evaluationResult(latest, "", true, analysis);
    assert.equal(restored.result, analysis.result.baseline);
    assert.equal(restored.faultResults, analysis.result.baselineFaultResults);
    assert.equal(restored.partial, true);
  }
});

function verifyReplay(result) {
  const {links,series} = result;
  const {peak,peaks,max} = replayData(links,series);
  assert.equal(max[peak],result.util);
  for(const link of links) {
    assert.equal(link.series.length,series.length);
    if(link.down || !link.peak) continue;
    const index = peaks.get(link.id);
    assert.equal(index,link.series.indexOf(link.peak));
    const sources = link.windowSources[index];
    assert.ok(sources.length && sources.length<=3);
    assert.ok(sources.every(([label,mb],i)=>label && mb>0 && (!i || mb<=sources[i-1][1])));
  }
}

test("time strip selects half-open windows and clamps to the last sample",()=>{
  const rows = [{t:50},{t:100},{t:112}];
  assert.deepEqual([-1,0,49.9,50,100,112,150].map(t=>frameAt(rows,t)),[0,0,0,1,2,2,2]);
  const links = [{id:"a",series:[0,8,8]},{id:"b",series:[6,0,9]},{id:"off",down:true,series:[99,99,99]}];
  const data = replayData(links,rows);
  assert.equal(data.peaks.get("a"),1);
  assert.equal(data.peak,2);
  assert.deepEqual(data.max,[6,8,9]);
});

test("PD replay recovers the first peak, window source and MB transferred across windows", async()=>{
  const r=await run(example.workload);
  verifyReplay(r);
  const link=r.links.find(l=>l.id==="P-up-3");
  const i=link.series.indexOf(link.peak);
  const [name,mb]=link.windowSources[i][0];
  assert.ok(r.timeline.requests.some(q=>q.path?.includes(link.id) &&
    q.src+" → "+q.dst+" · KV"===name && q.ready<r.series[i].t && q.wireEnd>(r.series[i-1]?.t??0)));
  assert.ok(Math.abs(100*mb*8/(50*link.gbps)-link.peak)<.001);
  const c=structuredClone(config);
  c.model.models.find(m=>m.id==="core").switchGbps=2;
  const slow=await simulate(c,example.workload,example.limits);
  verifyReplay(slow);
  const access=slow.links.find(l=>l.id==="P-node-1-access");
  const remainder=Object.values(access.windowOtherMB).reduce((sum,mb)=>sum+mb,0);
  assert.ok(remainder>0);
  const totals=Object.values(access.windowSources).flat().reduce((sum,[,mb])=>sum+mb,remainder);
  assert.ok(Math.abs(totals-access.types.KV)<.001);
});

test("replay links request, DAG step and directional flow on one simulation clock",async()=>{
  const r=await run(example.workload), t=r.timeline;
  const link=r.links.find(l=>l.id==="P-up-3");
  const peak=peakInfo(link,r.series);
  const windows=flowWindows(t,r.series);
  const f=windows[peak.first].find(f=>f.path.includes(link.id));
  const q=t.requests.find(q=>q.id===f.members[0]);
  assert.equal(f.start,q.ready);
  assert.equal(f.end,q.wireEnd);
  assert.equal(taskAt(t,q,q.start).kind,"compute");
  assert.equal(taskAt(t,q,q.ready).label,"KV 传输");
  assert.equal(taskAt(t,q,q.wireEnd).label,"传播与交接");
  assert.equal(taskAt(t,q,q.decodeStart).label,"Decode · 第 1 个 token");
  assert.equal(taskAt(t,q,q.end).label,"已完成");
  assert.ok(nodeActivity(t,q.start).get(q.src).prefill.includes(q.id));
  const map=new Map(r.links.map(l=>[l.id,l]));
  const moves=directions([f],map,q.id,f.start);
  assert.equal(moves.get(q.path[0]).ab,3);
  assert.equal(moves.get(q.path.at(-1)).ba,3);
  assert.equal(directions([f],map,q.id,f.end).get(q.path[0]).ab,1);
  const shared=t.steps.flat().find(s=>s.members.length>=2 && s.count>1);
  const member=t.requests.find(r=>r.id===shared.members[1]);
  const task=taskAt(t,member,shared.start+1.5*shared.interval);
  assert.equal(task.members,shared.members);
  assert.equal(task.origin,shared.start+shared.interval);
  assert.equal(task.batch,shared.members.length);
});

test("split transfers appear in overlapping windows only",()=>{
  const flows={segments:[[15,100,4,0,0],[100,108,2,0,0]],
    routes:[["a","b","KV",["port"]]],batches:[["r1"]]};
  const rows=[{t:50},{t:100},{t:150}];
  const bins=flowWindows({flows},rows);
  assert.deepEqual(bins.map(bin=>bin.map(f=>f.rate)),[[4],[4],[2]]);
  assert.deepEqual(peakInfo({peak:95,series:[95,0,95]},rows),
    {first:0,start:0,end:50,count:2,duration:100});
});


test("runtime PD · actual Prefill members, handoff and synchronized Decode snapshots",async()=>{
  const w=structuredClone(example.workload);
  Object.assign(w.services[0],{prefillBatch:2,prefillWaitMs:300});
  const result=await run(w);
  const profile=result.service.profiles[0];
  assert.equal(profile.scheduler,"runtime.scheduler_vllm.Scheduler");
  assert.deepEqual(profile.prefillLimits,[2,2,2]);
  const t=result.timeline,lanes=batchLanes(t);
  const snapshot=time=>snapshotAt(t,lanes,time);
  const [p]=t.prefillBatches[0],a=t.requests[0],b=t.requests[3];
  assert.deepEqual(p.members,[a.id,b.id]);
  assert.equal(p.start,b.arrival);
  assert.equal(p.tokens,2*w.services[0].input);
  assert.deepEqual(snapshot(a.arrival).instances[0].waiting,[a]);
  assert.equal(snapshot(a.arrival).totals.future,59);
  const running=snapshot(p.start);
  assert.equal(running.instances[0].batch.index,0);
  assert.equal(running.instances[0].waiting.length,0);
  assert.deepEqual(running.rows[3].task.members,p.members);
  assert.ok(relatedRequests(t,a).get(b.id).includes("Prefill 同批"));
  for (const q of [a,b]){
    assert.equal(q.start,p.start);
    assert.equal(q.ready,p.end);
    assert.equal(q.pCost.prefillBatch,2);
    assert.equal(q.pCost.execution,a.pCost.execution);
    assert.ok(q.ready<q.received && q.received<=q.decodeStart);
    assert.equal(taskAt(t,q,p.end).kind,"network");
    assert.equal(taskAt(t,q,q.first).token,2);
    assert.equal(taskAt(t,q,q.end).label,"已完成");
  }
  assert.notDeepEqual(a.path,b.path);
  const resultOps=await fetch("/api/roofline/operators?batch=0&width=1&prefillBatch=2",
    {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(t.shapes[0][0])});
  const ops=await resultOps.json();
  assert.ok(Math.abs(ops.at(-1)[3]-(p.end-p.start))<1e-6);
  const d=t.steps[0].find(s=>s.members.length>1);
  const instant=snapshot(d.start);
  const lane=instant.instances.find(x=>x.id==="D1");
  assert.deepEqual(lane.batch.members,d.members);
  assert.ok(lane.added.length);
  for(const id of d.members) {
    const {task,q}=instant.rows.find(row=>row.q.id===id);
    assert.equal(task.token,d.index-q.firstStep+1);
    assert.equal(task.batch,d.members.length);
  }
  assert.equal(snapshot(result.span).totals.done,t.requests.length);
  w.services[0].prefillBatch=1;
  const one=await run(w);
  assert.ok(one.timeline.prefillBatches.flat().every(p=>p.members.length===1));
  assert.equal(one.timeline.requests[0].start,a.arrival);
  w.services[0].prefillBatch=1.5;
  await assert.rejects(validate(config,w),/Prefill/);
});

test("replay · unfinished work stays visible until cutoff without publishing a token",()=>{
  const q={id:"0:0",arrival:0,start:0,ready:1,received:2,decodeStart:2,firstStep:0,
    consumer:0,producer:0,pBatch:0,status:"decode",tokens:0};
  const t={requests:[q],steps:[[]],openSteps:[{start:2,index:0,members:[q.id]}],cutoff:5,
    prefillBatches:[[{start:0,end:1,tokens:32,members:[q.id]}]]};
  const lanes=batchLanes(t);
  assert.equal(snapshotAt(t,lanes,2).instances[1].batch.unfinished,true);
  assert.equal(taskAt(t,q,4).token,1);
  assert.equal(snapshotAt(t,lanes,5).totals.stopped,1);
  assert.equal(snapshotAt(t,lanes,5).instances[1].batch,null);
  assert.equal(q.tokens,0);
});
