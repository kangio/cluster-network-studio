import { instancePlacements } from "./topology-model.js";

export const PIPELINE_FIELDS = [
  ["kvKiB", "每输入 token 的 KV", "KiB/token", 0.1, 100000, 0.1],
  ["transferMs", "交接固定开销", "ms", 0, 10000, 0.1],
  ["decodeSlots", "每实例最大活跃请求数", "个", 1, 128],
  ["decodeFullMs", "满并发生成间隔", "ms/token", 0.1, 1000, 0.1],
  ["kvMemoryGB", "每实例可用 KV 显存", "GB", 0.1, 10000, 0.1],
];

function place(graph, id) {
  const deployment = graph.deployments?.find((item) => item.id === id);
  if (!deployment) throw Error("请选择有效的计算资源池实例配置");
  const endpoints = instancePlacements(graph, deployment).map(({ id }) => id);
  return {
    endpoints,
    name: graph.groupNames[deployment.group],
    instances: deployment.current,
    cards: deployment.current * deployment.cardsPerInstance,
  };
}

export function preparePipeline(profile, graph, seconds, index) {
  const { pipeline } = profile;
  if (!pipeline.prefill || pipeline.prefill === pipeline.decode)
    throw Error("Prefill 和 Decode 须绑定两个不同的实例配置");
  const prefill = place(graph, pipeline.prefill);
  const decode = place(graph, pipeline.decode);
  const queues = prefill.endpoints.map(() => Array(profile.slots).fill(0));
  const requests = [];
  const flows = [];
  const duration = seconds * 1000;
  let busy = 0;
  const compute = (profile.input * 1000) / profile.prefillRate;
  const mbPerToken = (profile.kvKiB * 1024) / 1e6;
  const mb = profile.input * mbPerToken;
  const reservedMB = (profile.input + profile.output) * mbPerToken;
  if (reservedMB > profile.kvMemoryGB * 1000)
    throw Error(profile.model + " · 单请求 KV 超过 Decode 实例显存预算");
  for (let i = 0; i < profile.rate * seconds; i++) {
    const arrival = ((i + 0.5) * 1000) / profile.rate;
    const producer = i % queues.length;
    const consumer = i % decode.instances;
    const slots = queues[producer];
    const slot = slots.indexOf(Math.min(...slots));
    const start = Math.max(arrival, slots[slot]);
    const ready = start + compute;
    slots[slot] = ready;
    busy += Math.max(0, Math.min(ready, duration) - start);
    const id = index + ":" + i;
    const src = prefill.endpoints[producer];
    requests.push({
      id, arrival, compute, prefillQueue: start - arrival, ready, consumer,
    });
    flows.push({
      time: ready,
      src,
      dst: decode.endpoints[consumer],
      mb,
      parallel: 1,
      plane: graph.endpoints[src].plane,
      type: "阶段间 KV 传输",
      model: profile.model,
      request: id,
      delayMs: profile.transferMs,
    });
  }
  const summary = ({ name, instances, cards }) => ({ name, instances, cards });
  return {
    profile: { ...profile, domain: graph.endpoints[prefill.endpoints[0]].plane },
    requests,
    flows,
    reservedMB,
    prefillUtil: (100 * busy) / (duration * prefill.instances * profile.slots),
    deployment: { prefill: summary(prefill), decode: summary(decode) },
  };
}

export function finishPipeline(prepared, transferEnds, duration, cutoff) {
  const { profile, requests, reservedMB, deployment } = prepared;
  const slots = Math.min(
    profile.decodeSlots,
    Math.floor((profile.kvMemoryGB * 1000) / reservedMB),
  );
  const queues = Array.from({ length: deployment.decode.instances }, () => []);
  for (const request of requests) {
    const received = transferEnds.get(request.id);
    if (received !== undefined)
      queues[request.consumer].push({ ...request, received });
  }
  const finished = [];
  let busy = 0;
  for (const waiting of queues) {
    waiting.sort((a, b) => a.received - b.received || a.arrival - b.arrival);
    const active = [];
    let cursor = 0;
    let now = 0;
    while ((active.length || cursor < waiting.length) && now < cutoff) {
      if (!active.length) now = Math.max(now, waiting[cursor].received);
      while (
        active.length < slots &&
        cursor < waiting.length &&
        waiting[cursor].received <= now
      ) {
        active.push({
          ...waiting[cursor++],
          start: now,
          remaining: profile.output,
        });
      }
      const interval =
        profile.decodeMs +
        ((profile.decodeFullMs - profile.decodeMs) * (active.length - 1)) /
          Math.max(1, profile.decodeSlots - 1);
      const nextArrival = active.length < slots ? waiting[cursor]?.received : undefined;
      const steps = Math.min(
        ...active.map(({ remaining }) => remaining),
        nextArrival === undefined ? Infinity : Math.max(1, Math.ceil((nextArrival - now) / interval)),
      );
      const next = now + interval * steps;
      busy += active.length * Math.max(0, Math.min(next, duration) - now);
      for (const request of active) {
        request.first ??= now + interval;
        request.remaining -= steps;
      }
      now = next;
      for (let i = active.length - 1; i >= 0; i--) {
        if (active[i].remaining) continue;
        const request = active.splice(i, 1)[0];
        if (now > cutoff) continue;
        finished.push({
          end: now,
          ttft: request.first - request.arrival,
          io: request.received - request.ready,
          queue: request.prefillQueue + request.start - request.received,
          prefillQueue: request.prefillQueue,
          decodeQueue: request.start - request.received,
          decodeFirst: request.first - request.start,
          compute: request.compute,
          tpot: (now - request.first) / (profile.output - 1),
        });
      }
    }
  }
  return {
    finished,
    decodeUtil: (100 * busy) / (duration * deployment.decode.instances * slots),
  };
}
