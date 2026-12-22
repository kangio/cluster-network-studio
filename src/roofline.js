// Old bundles stored numeric overrides in the workload. Only a topology card
// binding is authoritative. Unknown device names must be bound explicitly.
export function normalizeBundle(model, workload) {
  const rename = {
    "950 PR · Prefill 楼栋":"集群 A", "950 DT · Decode 楼栋":"集群 B",
    "PR 计算池":"计算池 A", "DT 计算池":"计算池 B",
  };
  for (const x of [...model.clusters,...(model.groups ?? [])])
    if(Object.hasOwn(rename,x.name)) x.name = rename[x.name];
  for (const x of model.models) {
    if(x.kind !== "compute" || x.cardModel) continue;
    const card = x.name.match(/^950 (PR|DT) 计算节点$/);
    if(card) {
      x.cardModel = "950 "+card[1].toUpperCase();
      if (x.name === x.cardModel+" 计算节点") x.name = "计算节点 "+x.id;
    }
  }
  for(const item of [...(workload.services ?? []),...(workload.fixedServices ?? []),...(workload.pipelineServices ?? []),workload.pipelineService]){
    if(!item)continue;
    for(const key of ["goodputLimit","completionLimit","slots","prefillRate","decodeMs","decodeFullMs",
      "kvKiB","kvMemoryGB","profile","estimates"]) delete item[key];
    if(item.pipeline){
      item.theory = true;
      item.transferMs ??= 0;
      item.decodeSlots ??= 8;
    }
  }
}

export const stages=["prefill","decode"];
export function poolChoices(value) {
  return (Array.isArray(value)?value:value?[value]:[]).map(entry=>
    typeof entry==="string"?{pool:entry}:entry);
}

export async function theoryApi(path, options) {
  const response = await fetch("/api/roofline/" + path, options);
  if (response.status >= 500 || !response.headers.get("content-type")?.includes("application/json"))
    throw Error("理论估时服务不可用，请检查 inference-simulation 服务及 /api/roofline 代理");
  const body = await response.json();
  if (!response.ok)
    throw Error((typeof body.detail === "string" ? body.detail : body.detail?.map(x=>x.loc.join(".")+" "+x.msg).join(" / ")) || body.data?.map(e => e.loc.slice(1).join(".") + " " + e.msg).join(" / ") || "估时输入无效");
  return body;
}
