import crossCluster from "./cross-cluster.json" with { type: "json" };

export const CROSS_CLUSTER_PRESET = crossCluster.id;
export const crossClusterProject = () => structuredClone(crossCluster);

export function restoreCrossClusterWorkload(project, workload) {
  if (workload.serviceLayout === "fixed") return workload;
  const rules = project.config.model?.batchRules ?? [];
  const presetTopology = ["prefill-replicas", "decode-replicas"].every((id) =>
    rules.some((rule) => rule.id === id && rule.kind === "instance-count"),
  );
  if (workload.serviceLayout !== "pd" && !presetTopology) return workload;
  const services = workload.services ?? [];
  const staged = services.find(({ pipeline }) => pipeline);
  if (staged && services.every(s=>s.pipeline)) return {...workload, serviceLayout:"pd"};
  const service = staged ?? {
    ...crossClusterProject().workload.services[0],
    ...services[0],
    pipeline: { prefill: "prefill-replicas", decode: "decode-replicas" },
  };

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
