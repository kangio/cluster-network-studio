export const SERVICE_REQUEST_LIMIT = 5000;

export const SERVICE_FIELDS = [
  ["rate", "请求到达率", "请求/s", 1, 1000],
  ["input", "平均输入长度", "token", 1, 100000],
  ["output", "平均输出长度", "token", 2, 10000],
  ["instances", "固定推理实例数", "个", 1, 128],
  ["readMB", "请求依赖的读取量", "MB/请求", 0, 100000, 0.1],
  ["background", "后台持久化流量", "GB/s", 0, 2000, 0.1],
  ["ttftLimit", "P99 首 token 上限", "ms", 1, 60000, 0.1],
  ["tpotLimit", "P99 TPOT 上限", "ms", 0.1, 1000, 0.1],
];

export function serviceProfile(domain, model = "Qwen3-32B") {
  return {
    domain,
    model,
    rate: 20,
    input: 1800,
    output: 80,
    instances: 8,
    readMB: 0,
    background: 0,
    ttftLimit: 180,
    tpotLimit: 12,
  };
}
