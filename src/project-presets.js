import { serviceProfile } from "./service.js";

export const CROSS_CLUSTER_PRESET = "cross-cluster-inference";

export function crossClusterProject() {
  const model = {
    version: 1,
    clusters: [
      { id: "prefill", name: "昇腾 950 · Prefill 集群" },
      { id: "decode", name: "英伟达 H20 · Decode 集群" },
    ],
    networks: [{ id: "inference", name: "跨集群推理网络" }],
    models: [
      { id: "fabric-switch", name: "16 口 200G 交换机", kind: "switch", portCount: 16, maxGbps: 200, ratesGbps: [100, 200], switchGbps: 3200 },
      { id: "ascend-950", name: "昇腾 950 计算节点", kind: "compute", portCount: 2, maxGbps: 200, ratesGbps: [200], cards: 4 },
      { id: "nvidia-h20", name: "英伟达 H20 计算节点", kind: "compute", portCount: 2, maxGbps: 200, ratesGbps: [200], cards: 2 },
    ],
    groups: [],
    devices: [],
    ports: [],
    links: [],
    pools: [],
    batchRules: [],
  };
  function connect(id, from, to, gbps) {
    const a = id + "-a";
    const b = id + "-b";
    model.ports.push({ id: a, device: from }, { id: b, device: to });
    model.links.push({ id, a, b, gbps, network: "inference" });
  }
  for (const [cluster, label, spec, count, current, cardsPerInstance] of [
    ["prefill", "Prefill", "ascend-950", 4, 2, 4],
    ["decode", "Decode", "nvidia-h20", 8, 4, 2],
  ]) {
    const group = cluster + "-pool";
    const leaf = cluster + "-leaf";
    const leafGroup = cluster + "-leaves";
    const leaves = [leaf, leaf + "-2"];
    const spineGroup = cluster + "-spines";
    model.groups.push(
      { id: group, name: label + " 计算池" },
      { id: leafGroup, name: label + " Leaf" },
      { id: spineGroup, name: label + " Spine" },
    );
    for (const id of leaves)
      model.devices.push({ id, cluster, group: leafGroup, model: "fabric-switch", role: label + " Leaf" });
    for (const path of [1, 2]) {
      const spine = cluster + "-spine-" + path;
      model.devices.push({ id: spine, cluster, group: spineGroup, model: "fabric-switch", role: "Spine" });
      connect(cluster + "-uplink-" + path, leaf, spine, 200);
      connect(cluster + "-leaf-2-uplink-" + path, leaves[1], spine, 200);
    }
    const members = Array.from({ length: count }, (_, i) => cluster + "-node-" + (i + 1));
    for (const id of members) {
      model.devices.push({ id, cluster, group, model: spec, role: "compute" });
      connect(id + "-access", id, leaf, 200);
      connect(id + "-access-2", id, leaves[1], 200);
    }
    model.pools.push({ id: group, kind: "compute", members, clusters: [cluster] });
    model.batchRules.push({
      id: cluster + "-replicas",
      name: label + " 实例数",
      kind: "instance-count",
      group,
      current,
      cardsPerInstance,
    });
  }
  for (const path of [1, 2])
    connect("DCI-" + path, "prefill-spine-" + path, "decode-spine-" + path, 100);
  return {
    id: CROSS_CLUSTER_PRESET,
    name: "跨集群推理规划",
    kind: "推理网络部署",
    stage: "design",
    description: "昇腾 950 Prefill 与英伟达 H20 Decode。按单模型 SLO 比较实例规模和跨集群 KV 带宽。参数为演示值。",
    config: { model },
    workload: {
      mode: "service",
      serviceLayout: "pd",
      duration: 60,
      seconds: 5,
      profiles: [],
      matrix: "时间ms,源端点,目的端点,消息MB,并发,类型,集群\n0,prefill-node-1,decode-node-1,536.870912,1,阶段间 KV 传输,prefill",
      services: [{
        ...serviceProfile("prefill", "Qwen3-32B"),
        pipeline: { prefill: "prefill-replicas", decode: "decode-replicas" },
        rate: 20,
        input: 2048,
        output: 96,
        slots: 2,
        prefillRate: 17000,
        decodeMs: 12,
        kvKiB: 256,
        transferMs: 1,
        decodeSlots: 8,
        decodeFullMs: 36,
        kvMemoryGB: 24,
        ttftLimit: 500,
        tpotLimit: 50,
        goodputLimit: 12,
      }],
    },
    limits: { util: 100, clusters: {} },
    search: {
      objective: "resources",
      object: {
        "batchRules/prefill-replicas/current": { enabled: true, values: "1,2,4" },
        "batchRules/decode-replicas/current": { enabled: true, values: "2,4,6,8" },
        "links/DCI-1/gbps": { enabled: true, values: "100,200" },
      },
    },
    history: [],
    plans: [],
  };
}

export function restoreCrossClusterWorkload(project, workload) {
  const rules = project.config.model?.batchRules ?? [];
  const presetTopology = ["prefill-replicas", "decode-replicas"].every((id) =>
    rules.some((rule) => rule.id === id && rule.kind === "instance-count"),
  );
  if (workload.serviceLayout !== "pd" && !presetTopology) return workload;
  const services = workload.services ?? [];
  const staged = services.find(({ pipeline }) => pipeline);
  const service = staged ?? {
    ...crossClusterProject().workload.services[0],
    ...services[0],
    pipeline: { prefill: "prefill-replicas", decode: "decode-replicas" },
  };
  if (workload.serviceLayout === "pd" && services.length === 1 && staged)
    return workload;
  return { ...workload, serviceLayout: "pd", services: [service] };
}

export function restoreCrossClusterResources(project) {
  const model = project.config.model;
  if (
    project.workload.serviceLayout !== "pd" ||
    !model?.devices.some(({ id }) => id === "prefill-leaf") ||
    !model.devices.some(({ id }) => id === "decode-leaf")
  ) return project;
  if (model.devices.some(({ id }) => id === "prefill-leaf-2"))
    return project;
  const template = crossClusterProject().config.model;
  const leafIds = new Set(["prefill-leaf-2", "decode-leaf-2"]);
  const deviceIds = new Set([...model.devices.map(({ id }) => id), ...leafIds]);
  const portOwner = new Map(template.ports.map(({ id, device }) => [id, device]));
  const addedLinks = template.links.filter(({ a, b }) =>
    leafIds.has(portOwner.get(b)) || leafIds.has(portOwner.get(a)),
  ).filter(({ a, b }) => deviceIds.has(portOwner.get(a)) && deviceIds.has(portOwner.get(b)));
  const newPorts = new Set(addedLinks.flatMap(({ a, b }) => [a, b]));
  const nodeModels = new Set(model.devices
    .filter(({ id }) => addedLinks.some(({ a }) => portOwner.get(a) === id && a.includes("-access-2")))
    .map(({ model: id }) => id));
  return {
    ...project,
    analysis: undefined,
    config: {
      ...project.config,
      model: {
        ...model,
        groups: [...(model.groups ?? []), ...template.groups.filter(({ id }) => id.endsWith("-leaves"))],
        models: model.models.map((spec) => nodeModels.has(spec.id)
          ? { ...spec, portCount: Math.max(2, spec.portCount) }
          : spec),
        devices: [
          ...model.devices.map((device) => ["prefill-leaf", "decode-leaf"].includes(device.id)
            ? { ...device, group: device.cluster + "-leaves" }
            : device),
          ...template.devices.filter(({ id }) => leafIds.has(id)),
        ],
        ports: [...model.ports, ...template.ports.filter(({ id }) => newPorts.has(id))],
        links: [
          ...model.links.map((link) => {
            if (!/^DCI-[12]$/.test(link.id)) return link;
            const { upgradeCostPerGbps, ...rest } = link;
            return rest;
          }),
          ...addedLinks,
        ],
      },
    },
  };
}
