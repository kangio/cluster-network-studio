// A frame is one backend sampling interval, not one inference request.
export const heatBands = [
  [0, "#e8edf3", "空闲"],
  [0.000001, "#93c6ff", "低于 25%"],
  [25, "#4393e7", "25–50%"],
  [50, "#f5c358", "50–85%"],
  [85, "#ed7458", "≥85%"],
];
export function heatColor(value) {
  return heatBands.findLast(([min]) => value >= min)?.[1] ?? "#c1c9d5";
}

export function linkLabel(link) {
  const match = /^([PD])-(up|core|node)-(\d+)(?:-access)?$/i.exec(link.id);
  if (!match) return link.id;
  const [, pool, kind, index] = match;
  return pool + " 池" + ({up:"上联", core:"核心互联", node:"节点接入"})[kind.toLowerCase()] + " " + index;
}

function groupOf(link) {
  const pool = /^([PD])-/i.exec(link.id)?.[1] ??
    (/^prefill-/i.test(link.id) ? "P" : /^decode-/i.test(link.id) ? "D" : "");
  if (link.interCluster || /^(DCI|.*-core)-/i.test(link.id)) return "核心与跨集群互联";
  const kind = link.type || "互联";
  return pool ? pool + " 池 · " + kind : kind;
}

export function replayData(links, rows) {
  const peaks = new Map(), groups = new Map();
  const max = rows.map(() => 0);
  const busiest = [];
  for (const link of links) {
    const group = groupOf(link);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(link);
    if (link.down) continue;
    let peak = 0;
    link.series.forEach((value, i) => {
      if (value > link.series[peak]) peak = i;
      if (value > max[i]) {
        max[i] = value;
        busiest[i] = link;
      }
    });
    if (link.series[peak] > 0) peaks.set(link.id, peak);
  }
  const order = ["P 池 · 接入", "P 池 · 上联", "核心与跨集群互联", "D 池 · 上联", "D 池 · 接入"];
  const rank = name => order.includes(name) ? order.indexOf(name) : order.length;
  const sorted = [...groups].sort(([a], [b]) => rank(a) - rank(b));
  for (const [,items] of sorted) items.sort((a,b) => a.id.localeCompare(b.id, "zh-CN", {numeric:true}));
  const peak = max.reduce((best, v, i) => v > max[best] ? i : best, 0);
  return { max, busiest, peak, peaks, groups: sorted };
}

export function frameAt(rows, time) {
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (hi + lo) >> 1;
    if (rows[mid].t <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
