// UI helpers operate only on form state. Scene and simulation data come from FastAPI.
export const clone = value => JSON.parse(JSON.stringify(value));
export const usesEvents = w => w.mode === "service" && w.services?.some(s => s.pipeline);
export const faultKey = target => target.type + "/" + target.id;
export const MAX_FAULT_TARGETS = 8;
export const selectedDimensions = search => Object.values(search?.object ?? {}).filter(d => d.enabled);

function failure(body) {
  if (typeof body.detail === "string") return body.detail;
  const issues = body.data ?? body.detail;
  return Array.isArray(issues)
    ? issues.map(x => x.loc.slice(1).join(".") + " " + x.msg).join(" / ")
    : body.message ?? "规划请求失败";
}

export async function planningApi(action, input, { signal, onProgress } = {}) {
  const stream = action === "optimize" && !!onProgress;
  const url = "/api/planning/" + action + (stream ? "?stream=true" : "");
  let res;
  try {
    res = await fetch(url, {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Error("无法连接规划服务，请检查 inference-simulation 和 /api/planning 代理");
  }
  const format = res.headers.get("content-type") ?? "";
  if (format.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) throw Error(failure(data));
    return data;
  }
  if (!res.ok || !stream || !format.includes("application/x-ndjson"))
    throw Error("规划服务响应异常（HTTP " + res.status + "），请检查 /api/planning 代理");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += value ?? "";
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const message = JSON.parse(line);
        if (message.error) throw Error(message.error);
        if (message.progress) onProgress(message.progress);
        if (message.result) return message.result;
      }
      if (done) throw Error("寻优连接中断，未收到完整结果");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
