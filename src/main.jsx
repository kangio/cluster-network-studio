import React, {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Braces,
  ChartNoAxesCombined,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  Database,
  Download as ImportIcon,
  FolderKanban,
  GitFork,
  HardDrive,
  History,
  Layers3,
  LayoutGrid,
  ListFilter,
  Network,
  Play,
  Plus,
  Radio,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  Target,
  TriangleAlert,
  Upload as ExportIcon,
  X,
  Zap,
} from "lucide-react";
import seed from "./demo.json";
import { clone, selectedDimensions, faultKey, MAX_FAULT_TARGETS, usesEvents, planningApi } from "./planning.js";
import { useTopology } from "./use-topology.js";
import { normalizeNetworkData, normalizeMatrix } from "./network-format.js";
import { serviceProfile } from "./service.js";
import { ServiceLoad } from "./service-editor.jsx";
import {
  CROSS_CLUSTER_PRESET,
  crossClusterProject,
  restoreCrossClusterWorkload,
  restoreCrossClusterResources,
} from "./project-presets.js";
import {
  ObjectResources,
  ObjectGraphView,
  ObjectHeatmap,
  resourceUsageLabels,
} from "./object-resources.jsx";
import "./style.css";
import "./workbench.css";
import { labels as costLabels } from "./attribution.jsx";
import { RequestTrace } from "./request-trace.jsx";
import dualInput from "./dual-pool.json";
import { CompareRuns } from "./experiments.jsx";
import { normalizeBundle } from "./roofline.js";

const templates = { "dual-pool": { name: "双计算池 · 参数面互联", input: dualInput } };
// Only upgrade the original demo topology. Custom cables and fixed costs win.
function upgradeCables(p) {
  const m=p.config?.model, item=p.workload?.services?.[0];
  if(p.id!=="dual-pool" || m?.links.length!==28 || !item?.theory || item.transferMs!==.02 ||
     !dualInput.model.links.slice(0,28).every((l,i)=>m.links[i].id===l.id && m.links[i].lengthKm==null) ||
     m.ports.length!==56) return;
  const next=clone(m);
  next.links.forEach((l,i)=>{if(dualInput.model.links[i].lengthKm)l.lengthKm=2;});
  next.links.push(...clone(dualInput.model.links.slice(28)));
  next.ports.push(...clone(dualInput.model.ports.slice(56)));
  item.transferMs=0;
  p.config={model:next};
  p.analysis=undefined;
}
function fromTemplate(id) {
  const { name, input } = templates[id];
  const { model, ...settings } = clone(input);
  return { id, name, ...settings, config:{model}, kind:"推理网络部署", stage:"design",
    display:clone(DEFAULT_DISPLAY), history:[], plans:[],
    description:"可编辑示例 · 两侧各 6 × 16 卡，Core 转发。硬件与负载为假设值，模型从后端算子库选择。" };
}

const MODULES = [
  ["projects", "项目中心", FolderKanban, "01"],
  ["resources", "资源与网络建模", Network, "02"],
  ["workload", "业务负载建模", Layers3, "03"],
  ["simulation", "评估工作台", Activity, "04"],
  ["compare", "运行对比", ChartNoAxesCombined, "05"],
];
const STORAGE = "cluster-network-demo-v2";
const PROJECT_STAGES = [
  ["demand", "价值评估", "对照业务增长与现网容量，判断何时需要追加投资、能解决多大的缺口。", Search],
  ["design", "方案验证", "用目标业务负载校核拟定组网的吞吐、时延和故障下的承载能力。", ShieldCheck],
  ["construction", "建设提效", "在预算和组网规范内确定设备与上联配置，缩短项目交付工期，降低 TTM。", Network],
  ["operations", "运营优化", "用现网负载定位拥塞链路，评估容量余量并验证调优效果。", Activity],
];
const DEFAULT_PROJECT_STAGE = "construction";
const projectStage = (id) => PROJECT_STAGES.find(([key]) => key === id);
const format = (n, d = 1) =>
  n == null
    ? "—"
    : Number(n).toLocaleString("zh-CN", { maximumFractionDigits: d });
const stamp = (t) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(t);
const uuid = () =>
  globalThis.crypto?.randomUUID?.() ||
  Date.now().toString(36) + Math.random().toString(36).slice(2);
const summary = (r) => {
  const { links, series, timeline, ...rest } = r;
  return rest;
};
const snapshot = (p, config = p.config) => ({
  config: clone(config),
  workload: clone(p.workload),
  limits: clone(p.limits),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const withoutFaults = ({ faults, ...input }) => input;
const colors = ["#2866ed", "#12a795", "#eea03c", "#835ce7", "#ee696f"];
const DEFAULT_DISPLAY = {
  domains: { D01: "网络域 01", D02: "网络域 02" },
  assigned: "沿用",
};
const ROLE_STYLE = { existing: "gray", assigned: "teal", added: "blue" };
const DisplayContext = createContext(DEFAULT_DISPLAY);
function useProjectNames() {
  const display = useContext(DisplayContext);
  const domain = (key) => display.domains[key] || key || "共享";
  const role = (key) =>
    ({
      existing: "存量",
      assigned: display.assigned,
      added: "新增",
    })[key];
  const label = (text) =>
    text.replace(/D0[12](?=\s|$)|利旧/g, (key) =>
      key === "利旧" ? role("assigned") : domain(key),
    );
  return { display, domain, role, label };
}
function planningSearch(search = {}) {
  const { resourcePlanning, ...settings } = search;
  return {
    ...settings,
    objective: ["throughput", "margin"].includes(settings.objective)
      ? settings.objective
      : "resources",
  };
}

function restoreProject(p) {
  const display =
    p.display ??
    (p.id === seed.id || p.name.startsWith(seed.name)
      ? seed.display
      : DEFAULT_DISPLAY);
  let workload = p.workload;
  if (p.id === seed.id && !workload.services) {
    workload = {
      ...workload,
      seconds: seed.workload.seconds,
      services: clone(seed.workload.services),
      mode: workload.mode === "matrix" ? "matrix" : "service",
    };
  }
  if (workload.mode === "inference") {
    workload = { ...workload, mode: workload.previousMode ?? "profile" };
  }
  const old = (item) => item.input?.workload.mode === "inference";
  const archived = [...p.history.filter(old), ...p.plans.filter(old)];
  const restored = {
    ...p,
    ...(p.id === seed.id ? { description: seed.description } : {}),
    search: planningSearch(p.search),
    ...(p.analysis?.result?.rows?.some((row) => !Object.hasOwn(row, "resources"))
      ? { analysis: undefined }
      : {}),
    stage:
      p.id === seed.id
        ? seed.stage
        : (projectStage(p.stage)?.[0] ?? DEFAULT_PROJECT_STAGE),
    workload: restoreCrossClusterWorkload(p, workload),
    display,
    history: p.history.filter((item) => !old(item)),
    plans: p.plans.filter((item) => !old(item)),
    ...(archived.length
      ? { archivedInference: [...(p.archivedInference ?? []), ...archived] }
      : {}),
  };
  if (restored.config.model) {
    upgradeCables(restored);
    if(restored.analysis?.input?.workload?.mode==="service" &&
       restored.analysis.input.workload.services?.some(s=>"goodputLimit" in s || "completionLimit" in s || "prefillRate" in s || (s.pipeline && !s.theory)))
      restored.analysis=undefined;
    normalizeBundle(restored.config.model,restored.workload);
    return restoreCrossClusterResources(restored);
  }
  return restored;
}
function load() {
  try {
    const d = normalizeNetworkData(JSON.parse(localStorage.getItem(STORAGE)));
    if (d?.projects?.length) {
      const retired = d.projects.find((p) => p.id === "pd-inference");
      const projects = d.projects
        .filter((p) => p.id !== "pd-inference")
        .map(restoreProject);
      if (!projects.length) projects.push(restoreProject(clone(seed)));
      if (!projects.some((p) => p.id === CROSS_CLUSTER_PRESET))
        projects.push(crossClusterProject());
      for (const id of Object.keys(templates))
        if (!projects.some(p => p.id === id)) projects.push(fromTemplate(id));
      return {
        ...d,
        projects,
        active: projects.some((p) => p.id === d.active)
          ? d.active
          : projects[0].id,
        ...(retired ? { retiredExample: retired } : {}),
      };
    }
  } catch {}
  return { projects: [...Object.keys(templates).map(fromTemplate), restoreProject(clone(seed)), crossClusterProject()], active: "dual-pool" };
}
function download(filename, data, mime = "text/plain") {
  const url = URL.createObjectURL(
    new Blob([data], { type: mime + ";charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 300);
}
const csv = (rows) =>
  "\uFEFF" +
  rows
    .map((row) =>
      row
        .map((value) => '"' + String(value ?? "").replaceAll('"', '""') + '"')
        .join(","),
    )
    .join("\n");
function Status({ pass, children }) {
  return (
    <span className={"status " + (pass ? "success" : "warn")}>
      {pass ? <Check size={13} /> : <TriangleAlert size={13} />}{" "}
      {children ?? (pass ? "通过" : "需关注")}
    </span>
  );
}
function Badge({ children, tone = "blue" }) {
  return <span className={"badge " + tone}>{children}</span>;
}
function Btn({ children, icon: Icon, primary = false, ...rest }) {
  return (
    <button className={"btn " + (primary ? "primary" : "")} {...rest}>
      {Icon && <Icon size={16} />} {children}
    </button>
  );
}
function Field({
  label,
  suffix,
  value,
  onChange,
  type = "number",
  min,
  max,
  step = 1,
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <div>
        <input
          type={type}
          value={value ?? ""}
          min={min}
          max={max}
          step={step}
          onChange={(e) =>
            onChange(
              type === "number"
                ? e.target.value === ""
                  ? ""
                  : Number(e.target.value)
                : e.target.value,
            )
          }
        />
        {suffix && <small>{suffix}</small>}
      </div>
    </label>
  );
}
function Select({ label, value, onChange, options }) {
  return (
    <label className="field">
      <span>{label}</span>
      <div className="select">
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option
              key={Array.isArray(o) ? o[0] : o}
              value={Array.isArray(o) ? o[0] : o}
            >
              {Array.isArray(o) ? o[1] : o}
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </div>
    </label>
  );
}
function Panel({ title, sub, icon: Icon, action, children, className = "" }) {
  return (
    <section className={"panel " + className}>
      <div className="panel-head">
        <div>
          <h2>
            {Icon && <Icon size={17} />} {title}
          </h2>
          {sub && <p>{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
function Empty({ icon: Icon = Activity, title, detail, children }) {
  return (
    <div className="empty">
      <div>
        <Icon size={27} />
      </div>
      <strong>{title}</strong>
      <p>{detail}</p>
      {children}
    </div>
  );
}
function Heading({ tag, title, description, actions }) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">
          <span />
          {tag}
        </div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="actions">{actions}</div>
    </div>
  );
}
function Modal({ title, close, children, className = "" }) {
  const root=useRef(null);
  useEffect(()=>{
    const previous=document.activeElement;
    const overflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    root.current.querySelector("button")?.focus({preventScroll:true});
    return ()=>{document.body.style.overflow=overflow;previous?.focus?.({preventScroll:true})};
  },[]);
  useEffect(() => {
    const f = (e) => {
      if([...document.querySelectorAll(".modal-scrim")].at(-1)!==root.current)return;
      if (e.key === "Escape") close();
      if (e.key === "Tab") {
        const inputs=[...root.current.querySelectorAll("button:enabled,input:enabled,select:enabled,summary,textarea:enabled,a[href]")].filter(x=>x.getClientRects().length);
        if(document.activeElement===(e.shiftKey?inputs[0]:inputs.at(-1))){
          e.preventDefault();
          (e.shiftKey?inputs.at(-1):inputs[0])?.focus();
        }
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [close]);
  return (
    <div ref={root} className="modal-scrim" onClick={close}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`modal ${className}`.trim()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={close} aria-label="关闭">
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

function Timeline({ result, hot }) {
  const [mode, setMode] = useState("util");
  const [pointer, setPointer] = useState(null);
  const rows = result.series;
  const lines =
    mode === "util"
      ? hot.map((l, i) => ({
          name: hot.filter(x => shortLink(x) === shortLink(l)).length > 1 ? l.id : shortLink(l),
          values: l.series,
          color: colors[i],
        }))
      : [
          {
            name:
              mode === "rate"
                ? "传输速率"
                : mode === "latency"
                  ? "当步完成消息 P99"
                  : "全网待传量",
            values: rows.map((r) => r[mode]),
            color: colors[0],
          },
        ];
  const top =
    mode === "util"
      ? 100
      : Math.max(1, Math.ceil(Math.max(...lines[0].values) / 4) * 4);
  const W = 680,
    H = 223,
    x0 = 49,
    y0 = 14,
    w = 611,
    h = 171;
  const index =
    pointer == null ? null : Math.min(rows.length - 1, Math.max(0, pointer));
  const x = (i) => x0 + (i * w) / Math.max(1, rows.length - 1);
  const y = (n) => y0 + h * (1 - n / top);
  const points = (line) =>
    line.values
      .flatMap((n, i) =>
        n == null ? [] : [x(i).toFixed(1) + "," + y(n).toFixed(1)],
      )
      .join(" ");
  const units = { util: "%", rate: " GB/s", queue: " MB", latency: " ms" };
  return (
    <Panel
      title="带宽与时延时序"
      sub={result.engine ? "50 ms 窗口均值，按单向带宽统计" : "按仿真时间观察热点链路、消息完成时延与积压"}
      action={
        <div className="segmented">
          {[
            ["util", "链路利用率"],
            ["rate", "传输速率"],
            ["latency", "P99 时延"],
            ["queue", "待传量"],
          ].map(([key, label]) => (
            <button
              key={key}
              className={mode === key ? "selected" : ""}
              onClick={() => {
                setMode(key);
                setPointer(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      <div className="chart-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="随时间变化的仿真指标折线图"
          onMouseLeave={() => setPointer(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const a = ((e.clientX - rect.left) * W) / rect.width;
            setPointer(Math.round(((a - x0) * (rows.length - 1)) / w));
          }}
        >
          <defs>
            <linearGradient id="timeline-fill" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#3b76ff" stopOpacity=".20" />
              <stop offset="1" stopColor="#3b76ff" stopOpacity=".015" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              <line
                x1={x0}
                x2={x0 + w}
                y1={y((top * i) / 4)}
                y2={y((top * i) / 4)}
                stroke="#e8edf5"
                strokeDasharray={i ? "4 4" : undefined}
              />
              <text x={x0 - 8} y={y((top * i) / 4) + 4} textAnchor="end">
                {format((top * i) / 4, 0)}
                {mode === "util" ? "%" : ""}
              </text>
            </g>
          ))}
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <text key={i} x={x0 + (w * i) / 6} y="207" textAnchor="middle">
              {format(((rows.at(-1)?.t || 0) * i) / 6, 0)} ms
            </text>
          ))}
          {lines[0] && mode !== "latency" && (
            <polygon
              fill="url(#timeline-fill)"
              points={`${x0},${y(0)} ${points(lines[0])} ${x0 + w},${y(0)}`}
            />
          )}
          {lines.map((line) => (
            <polyline
              key={line.name}
              points={points(line)}
              fill="none"
              stroke={line.color}
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {index != null && rows[index] && (
            <g>
              <line
                x1={x(index)}
                x2={x(index)}
                y1={y0}
                y2={y0 + h}
                stroke="#7b8ba6"
                strokeDasharray="4 4"
              />
              {lines
                .filter((line) => line.values[index] != null)
                .map((line) => (
                  <circle
                    key={line.name}
                    cx={x(index)}
                    cy={y(line.values[index])}
                    r="4"
                    fill={line.color}
                    stroke="white"
                  />
                ))}
            </g>
          )}
        </svg>
        {index != null && rows[index] && (
          <div className="chart-tooltip">
            <strong>{rows[index].t} ms</strong>
            {lines.map((line) => (
              <div key={line.name}>
                {line.name}
                <b>
                  {format(line.values[index])}
                  {units[mode]}
                </b>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="legend">
        {lines.map((l) => (
          <span key={l.name}>
            <i style={{ background: l.color }} />
            {l.name}
          </span>
        ))}
      </div>
    </Panel>
  );
}
const shortLink = (l) =>
  l.a.replace(/^D0[12]-/, "") + " ↔ " + l.b.replace(/^D0[12]-/, "");
const heatColor = (n) =>
  n >= 90
    ? "#ed655c"
    : n >= 75
      ? "#f29a54"
      : n >= 55
        ? "#f7bd68"
        : n >= 35
          ? "#6ea2f4"
          : n >= 15
            ? "#a8c8ff"
            : n > 0
              ? "#d6e6ff"
              : "#edf2fa";
function Heatmap({ result, onPick }) {
  const names = useProjectNames();
  const [domain, setDomain] = useState("D02");
  const [kind, setKind] = useState("上联");
  const links = result.links.filter(
    (l) => l.plane === domain && l.type === kind,
  );
  const leafIds = [
    ...new Set(
      links.map((l) =>
        kind === "上联" ? l.a : [l.a, l.b].find((x) => /-[CS]L/.test(x)),
      ),
    ),
  ].sort();
  const cols =
    kind === "上联" ? [...new Set(links.map((l) => l.b))].sort() : ["端点接入"];
  const map = new Map(
    links.map((l) => [
      (kind === "上联" ? l.a : [l.a, l.b].find((x) => /-[CS]L/.test(x))) +
        "|" +
        (kind === "上联" ? l.b : "端点接入"),
      l,
    ]),
  );
  if (result.objectModel)
    return <ObjectHeatmap result={result} onPick={onPick} />;
  return (
    <Panel
      title="网络负载热力图"
      sub="各链路在本次仿真中的峰值利用率"
      action={
        <div className="heat-select">
          <select
            aria-label="热力图网络域"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
          >
            {Object.keys(result.domains).map((id) => (
              <option key={id} value={id}>
                {names.domain(id)}
              </option>
            ))}
          </select>
          <select
            aria-label="链路类型"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option>上联</option>
            <option>接入</option>
          </select>
        </div>
      }
    >
      <div className="heat-scroll">
        <div
          className="heat-grid"
          style={{
            gridTemplateColumns: `44px repeat(${cols.length}, minmax(15px, 1fr))`,
          }}
        >
          <span />
          {cols.map((c) => (
            <span key={c} className="heat-axis">
              {c.replace(domain + "-", "")}
            </span>
          ))}
          {leafIds.map((leaf) => (
            <React.Fragment key={leaf}>
              <span className="heat-axis row-axis">{leaf.split("-")[1]}</span>
              {cols.map((col) => {
                const l = map.get(leaf + "|" + col);
                return l ? (
                  <button
                    key={col}
                    className={"heat-cell " + (l.down ? "down" : "")}
                    title={
                      l.a +
                      " ↔ " +
                      l.b +
                      " · " +
                      (l.down ? "故障" : l.peak + "%")
                    }
                    aria-label={l.a + " 到 " + l.b + " " + l.peak + "%"}
                    style={{ background: heatColor(l.peak) }}
                    onClick={() => onPick(l)}
                  />
                ) : (
                  <span key={col} className="heat-cell absent" />
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
      <div className="heat-legend">
        <span>低负载</span>
        {[0, 18, 40, 60, 80, 98].map((n) => (
          <i key={n} style={{ background: heatColor(n) }} />
        ))}
        <span>饱和</span>
        <span className="legend-hint">点击查看链路</span>
      </div>
    </Panel>
  );
}
function Metrics({ result }) {
  const metrics = [
    [
      "最大链路利用率",
      result.util,
      "%",
      Activity,
      result.engine ? "50 ms 窗口 · 单向峰值" : "峰值 · 单向最大利用率",
      result.checks.find((x) => x.key === "util").pass ? "blue" : "amber",
    ],
    [
      "P99 通信完成时延",
      result.p99,
      "ms",
      Clock3,
      result.engine ? "含 KV 传输与固定开销" : "取各网络域中较大的 P99",
      result.checks.find((x) => x.key === "p99")?.pass === false
        ? "amber"
        : "blue",
    ],
    [
      "有效吞吐",
      result.throughput,
      "GB/s",
      Zap,
      result.engine ? "完成交接的 KV / 运行时长" : "各网络域完成流量合计",
      "teal",
    ],
    [
      "性能约束",
      result.checks.filter((x) => x.pass).length,
      "/ " + result.checks.length,
      ShieldCheck,
      result.pass ? "全部约束达标" : "存在未通过的校验项",
      result.pass ? "teal" : "amber",
    ],
  ];
  return (
    <div className="metrics">
      {metrics.map(([label, value, unit, Icon, help, tone]) => (
        <div key={label} className="metric">
          <div className={"metric-icon " + tone}>
            <Icon size={17} />
          </div>
          <div className="metric-label">{label}</div>
          <div className="metric-value">
            {format(value, 2)} <span>{unit}</span>
          </div>
          <div className="metric-help">{help}</div>
        </div>
      ))}
    </div>
  );
}
function Diagnostics({ result, onPick, comparison }) {
  const names = useProjectNames();
  const hot = result.links.filter((l) => l.peak > 0).slice(0, 6);
  const dom = result.domains;
  return (
    <>
      <div className="diagnostic-grid">
        <Panel
          title="热点链路排行"
          sub="按峰值利用率排序，支持查看流量归因"
          icon={ListFilter}
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>链路</th>
                  <th>类型</th>
                  <th>峰值利用率</th>
                  <th>待传压力</th>
                </tr>
              </thead>
              <tbody>
                {hot.map((l, i) => (
                  <tr key={l.id}>
                    <td>
                      <span className={"rank " + (i === 0 ? "first" : "")}>
                        {i + 1}
                      </span>
                    </td>
                    <td>
                      <button className="text-button" onClick={() => onPick(l)}>
                        {l.a} ↔ {l.b}
                      </button>
                    </td>
                    <td>{l.type}</td>
                    <td>
                      <span className="table-bar">
                        <i
                          style={{
                            width: l.peak + "%",
                            background: heatColor(l.peak),
                          }}
                        />
                      </span>
                      <b>{l.peak}%</b>
                    </td>
                    <td>{format(l.queue, 0)} MB</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel
          title="瓶颈诊断"
          sub="根据未完成流量遇到的资源饱和情况归因"
          icon={TriangleAlert}
        >
          <div className="diagnosis">
            <div className="diagnosis-card">
              <TriangleAlert size={19} />
              <div>
                <strong>
                  {result.storagePressure > result.networkPressure
                    ? "存储侧竞争更显著"
                    : result.networkPressure
                      ? "网络侧竞争更显著"
                      : "未观测到持续资源竞争"}
                </strong>
                <p>
                  {result.engine ? "带宽共享导致的额外耗时合计 "+format(result.networkPressure,3)+" ms" : "网络 "+format(result.networkPressure,0)+" · 存储 "+format(result.storagePressure,0)+" 消息·ms（可重叠）"}
                </p>
              </div>
            </div>
            {hot[0] && (
              <div className="diagnosis-row">
                <span>峰值热点</span>
                <button className="text-button" onClick={() => onPick(hot[0])}>
                  {hot[0].a} ↔ {hot[0].b} <ChevronRight size={13} />
                </button>
              </div>
            )}
            {hot[0] && (
              <div className="diagnosis-row">
                <span>热点主流量</span>
                <b>
                  {Object.entries(hot[0].types).sort(
                    (a, b) => b[1] - a[1],
                  )[0]?.[0] || "—"}
                </b>
              </div>
            )}
            <div className="diagnosis-row">
              <span>全网最大待传量</span>
              <b>{format(result.waiting, 0)} MB</b>
            </div>
            <div className="diagnosis-row">
              <span>未完成 / 无路由</span>
              <b>
                {format(result.unfinished, 0)} / {format(result.dropped, 0)} 条
              </b>
            </div>
            {comparison && (
              <>
                <div className="diagnosis-row">
                  <span>正常 → 故障 P99</span>
                  <b>
                    {format(comparison.normal.p99, 2)} →{" "}
                    {format(comparison.fault.p99, 2)} ms
                  </b>
                </div>
                <div className="diagnosis-row">
                  <span>正常 → 故障有效吞吐</span>
                  <b>
                    {format(comparison.normal.throughput)} →{" "}
                    {format(comparison.fault.throughput)} GB/s
                  </b>
                </div>
              </>
            )}
          </div>
        </Panel>
      </div>
      <Panel
        title="约束校验"
        icon={ShieldCheck}
      >
        {!result.service?.profiles.every(p=>p.deployment) && <div className="domain-cards">
          {Object.entries(dom).map(([name, d]) => (
            <div key={name}>
              <Badge>{names.domain(name)}</Badge>
              <span>
                容量 <b>{d.capacity} PB</b>
              </span>
              <span>
                吞吐 <b>{format(d.throughput)} GB/s</b>
              </span>
              <span>
                IOPS <b>{format(d.iops, 0)}</b>
              </span>
              <span>
                P95 / P99{" "}
                <b>
                  {format(d.p95, 2)} / {format(d.p99, 2)} ms
                </b>
              </span>
            </div>
          ))}
        </div>}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>校验项</th>
                <th>仿真结果</th>
                <th>目标</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {result.checks.map((c) => (
                <tr key={c.key}>
                  <td>{names.label(c.label)}</td>
                  <td>
                    {format(c.value, 3)} {c.unit}
                  </td>
                  <td>
                    {c.max || ["p99", "util"].includes(c.key) ? "≤" : "≥"}{" "}
                    {format(c.limit, 3)} {c.unit}
                  </td>
                  <td>
                    <Status pass={c.pass} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

const faultsOf = (input) => input?.faults ?? [];
const faultStatus = {
  passed: "通过",
  failed: "未通过",
  "not-applicable": "不适用",
};

function FaultPicker({ config, selected, onChange, close }) {
  const [filter, setFilter] = useState("");
  const [type, setType] = useState("all");
  const scene = useTopology(config);
  const options = scene.data?.faultTargets ?? [];
  const keys = new Set(selected.map(faultKey));
  const available = new Set(options.map(faultKey));
  const matches = options.filter((option) =>
    (type === "all" || option.type === type) &&
    (option.label + " " + option.id)
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  return (
    <Modal title="故障校核" className="fault-modal" close={close}>
      <div className="modal-body fault-picker">
        {scene.error && <p role="alert">{scene.error}</p>}
        {scene.loading && <p>正在加载故障对象…</p>}
        <p>选择要逐项校核的交换机或链路，最多 {MAX_FAULT_TARGETS} 项。</p>
        <label className="search-box">
          <Search size={15} />
          <input
            aria-label="搜索故障对象"
            autoFocus
            placeholder="输入设备或端口编号"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
        <div className="fault-filters" aria-label="故障对象类型">
          {[["all", "全部"], ["device", "交换机"], ["link", "链路"]].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={type === value}
              onClick={() => setType(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {!!selected.length && (
          <div className="fault-chips">
            {selected.map((target) => (
              <button
                key={faultKey(target)}
                className="fault-chip"
                type="button"
                aria-label={"移除 " + target.label}
                onClick={() =>
                  onChange(
                    selected.filter(
                      (item) => faultKey(item) !== faultKey(target),
                    ),
                  )
                }
              >
                {target.label}{" "}
                {available.has(faultKey(target)) ? "" : "（已不可用）"}{" "}
                <X size={13} />
              </button>
            ))}
          </div>
        )}
        <div className="fault-options">
          {matches.length ? (
            matches.slice(0, 80).map((option) => (
              <label className="fault-option" key={faultKey(option)}>
                <input
                  type="checkbox"
                  aria-label={"校核 " + option.label}
                  checked={keys.has(faultKey(option))}
                  disabled={
                    selected.length >= MAX_FAULT_TARGETS &&
                    !keys.has(faultKey(option))
                  }
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...selected, option]
                        : selected.filter(
                            (item) => faultKey(item) !== faultKey(option),
                          ),
                    )
                  }
                />
                <span className="fault-option-name">{option.label}</span>
                <small>
                  {option.type === "device"
                    ? "交换机"
                    : option.parallelPorts
                      ? option.parallelPorts + " 条并联链路"
                      : "链路"}
                </small>
              </label>
            ))
          ) : (
            <p className="fault-empty">没有匹配的故障对象</p>
          )}
        </div>
        {matches.length > 80 && <small className="muted">仅显示前 80 项，可按编号继续筛选。</small>}
      </div>
      <div className="fault-footer">
        <span aria-live="polite">已选 <strong>{selected.length}</strong> / {MAX_FAULT_TARGETS}</span>
        <div className="actions">
          {selected.length > 0 && (
            <button type="button" className="text-button" onClick={() => onChange([])}>清空</button>
          )}
          <Btn primary onClick={close}>完成</Btn>
        </div>
      </div>
    </Modal>
  );
}

function FaultResults({ results, normal }) {
  if (!results?.length) return null;
  const delay = (value) => (normal?.service ? value?.service?.p99 : value?.p99);
  const rate = (value) =>
    normal?.service ? value?.service?.throughput : value?.throughput;
  const compare = (from, to, unit) =>
    to == null ? "—" : format(from, 2) + " → " + format(to, 2) + " " + unit;
  return (
    <Panel
      title="逐项故障校核"
      sub="每行仅下线一个对象。参数模板中的并联链路组按整组下线。"
    >
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>下线对象</th>
              <th>
                {normal?.service ? "最差服务 P99 首 token" : "P99 消息完成"}
              </th>
              <th>吞吐</th>
              <th>无路径消息</th>
              {!!normal?.coreRatios?.length && <th>故障后 Core 收敛比</th>}
              <th>校核</th>
            </tr>
          </thead>
          <tbody>
            {results.map(({ target, status, summary, reason }) => (
              <tr key={faultKey(target)}>
                <td>
                  {target.label ?? target.id}
                  {target.parallelPorts
                    ? " · " + target.parallelPorts + " 条并联"
                    : ""}
                </td>
                <td>{compare(delay(normal), delay(summary), "ms")}</td>
                <td>
                  {compare(
                    rate(normal),
                    rate(summary),
                    normal?.service ? "请求/s" : "GB/s",
                  )}
                </td>
                <td>{summary ? format(summary.dropped+(summary.collectiveFailures??0), 0) : "—"}</td>
                {!!normal?.coreRatios?.length && <td>{summary?.coreRatios?.map(r=>r.id+" "+(r.ratio?r.ratio+":1":"不可达")).join(" · ")||"—"}</td>}
                <td>
                  <Status pass={status === "passed"}>
                    {faultStatus[status]}
                  </Status>
                  {reason && <small className="fault-reason">{reason}</small>}
                  {status === "failed" && summary && (
                    <small className="fault-reason">
                      {summary.checks
                        .filter((check) => !check.pass)
                        .map((check) => check.label)
                        .join("、")}
                    </small>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function SimPage({
  project,
  run,
  task,
  result,
  plan,
  setPlan,
  selectedFaults,
  setSelectedFaults,
  details,
  setDetails,
  openHistory,
  selectedPlan,
  setObjective,
  tab,
  setTab,
  changePage,
  results,
  reports,
  onBaselineDetail,
  baselineAvailable,
}) {
  const names = useProjectNames();
  const data = result?.result;
  const [faultPickerOpen, setFaultPickerOpen] = useState(false);
  const faultTrigger = useRef(null);
  const closeFaultPicker = () => {
    setFaultPickerOpen(false);
    faultTrigger.current?.focus();
  };
  const selected = selectedPlan;
  const config = selected?.input.config ?? project.config;
  const dimensions = selectedDimensions(project.search);
  const searching = !selected && dimensions.length > 0;
  const runLabel = searching ? "运行寻优" : "运行评估";
  const stale =
    result &&
    (!same(
      withoutFaults(result.input),
      selected?.input ? withoutFaults(selected.input) : snapshot(project),
    ) ||
      !same(faultsOf(result.input), selectedFaults));
  const prev = project.history.find(
    (x) => x.fault !== result?.fault && same(x.input, result?.input),
  );
  const comparison = prev &&
    data && {
      fault: result.fault ? data : prev.summary,
      normal: result.fault ? prev.summary : data,
    };
  return (
    <>
      <Heading
        tag="04 / EVALUATION"
        title="评估工作台"
        description="校核业务负载下的组网性能，比较满足约束的候选配置。"
        actions={<><Btn icon={ChartNoAxesCombined} onClick={()=>changePage("compare")}>运行对比</Btn><Btn icon={History} onClick={openHistory}>历史任务</Btn></>}
      />
      {faultPickerOpen && (
        <FaultPicker
          config={config}
          selected={selectedFaults}
          onChange={setSelectedFaults}
          close={closeFaultPicker}
        />
      )}
      <div className="module-tabs">
        <button
          className={tab === "results" ? "selected" : ""}
          onClick={() => setTab("results")}
        >
          评估结果
        </button>
        <button
          className={tab === "reports" ? "selected" : ""}
          onClick={() => setTab("reports")}
        >
          方案与报告 · {project.plans.length}
        </button>
      </div>
      {tab === "reports" ? (
        reports
      ) : (
        <>
          <section className="evaluation-control panel" aria-label="运行设置">
            <div className="evaluation-control-top">
              <div className="evaluation-control-title">
                <h2>{searching ? "候选寻优" : "单方案评估"}</h2>
                {searching && <span>{dimensions.length} 个可调维度</span>}
                {selected && <span>使用方案快照</span>}
              </div>
              <div className="run-meta">
                <span className={"dot " + (task ? "pulse" : data ? "green" : "")} />
                {task ? "计算中" : data ? "最近运行 " + stamp(result.time) : "等待运行"}
              </div>
            </div>
            <div className="evaluation-control-bar">
              <div className="evaluation-fields">
                {(project.plans.length > 0 || selected?.preview) && (
                  <Select
                    label="切换方案"
                    value={plan}
                    onChange={setPlan}
                    options={[
                      ["", "当前组网"],
                      ...project.plans.map((item) => [item.id, item.name]),
                      ...(selected?.preview
                        ? [[selected.id, selected.name + " · 诊断预览"]]
                        : []),
                    ]}
                  />
                )}
                {searching && (
                  <Select
                    label="方案排序目标"
                    value={project.search.objective}
                    options={[
                      ["resources", objectiveNames.resources],
                      ["throughput", project.workload.mode === "service"
                        ? "最大化达标请求吞吐"
                        : objectiveNames.throughput],
                      ["margin", objectiveNames.margin],
                    ]}
                    onChange={setObjective}
                  />
                )}
                <button
                  type="button"
                  className="text-button evaluation-resources"
                  onClick={() => changePage("resources")}
                >
                  查看资源配置 <ArrowRight size={14} />
                </button>
              </div>
              <div className="evaluation-run-actions">
                <button
                  ref={faultTrigger}
                  type="button"
                  className="btn fault-trigger"
                  aria-haspopup="dialog"
                  aria-expanded={faultPickerOpen}
                  disabled={!!task}
                  onClick={() => setFaultPickerOpen(true)}
                >
                  <ShieldCheck size={15} />
                  故障校核
                  {selectedFaults.length > 0 && <span className="fault-count">{selectedFaults.length}</span>}
                </button>
                <Btn icon={Play} primary disabled={!!task} onClick={() => run()}>
                  {task ? (task.type === "search" ? "寻优进行中…" : "评估进行中…") : runLabel}
                </Btn>
              </div>
            </div>
          </section>
          {results}
          {data ? (
            <>
              {(stale || result.plan !== plan) && (
                <div className="notice">
                  <TriangleAlert size={16} />{" "}
                  当前显示已评估的快照。点击「{runLabel}」应用所选输入。
                </div>
              )}
              <div className="section-label" id="evaluation-diagnostics">
                <span>
                  <span className="section-mark" />
                  方案诊断
                </span>
                <span className="run-detail">
                  {result.label} <i /> {result.fault ? "故障场景" : "正常场景"}{" "}
                  <i />{" "}
                  {data.service
                    ? format(
                        data.service.profiles.reduce(
                          (total, profile) => total + profile.requests,
                          0,
                        ),
                        0,
                      ) + " 个推理请求"
                    : format(data.flowCount, 0) + " 条消息"}
                </span>
              </div>
              {data.service && (
                <ServiceMetrics service={data.service} names={names} />
              )}
              {data.timeline && <RequestTrace Modal={Modal} key={result.id || result.time} result={data} onPick={setDetails}/>}
              <Metrics result={data} />
              <FaultResults results={result.faultResults} normal={data} />
              {result.partial ? (
                <Panel title="链路诊断">
                  <Empty
                    title="已复用保存的评估指标"
                    detail="按需计算链路热力图和时序明细。"
                  >
                    <Btn onClick={onBaselineDetail} disabled={!!task}>
                      查看链路明细
                    </Btn>
                  </Empty>
                </Panel>
              ) : (
                <>
                  <div className="chart-grid">
                    <Timeline
                      result={data}
                      hot={data.links
                        .filter((l) => l.type === "上联" && l.peak > 0)
                        .slice(0, 3)}
                    />
                    <Heatmap result={data} onPick={setDetails} />
                  </div>
                  <Diagnostics
                    result={data}
                    onPick={setDetails}
                    comparison={comparison}
                  />
                </>
              )}
            </>
          ) : (
            <Panel title="仿真结果">
              <Empty
                title={
                  task
                    ? "正在评估配置"
                    : baselineAvailable
                      ? "已复用基线指标"
                      : "等待" + runLabel
                }
                detail={
                  baselineAvailable
                    ? "候选对比已使用保存的基线指标，链路明细可以按需生成。"
                    : runLabel + "后查看服务性能、热点链路和约束校核。"
                }
              >
                {baselineAvailable && (
                  <Btn onClick={onBaselineDetail} disabled={!!task}>
                    查看基线诊断
                  </Btn>
                )}
              </Empty>
            </Panel>
          )}
        </>
      )}
      {details && (
        <Modal title="链路详情" close={() => setDetails(null)}>
          <div className="modal-body">
            <Badge>
              {names.domain(details.plane)} · {details.type}
            </Badge>
            <h3>
              {details.a} ↔ {details.b}
            </h3>
            <p>
              {details.aPort && (
                <>
                  {details.aPort} ↔ {details.bPort}　
                </>
              )}
              线长 {details.lengthKm??0} km　单向传播 {format(details.propagationUs,4)} μs　容量 {format(details.gbps)} Gbps　峰值利用率 {details.peak}
              %　最大经由待传量 {format(details.queue)} MB
            </p>
            <h4>经过链路的流量组成</h4>
            {Object.entries(details.types)
              .sort((a, b) => b[1] - a[1])
              .map(([type, mb]) => (
                <div className="diagnosis-row" key={type}>
                  <span>{type}</span>
                  <b>{format(mb / 1000, 3)} GB</b>
                </div>
              ))}
            {!Object.keys(details.types).length && (
              <p>此链路在本次仿真中无有效流量。</p>
            )}
            {!!details.sources?.length && (
              <>
                <h4>流量来源 Top 5</h4>
                {details.sources.map(([source, mb]) => (
                  <div className="diagnosis-row" key={source}>
                    <span>{source}</span>
                    <b>{format(mb / 1000, 3)} GB</b>
                  </div>
                ))}
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

function ProjectPage({ projects, active, open, create, duplicate }) {
  const [query, setQuery] = useState("");
  const [filter,setFilter] = useState("");
  const keyword = query.trim().toLowerCase();
  const matching = projects.filter(p=>(!filter || p.stage===filter) &&
    [p.name, p.kind, p.description, projectStage(p.stage)[1]].some(v=>v?.toLowerCase().includes(keyword)));
  return <>
    <Heading title="项目中心" description="管理组网方案、负载配置和运行记录。"
      actions={<Btn primary icon={Plus} onClick={()=>create(filter || undefined)}>新建项目</Btn>}/>
    <section className="panel project-list">
      <div className="project-filters">
        <div className="segmented">{[["","全部项目"],...PROJECT_STAGES].map(([key,title])=>
          <button key={key} aria-pressed={filter===key} className={filter===key?"selected":""}
            onClick={()=>setFilter(key)}>{title}</button>)}</div>
        <label className="search-box"><Search size={16}/><input aria-label="搜索项目" value={query}
          placeholder="搜索项目" onChange={e=>setQuery(e.target.value)}/></label>
      </div>
      <div className="table-wrap"><table><thead><tr>
        <th>项目名称</th><th>阶段</th><th>集群</th><th>运行记录</th><th>方案</th><th>操作</th>
      </tr></thead><tbody>{matching.map(p=><tr className="project-card" key={p.id}>
        <td><button className="project-name" onClick={()=>open(p.id,"resources")}>{p.name}</button>
          {p.id===active && <Badge tone="gray">当前</Badge>}
          <p>{p.description||p.kind}</p></td>
        <td>{projectStage(p.stage)[1]}</td><td>{p.config.model?.clusters.length ?? 2}</td>
        <td>{p.history.length}</td><td>{p.plans.length}</td>
        <td><div className="actions"><Btn onClick={()=>duplicate(p)}>复制</Btn>
          <button className="text-button" onClick={()=>open(p.id)}>打开工作台 <ArrowRight size={14}/></button></div></td>
      </tr>)}</tbody></table></div>
      {!matching.length && <div className="panel-body">没有匹配的项目。</div>}
    </section>
  </>;
}
const profileFields = [
  ["model", "业务 / 模型", "text"],
  ["instances", "实例数"],
  ["peak", "峰值并发"],
  ["messageMB", "单消息大小", "number", "MB"],
  ["interval", "发送间隔", "number", "ms"],
  ["checkpoint", "持久化周期", "number", "ms"],
  ["hotspot", "热点比例", "number", "%"],
  ["loadShare", "启动阶段模型加载", "number", "%"],
  ["readShare", "常规读取占比", "number", "%"],
];
function deploymentLabel({ prefill, decode }) {
  return `P:D ${prefill.instances}:${decode.instances} · P ${prefill.cards} 卡 / D ${decode.cards} 卡`;
}

const resultDeployments = (result) =>
  (result?.service?.profiles ?? []).flatMap(({ deployment }) =>
    deployment ? [deploymentLabel(deployment)] : [],
  );

function ServiceMetrics({ service, names }) {
  return (
    <Panel
      title="推理服务表现"
      sub="按服务统计实际完成的请求和首 token 尾部耗时。槽位占用率按施压窗口统计。"
    >
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>服务部署 / 模型</th>
              <th>完成请求</th>
              <th>P99 首 token</th>
              <th>P99 TPOT</th>
              <th>达标吞吐</th>
              <th>尾部依赖耗时</th>
              <th>尾部算力排队</th>
              <th>尾部计算耗时</th>
              <th>校核</th>
            </tr>
          </thead>
          <tbody>
            {service.profiles.map((row, index) => (
              <tr key={index}>
                <td>
                  {service.profiles.length>1 && <strong>S{index+1}　</strong>}{row.deployment ? <Badge>{deploymentLabel(row.deployment)}</Badge> : <Badge>{names.domain(row.domain)}</Badge>} {row.model}
                  {row.roofline && <div className="muted">
                    {row.roofline.precision??"W8A8"} · KV {format(row.roofline.kvBytes / 2**20,2)} MiB/请求
                    · Decode 上限 {[...new Set(row.activeLimits??[row.roofline.decodeMs.length])].join(" / ")} 序列
                  </div>}
                  {row.slotUtil && (
                    <div className="muted">
                      槽位占用率 P {format(row.slotUtil.prefill)}% / D {format(row.slotUtil.decode)}%
                    </div>
                  )}
                </td>
                <td>
                  {row.completed} / {row.requests}
                </td>
                <td>{format(row.ttft, 2)} ms</td>
                <td>{format(row.tpot, 2)} ms</td>
                <td>{format(row.goodput, 2)} 请求/s</td>
                <td>{row.deployment ? "KV " : "读取 "}{format(row.tail.io, 2)} ms</td>
                <td>{row.deployment
                  ? `P ${format(row.tail.prefillQueue, 2)} / D ${format(row.tail.decodeQueue, 2)} ms`
                  : `${format(row.tail.queue, 2)} ms`}</td>
                <td>{row.deployment
                  ? `P ${format(row.tail.prefill, 2)} / D 首步 ${format(row.tail.decodeFirst, 2)} ms`
                  : `${format(row.tail.prefill, 2)} ms`}</td>
                <td>
                  <Status pass={row.checks.every((check) => check.pass)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function WorkloadPage({ project, patch, notify }) {
  const names = useProjectNames();
  const { workload: w } = project;
  const [matrix, setMatrix] = useState(null);
  const [error, setError] = useState("");
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  const update = (change) => {
    pending.current?.abort();
    patch({ workload: { ...w, ...change } });
    setMatrix(null);
    setError("");
  };
  async function checkLoad(preview) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const data = await planningApi("validate",snapshot(project),{signal:controller.signal});
      if (controller.signal.aborted) return;
      if (preview) setMatrix(data.flows);
      else notify("业务负载与约束已校验");
      setError("");
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e.message);
      setMatrix(null);
      if (!preview) notify(e.message, "error");
    }
  }
  return (
    <>
      <Heading
        tag="03 / TRAFFIC MODEL"
        title="业务负载建模"
        description="配置请求、部署和服务目标。修改自动保存在当前项目。"
        actions={
          <Btn
            primary
            icon={Check}
            onClick={() => checkLoad(false)}
          >
            校验负载
          </Btn>
        }
      />
      <Panel
        title="负载配置"

        action={
          <div className="segmented">
            {[
              ["service", "推理服务"],
              ["profile", "通信画像"],
              ["matrix", "通信矩阵"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={w.mode === key ? "selected" : ""}
                onClick={() =>
                  update(
                    key === "service" && !w.services
                      ? {
                          mode: key,
                          seconds: 5,
                          services: [
                            serviceProfile(
                              Object.keys(names.display.domains).at(-1),
                            ),
                          ],
                        }
                      : { mode: key },
                  )
                }
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        <div className="panel-body">
          {w.mode === "service" ? (
            <ServiceLoad Field={Field} Select={Select} workload={w} update={update} names={names} topologyModel={project.config.model} />
          ) : (
            <>
              <div className="form-top">
                <Field
                  label="负载观测窗口"
                  value={w.duration}
                  suffix="ms"
                  min={10}
                  max={400}
                  onChange={(duration) => update({ duration })}
                />
                <Btn icon={Braces} onClick={() => checkLoad(true)}>
                  生成通信预览
                </Btn>
              </div>
              {w.mode === "profile" ? (
                <>
                  <div className="form-grid two">
                    {w.profiles.map((p, i) => (
                      <section key={i} className="inner-card">
                        <div className="inner-head">
                          <Badge>
                            {names.domain(p.domain)} · 画像 {i + 1}
                          </Badge>
                          <button
                            className="icon-btn"
                            aria-label="移除画像"
                            disabled={w.profiles.length === 1}
                            onClick={() =>
                              update({
                                profiles: w.profiles.filter((_, j) => j !== i),
                              })
                            }
                          >
                            <X size={16} />
                          </button>
                        </div>
                        <div className="form-grid three">
                          <Select
                            label="网络域"
                            value={p.domain}
                            options={Object.entries(names.display.domains)}
                            onChange={(domain) =>
                              update({
                                profiles: w.profiles.map((x, j) =>
                                  j === i ? { ...x, domain } : x,
                                ),
                              })
                            }
                          />
                          {profileFields.map(([key, label, type, suffix]) => (
                            <Field
                              key={key}
                              label={label}
                              type={type}
                              suffix={suffix}
                              step={key === "messageMB" ? 0.1 : 1}
                              value={p[key]}
                              onChange={(value) =>
                                update({
                                  profiles: w.profiles.map((x, j) =>
                                    j === i ? { ...x, [key]: value } : x,
                                  ),
                                })
                              }
                            />
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                  <div className="form-top">
                    <Btn
                      icon={Plus}
                      disabled={w.profiles.length >= 8}
                      onClick={() =>
                        update({
                          profiles: [
                            ...w.profiles,
                            {
                              ...clone(
                                w.profiles.at(-1) ?? {
                                  ...seed.workload.profiles[0],
                                  domain: Object.keys(names.display.domains)[0],
                                },
                              ),
                              model: "新业务画像",
                            },
                          ],
                        })
                      }
                    >
                      添加业务画像
                    </Btn>
                  </div>
                </>
              ) : (
                <>
                  <label className="field">
                    <span>CSV / TSV 端点通信记录</span>
                    <textarea
                      value={w.matrix}
                      onChange={(e) => update({ matrix: e.target.value })}
                      rows={8}
                      spellCheck={false}
                    />
                  </label>
                  <div className="form-top">
                    <label className="btn">
                      <ImportIcon size={16} aria-hidden="true" />
                      导入 CSV / TSV
                      <input
                        hidden
                        type="file"
                        accept=".csv,.tsv,.txt"
                        onChange={async (e) => {
                          const f = e.target.files[0];
                          if (f)
                            update({
                              matrix: project.config.model
                                ? await f.text()
                                : normalizeMatrix(await f.text()),
                            });
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <span className="muted">
                      列顺序为发送时间、源端点、目的端点、单消息
                      MB、并发、类型。
                    </span>
                  </div>
                </>
              )}
              {error && (
                <div className="notice">
                  <TriangleAlert size={15} />
                  {error}
                </div>
              )}
              {matrix && (
                <>
                  <div className="form-top">
                    <Badge>{matrix.length} 个通信批次</Badge>
                    <Btn
                      icon={ExportIcon}
                      onClick={() =>
                        download(
                          "通信矩阵.csv",
                          csv([
                            [
                              "时间ms",
                              "源端点",
                              "目的端点",
                              "消息MB",
                              "并发",
                              "类型",
                            ],
                            ...matrix.map((f) => [
                              f.time,
                              f.src,
                              f.dst,
                              f.mb,
                              f.parallel,
                              f.type,
                            ]),
                          ]),
                          "text/csv",
                        )
                      }
                    >
                      导出矩阵
                    </Btn>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          {[
                            "时间 ms",
                            "源端点",
                            "目的端点",
                            "消息 MB",
                            "并发",
                            "类型",
                          ].map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {matrix.slice(0, 10).map((f, i) => (
                          <tr key={i}>
                            {[
                              f.time,
                              f.src,
                              f.dst,
                              format(f.mb, 2),
                              f.parallel,
                              f.type,
                            ].map((v, j) => (
                              <td key={j}>{v}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
          {w.mode === "service" && error && (
            <div className="notice">{error}</div>
          )}
        </div>
      </Panel>
    </>
  );
}
// Old saved plans contain the configured count per leaf.
const uplinkCountLabel = config => String(config.uplinks ?? "—");

function TopologyView({ graph, capacities, domain, setDomain, onSelect }) {
  const names = useProjectNames();
  const devices = graph.devices.filter((device) => device.plane === domain);
  const uplinks = graph.links.filter(
    (link) => link.plane === domain && link.type === "上联",
  );
  const endpoints = Object.values(graph.endpoints).filter(
    (endpoint) => endpoint.plane === domain,
  );
  const sets = [
    {
      title: "Spine 交换层",
      count: devices.filter((d) => d.type === "Spine").length,
      y: 76,
      x: 380,
      width: 320,
      Icon: Server,
      color: "#2b65e8",
      label: uplinks.reduce((sum, link) => sum + link.ports, 0) + " 条物理上联",
      group: "Clos 网络",
    },
  ];
  const branches = [
    { name: "计算", kind: "C", x: 174, Icon: Boxes, color: "#315ee5" },
    { name: "存储", kind: "S", x: 586, Icon: Database, color: "#159988" },
  ].map(({ name, kind, x, Icon, color }) => {
    const ids = new Set(
      devices
        .filter((device) => device.type === name + " Leaf")
        .map((device) => device.id),
    );
    const nodes = endpoints
      .filter((endpoint) => endpoint.kind === kind)
      .reduce((total, endpoint) => total + endpoint.nodes, 0);
    const ports = uplinks
      .filter((link) => ids.has(link.a))
      .reduce((sum, link) => sum + link.ports, 0);
    const group = kind === "S" ? "存量与新增资源" : "Clos 网络";
    if (ids.size)
      sets.push({
        title: name + " Leaf",
        count: ids.size,
        y: 191,
        x,
        width: 264,
        Icon: Network,
        color,
        label: ports + " 条物理上联",
        group,
      });
    if (nodes)
      sets.push({
        title: name + "资源池",
        count: nodes,
        y: 318,
        x,
        width: 264,
        Icon,
        color,
        label:
          kind === "S" ? capacities[domain] + " PB 可用容量" : "已接入计算节点",
        group,
      });
    return { x, ports, nodes };
  });
  const roleCounts = Object.keys(ROLE_STYLE).map((role) => [
    role,
    devices.filter((device) => device.role === role).length,
  ]);
  return (
    <div className="topology">
      <div className="topology-controls">
        <div className="segmented">
          {Object.keys(graph.planes).map((d) => (
            <button
              key={d}
              className={d === domain ? "selected" : ""}
              onClick={() => setDomain?.(d)}
            >
              {names.domain(d)}
            </button>
          ))}
        </div>
        <span>
          <span className="dot green" /> Clos 拓扑
        </span>
      </div>
      <svg
        viewBox="0 0 760 392"
        role="img"
        aria-label={names.domain(domain) + " 网络拓扑及资源池"}
      >
        <defs>
          <marker
            id="top-arrow"
            markerWidth="6"
            markerHeight="6"
            refX="5"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6" fill="none" stroke="#9fb5e0" />
          </marker>
        </defs>
        {branches
          .filter(({ ports }) => ports > 0)
          .map(({ x }) => (
            <path
              key={x}
              d={"M 380 120 C 380 144 " + x + " 143 " + x + " 168"}
              fill="none"
              stroke={x === 174 ? "#96b4f5" : "#82cbbb"}
              strokeWidth="2"
            />
          ))}
        {branches
          .filter(({ nodes }) => nodes > 0)
          .map(({ x }) => (
            <path
              key={x}
              d={"M " + x + " 235 V 289"}
              fill="none"
              stroke="#9fb5e0"
              strokeDasharray="5 4"
              markerEnd="url(#top-arrow)"
            />
          ))}
        {sets.map((n) => (
          <g
            key={n.title}
            className={onSelect ? "topo-node" : undefined}
            role={onSelect ? "button" : undefined}
            tabIndex={onSelect ? 0 : undefined}
            aria-label={n.title}
            onClick={() => onSelect?.(n.group)}
            onKeyDown={(event) => {
              if (onSelect && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                onSelect(n.group);
              }
            }}
          >
            <rect
              x={n.x - n.width / 2}
              y={n.y - 23}
              rx="12"
              width={n.width}
              height="67"
              fill="white"
              stroke={n.color}
              strokeOpacity=".29"
            />
            <rect
              x={n.x - n.width / 2 + 14}
              y={n.y - 9}
              rx="9"
              width="39"
              height="39"
              fill={n.color}
              fillOpacity=".1"
            />
            <n.Icon
              x={n.x - n.width / 2 + 23}
              y={n.y}
              width="21"
              height="21"
              color={n.color}
            />
            <text x={n.x - n.width / 2 + 65} y={n.y + 3} className="topo-title">
              {n.title}
            </text>
            <text x={n.x - n.width / 2 + 65} y={n.y + 23} className="topo-desc">
              {n.label}
            </text>
            <text
              x={n.x + n.width / 2 - 17}
              y={n.y + 15}
              textAnchor="end"
              className="topo-count"
              fill={n.color}
            >
              {n.count}
            </text>
          </g>
        ))}
      </svg>
      <div className="topology-roles" aria-label="设备状态汇总">
        <span>设备状态</span>
        {roleCounts
          .filter(([, count]) => count > 0)
          .map(([role, count]) => (
            <Badge key={role} tone={ROLE_STYLE[role]}>
              {names.role(role)} {count} 台
            </Badge>
          ))}
      </div>
    </div>
  );
}
function NetworkLimits({project,patch}) {
  const {workload,limits,config:{model}}=project;
  const pd=usesEvents(workload);
  const networks=model.networks??[];
  const changeLimit=values=>patch({limits:{...limits,...values},analysis:undefined});
  return <div className="network-limits">
    <b>网络约束</b>
    <Field label="最大链路利用率" suffix="%" value={limits.util??100} min={0} max={100} step={0.1}
      onChange={util=>changeLimit({util})}/>
    {pd && workload.services.map((s,i)=>{
      const network=s.pipeline?.networkId||"";
      const stale=network && !networks.some(x=>x.id===network);
      return networks.length>1 || stale ? <Select key={i}
        label={(workload.services.length>1?"S"+(i+1)+" · "+s.model+" · ":"")+"KV 与集合通信使用的物理网络"}
        value={network} options={[[ "", "自动 · 最少跳数" ],...(stale?[[network,"原网络已移除"]]:[]),
          ...networks.map(n=>[n.id,n.name])]}
        onChange={networkId=>patch({analysis:undefined,workload:{...workload,
          services:workload.services.map((row,j)=>j===i?{...row,pipeline:{...row.pipeline,networkId}}:row)}})}/> : null;
    })}
    {!pd && <details><summary>网络时延与分集群约束</summary>
      <Field label="最大 P99 消息时延" suffix="ms" min={0} step={0.1} value={limits.p99}
        onChange={p99=>changeLimit({p99:p99===""?undefined:p99})}/>
      {model.clusters.map(({id,name})=><div key={id}><h4>{name}</h4>
        <div className="form-grid three">{[["pb","容量","PB"],["gbps","有效吞吐","GB/s"],["iops","完成 IOPS","IOPS"]].map(([key,label,suffix])=>
          <Field key={key} label={label} suffix={suffix} min={0} step={0.1} value={limits.clusters?.[id]?.[key]}
            onChange={v=>changeLimit({clusters:{...limits.clusters,[id]:{...limits.clusters?.[id],[key]:v===""?undefined:v}}})}/>
        )}</div></div>)}
    </details>}
  </div>;
}

function ResourcesPage({ project, patch, notify, evaluate }) {
  const [fileBusy, setFileBusy] = useState(false);
  const config = project.config;
  const scene = useTopology(config.model ? config : null);
  const graph = scene.data?.graph;
  const saving = useRef(false);

  async function adopt(model, bundle = {}, changes = []) {
    if (saving.current) throw Error("正在保存上一次修改，请稍后重试");
    saving.current = true;
    try {
      await applyModel(model, bundle, changes);
    } finally {
      saving.current = false;
    }
  }

  async function applyModel(model, bundle, changes) {
    const hasLoad =
      project.workload.services?.length ||
      project.workload.profiles?.length ||
      project.workload.matrix?.includes("\n");
    const current = project.config.model && hasLoad ? project.workload : null;
    const limits = bundle.limits ?? (current ? project.limits : { util: 100 });
    const settings = bundle.search ?? (project.config.model ? project.search : {object:{}});
    const data = await planningApi("topology", {config:{model},changes,limits,search:planningSearch(settings)});
    const next = data.config;
    const defaultServices = data.defaults;
    const workload = bundle.workload ??
      (current && clone(current)) ?? {
        mode: "service",
        duration: 60,
        seconds: 5,
        services: defaultServices,
        profiles: [],
        matrix: "时间ms,源端点,目的端点,消息MB,并发,类型,集群",
      };
    normalizeBundle(next.model,workload);
    const search = data.search;
    scene.accept(data);
    patch({
      config: next,
      workload,
      limits,
      search,
      migrationIssue: undefined,
      analysis: undefined,
    });
    notify("对象拓扑已校验并保存");
  }

  async function adoptLegacy(raw) {
    const normalized = normalizeNetworkData(raw);
    const values = normalized.config ?? normalized;
    if (!values || typeof values !== "object")
      throw Error("缺少旧版 Clos 资源配置");
    const oldWorkload = normalized.workload ?? {
      mode: "service",
      seconds: 5,
      duration: 60,
      profiles: [],
      matrix: "",
      services: [serviceProfile("D01"), serviceProfile("D02")].map((item) => ({
        ...item,
        instances: 1,
      })),
    };
    const converted = await planningApi("migrate",{
      config: values,
      display: normalized.display ?? DEFAULT_DISPLAY,
      workload: oldWorkload,
      limits: normalized.limits ?? { util: 100 },
      search: normalized.search ?? {
        objective: "resources",
        enabled: {
          reuse: false,
          newNodes: false,
          newLeaves: false,
          uplinks: false,
          distributions: false,
        },
      },
    });
    await adopt(converted.config.model, converted);
  }

  async function importFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setFileBusy(true);
    try {
      if (/\.xlsx?$/i.test(file.name)) {
        const xlsx = await import("xlsx");
        const book = xlsx.read(await file.arrayBuffer(), { type: "array" });
        const sheets = Object.fromEntries(book.SheetNames.map(name =>
          [name, xlsx.utils.sheet_to_json(book.Sheets[name])]));
        const firstRows = xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], {
          header: 1, blankrows: false,
        });
        const parsed = await planningApi("workbook",{sheets,firstRows});
        if (parsed.config.model) await adopt(parsed.config.model);
        else await adoptLegacy(parsed);
      } else {
        const raw = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
        const explicit =
          raw.model ??
          raw.config?.model ??
          (raw.version && raw.devices ? raw : null);
        if (explicit) await adopt(explicit, raw);
        else await adoptLegacy(raw);
      }
    } catch (error) {
      notify("导入失败：" + error.message, "error");
    } finally {
      setFileBusy(false);
    }
  }
  if (graph)
    return (
      <ObjectResources
        constraints={<NetworkLimits project={project} patch={patch}/>}
        project={project}
        graph={graph}
        scene={scene.data}
        adopt={adopt}
        patch={patch}
        notify={notify}
        download={download}
        importFile={importFile}
        fileBusy={fileBusy}
        evaluate={evaluate}
      />
    );
  return (
    <Panel
      title={scene.loading ? "正在加载拓扑…" : "拓扑待导入"}
      sub={scene.error ?? project.migrationIssue ?? "请导入有效的设备、端口及链路配置。"}
    >
      <div className="panel-body actions">
        <label className="btn">
          <ImportIcon size={16} aria-hidden="true" />
          批量导入
          <input
            type="file"
            accept=".json,.xlsx,.xls"
            onChange={importFile}
            hidden
          />
        </label>
        <Btn
          icon={ExportIcon}
          onClick={() =>
            download(
              "原始配置.json",
              JSON.stringify(
                {
                  config,
                  workload: project.workload,
                  limits: project.limits,
                  search: project.search,
                  display: project.display,
                },
                null,
                2,
              ),
              "application/json",
            )
          }
        >
          导出原始配置
        </Btn>
      </div>
    </Panel>
  );
}

const objectiveNames = {
  resources: "最少资源占用",
  throughput: "最大化有效吞吐",
  margin: "最大化 SLO 余量",
};
const candidateInput = (row, analysis) => ({
  config: row.config ?? analysis.input.config,
  changes: row.config ? [] : row.changes?.map(({collection,id,field,value})=>({collection,id,field,value})),
});
const objectChangeValue = (field, value) =>
  field==="ratio" ? (value==null?"分侧配置":value+":1") :
  field==="lengthKm" ? value+" km" :
  field === "current"
    ? String(value)
    : field === "gbps"
      ? value + " Gbps"
      : value
        ? "启用"
        : "停用";
const describeChange = (change) =>
  (change.name ?? change.id) +
  " · " +
  objectChangeValue(change.field, change.current) +
  " → " +
  objectChangeValue(change.field, change.value);

function EvaluationPlans({
  project,
  view,
  selectedFaults,
  inspect,
  task,
  analysis,
  savePlan,
  verify,
  notify,
}) {
  const names = useProjectNames();
  const [filter, setFilter] = useState("全部候选");
  const [picked, setPicked] = useState(null);
  const data = analysis?.result;
  const stale =
    analysis &&
    (!same(withoutFaults(analysis.input), snapshot(project)) ||
      !same(analysis.search, project.search) ||
      !same(faultsOf(analysis.input), selectedFaults));
  const rec = data?.rows.find((r) => r.id === data.recommended);
  const objectMode = Boolean((analysis?.input.config ?? project.config).model);
  const candidate = picked?.legal && analysis ? candidateInput(picked, analysis) : null;
  const preview = useTopology(candidate?.config, undefined, candidate?.changes);
  const baseConfig = analysis?.input.config ?? project.config;
  const original = useTopology(data && (!data.baseResources || !objectMode) ? baseConfig : null);
  const usageText = (usage) => resourceUsageLabels(usage).join(" · ") || "—";
  const baseUsage = data?.baseResources ?? original.data?.resources;
  const historyBaseline = project.history.find(
    (h) =>
      !h.plan &&
      !h.fault &&
      same(h.input, analysis?.input ?? snapshot(project)),
  );
  const baseline =
    historyBaseline ?? (data?.baseline ? { summary: data.baseline } : null);
  const serviceMode =
    (analysis?.input.workload ?? project.workload).mode === "service";
  const dimensionName = (dimension) =>
    dimension.inventory
      ? names.role("assigned") + "存储 Leaf 数"
      : dimension.label;
  const candidateValue = (dimension, cfg) =>
    (dimension.field === "uplinks"
      ? uplinkCountLabel(cfg)
      : String(cfg[dimension.field])) +
    (dimension.unit ? " " + dimension.unit : "");
  const compareThroughput = (result) =>
    result
      ? serviceMode
        ? format(result.service?.throughput) + " 请求/s"
        : format(
            objectMode ? result.throughput : result.domains.D02.throughput,
          ) + " GB/s"
      : "—";
  const compareLatency = (result) =>
    result
      ? format(serviceMode ? result.service?.p99 : result.p99, 2) + " ms"
      : "—";
  const candidates = new Map(data?.rows.map(row=>[row.id,row]));
  const ordered = data?.order?.map(id=>candidates.get(id)) ?? data?.rows ?? [];
  const rows = ordered.filter(r =>
    filter === "全部候选" || (filter === "可行方案" && r.pass) || (filter === "Pareto 方案" && r.pareto));
  async function exportPlan(p) {
    const {graph,resources} = await planningApi("topology",{config:p.config});
    const recent = project.history.find(
      (h) => !h.fault && h.plan === p.id && same(h.input, p.input),
    );
    const measured = recent?.summary ?? p.result;
    const report = [
      "# " + project.name + " · " + p.name,
      "",
      "场景：" + project.kind,
      "",
      "## 改造建议",
      "",
      ...resultDeployments(measured).map((label) => "- " + label),
      ...(p.config.model
        ? p.changes?.length
          ? p.changes.map((change) => "- " + describeChange(change))
          : ["- 保留基线拓扑。"]
        : [
            ...(p.config.reuseLeaves
              ? [
                  "- " +
                    names.domain("D02") +
                    " " +
                    names.role("assigned") +
                    " " +
                    p.config.reuseLeaves +
                    " 台存储 Leaf。",
                ]
              : []),
            "- " +
              names.domain("D02") +
              " 新增 " +
              p.config.newLeaves +
              " 台存储 Leaf。",
            "- " +
              names.domain("D02") +
              " 新购 " +
              p.config.newNodes +
              " 台存储节点，新增 " +
              format(p.config.newNodes * p.config.nodePB, 2) +
              " PB。",
            "- 每 Leaf " +
              uplinkCountLabel(p.config) +
              " × " +
              p.config.uplinkGbps +
              "G 上联，采用" +
              p.config.distribution +
              "分布。",
          ]),
      "",
      "## 资源占用",
      "",
      ...resourceUsageLabels(resources, true).map((label) => "- " + label),
      "",
      ...(measured.coreRatios??[]).map(r=>"- "+r.id+" 下联 / Core 上联 "+r.down+" / "+r.up+" Gbps，"+(r.ratio?r.ratio+":1":"无可用上联")),
      ...["ttft","tpot","e2e"].flatMap(k=>{
        const a=measured.attribution?.[k];
        return a?["- P99 "+k.toUpperCase()+" "+format(a.total,4)+" ms，最大耗时项 "+costLabels[a.largest]+" "+format(a.parts[a.largest],4)+" ms"]:[];
      }),
      "## 性能检查",
      "",
      ...measured.checks.map(
        (c) =>
          "- " +
          names.label(c.label) +
          "：" +
          c.value +
          " " +
          c.unit +
          "，目标 " +
          c.limit +
          " " +
          c.unit +
          "，" +
          (c.pass ? "通过" : "未通过"),
      ),
      ...(p.faultResults?.length
        ? [
            "",
            "## 逐项故障校核",
            ...p.faultResults.flatMap(({ target, status, summary, reason }) => [
              "- " +
                (target.label ?? target.id) +
                " · " +
                faultStatus[status] +
                (reason ? " · " + reason : ""),
              ...(summary?.coreRatios??[]).map(r=>"  - "+r.id+" "+(r.ratio?r.ratio+":1":"不可达")+"，下联 / 上联 "+r.down+" / "+r.up+" Gbps"),
              ...(summary?.checks.map(
                (check) =>
                  "  - " +
                  names.label(check.label) +
                  " " +
                  format(check.value, 3) +
                  " " +
                  check.unit +
                  "（目标 " +
                  (check.max ? "≤" : "≥") +
                  check.limit +
                  "，" +
                  (check.pass ? "通过" : "未通过") +
                  "）",
              ) ?? []),
            ]),
          ]
        : []),
      ...(p.fault
        ? [
            "",
            "## 交换机故障校验",
            "",
            ...p.fault.checks.map(
              (c) =>
                "- " +
                names.label(c.label) +
                "：" +
                c.value +
                " " +
                c.unit +
                "，" +
                (c.pass ? "通过" : "未通过"),
            ),
          ]
        : []),
      "",
      "## 链路配置清单",
      "",
      ...graph.links
        .filter((l) => l.ports)
        .map(
          (l) =>
            "- " +
            (l.aPort ?? l.a) +
            " ↔ " +
            (l.bPort ?? l.b) +
            "：" +
            l.ports +
            " 端口，" +
            l.gbps +
            " Gbps，"+(l.lengthKm??0)+" km，"+(l.down?"停用":"启用"),
        ),
    ].join("\n");
    download(p.name + "-评估报告.md", report);
  }
  return (
    <>
      {view === "results" ? (
        <>
          <div>
            <Panel
              title="候选评估"
              sub={
                data
                  ? objectiveNames[analysis.objective] +
                    (analysis.cachedBaseline ? " · 已复用基线结果" : "")
                  : "基线与候选使用同一份负载及约束"
              }
              icon={Target}
            >
              {task?.type === "search" && (
                <div className="progress-block">
                  <div>
                    <span>正在评价候选组合</span>
                    <b>
                      {task.progress?.done ?? 0} / {task.progress?.total ?? "…"}
                    </b>
                  </div>
                  <progress
                    max={task.progress?.total ?? 1}
                    value={task.progress?.done ?? 0}
                  />
                </div>
              )}
              {rec ? (
                <div className="recommend">
                  <div>
                    <Badge tone="teal">推荐 · {rec.id}</Badge>
                    <p>{usageText(rec.resources)}</p>
                  </div>
                  {objectMode ? (
                    <p>
                      {rec.changes.length
                        ? rec.changes.map(describeChange).join("；")
                        : "保留基线拓扑"}
                      {resultDeployments(rec.result).map((label) => (
                        <Fragment key={label}><br />{label}</Fragment>
                      ))}
                    </p>
                  ) : (
                    <p>
                      {rec.config.reuseLeaves > 0 &&
                        names.role("assigned") +
                          " " +
                          rec.config.reuseLeaves +
                          " 台 Leaf · "}
                      新购 {rec.config.newNodes} 台存储 · 每 Leaf{" "}
                      {uplinkCountLabel(rec.config)} × {rec.config.uplinkGbps}G
                      · {rec.config.distribution}分布
                    </p>
                  )}
                  <div className="actions">
                    <Btn icon={Network} onClick={() => setPicked(rec)}>
                      配置与对比
                    </Btn>
                    <Btn
                      icon={Check}
                      onClick={async () => {
                        if (!await savePlan(rec, analysis)) return;
                        notify("推荐方案已保存");
                      }}
                    >
                      保存方案
                    </Btn>
                    <Btn
                      icon={Play}
                      primary
                      disabled={!!task}
                      onClick={() => inspect(rec, analysis)}
                    >
                      查看推荐诊断
                    </Btn>
                  </div>
                </div>
              ) : data ? (
                <Empty
                  icon={TriangleAlert}
                  title="无可行方案"
                  detail={
                    Object.values(data.capacityGap).every((gap) => gap == null)
                      ? "所有组合均未通过拓扑和端口校验。请查看候选拒绝原因。"
                      : Object.entries(data.capacityGap)
                          .filter(([, gap]) => gap > 0)
                          .map(
                            ([id, gap]) =>
                              names.domain(id) + " 容量缺口 " + gap + " PB",
                          )
                          .join("，") ||
                        "检查候选详情中的性能、连通性或故障约束。"
                  }
                />
              ) : (
                <Empty
                  icon={Target}
                  title="等待搜索候选方案"
                  detail="搜索先校验容量和物理端口，再进行流级仿真。"
                />
              )}
            </Panel>
          </div>
          {stale && (
            <div className="notice">
              <TriangleAlert size={16} />{" "}
              项目输入或搜索范围已变化，表格展示上次搜索快照。
            </div>
          )}
          {data && (
            <Panel
              title="候选方案对比"
              sub={`共 ${data.total} 个组合 · ${data.filtered} 个在仿真前筛除或无法运行 · ${data.feasible} 个通过`}
              action={
                <div className="segmented">
                  {["全部候选", "可行方案", "Pareto 方案"].map((t) => (
                    <button
                      key={t}
                      className={filter === t ? "selected" : ""}
                      onClick={() => setFilter(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              }
            >
              {rows.length ? (
                <div className="table-wrap candidates">
                  <table>
                    <thead>
                      <tr>
                        {[
                          "方案",
                          ...(objectMode
                            ? ["配置变更"]
                            : [
                                "沿用 Leaf",
                                "新购存储节点",
                                "新增存储 Leaf",
                                "上联",
                                "分布",
                              ]),
                          "资源占用",
                          serviceMode
                            ? "总达标吞吐"
                            : objectMode
                              ? "总有效吞吐"
                              : names.domain("D02") + " 吞吐",
                          serviceMode ? "最差服务 P99 首 token" : "P99",
                          "校验",
                        ].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="baseline-row">
                        <td>
                          <b>项目基线</b>
                        </td>
                        {objectMode ? (
                          <td>{resultDeployments(baseline?.summary).join("；") || "已导入基线"}</td>
                        ) : (
                          <>
                            <td>{analysis.input.config.reuseLeaves} 台</td>
                            <td>{analysis.input.config.newNodes} 台</td>
                            <td>{analysis.input.config.newLeaves} 台</td>
                            <td>
                              {uplinkCountLabel(analysis.input.config)} ×{" "}
                              {analysis.input.config.uplinkGbps}G
                            </td>
                            <td>{analysis.input.config.distribution}</td>
                          </>
                        )}
                        <td>{usageText(baseUsage)}</td>
                        <td>{compareThroughput(baseline?.summary)}</td>
                        <td>{compareLatency(baseline?.summary)}</td>
                        <td>
                          {baseline ? (
                            <Status
                              pass={
                                baseline.summary.pass &&
                                (data.baselineFault?.pass ?? true) &&
                                (data.baselineFaultResults ?? []).every(
                                  ({ status }) => status === "passed",
                                )
                              }
                            />
                          ) : (
                            <Badge tone="gray">待仿真</Badge>
                          )}
                        </td>
                      </tr>
                      {rows.map((r) => (
                        <tr key={r.id} className={r === rec ? "highlight" : ""}>
                          <td>
                            <button
                              className="text-button"
                              onClick={() => setPicked(r)}
                            >
                              {r.id} <ChevronRight size={13} />
                            </button>
                            {r.pareto && <Badge tone="teal">Pareto</Badge>}
                          </td>
                          {objectMode ? (
                            <td className="object-changes">
                              {r.changes.length
                                ? r.changes.map(describeChange).join("；")
                                : "保留基线"}
                              {!!r.result?.coreRatios?.length && <div className="muted">{r.result.coreRatios.map(x=>x.id+" "+x.up+"G").join(" · ")}</div>}
                              {r.result?.attribution?.ttft && <div className="muted">首 token 主耗时 · {costLabels[r.result.attribution.ttft.largest]}</div>}
                              {resultDeployments(r.result).map((label) => (
                                <Fragment key={label}><br />{label}</Fragment>
                              ))}
                            </td>
                          ) : (
                            <>
                              <td>{r.config.reuseLeaves} 台</td>
                              <td>{r.config.newNodes} 台</td>
                              <td>{r.config.newLeaves} 台</td>
                              <td>
                                {uplinkCountLabel(r.config)} ×{" "}
                                {r.config.uplinkGbps}G
                              </td>
                              <td>{r.config.distribution}</td>
                            </>
                          )}
                          <td>{usageText(r.resources)}</td>
                          <td>{compareThroughput(r.result)}</td>
                          <td>{compareLatency(r.result)}</td>
                          <td>
                            <Status pass={!!r.pass}>
                              {r.pass
                                ? "通过"
                                : r.issues.length
                                  ? "已筛除"
                                  : "未达标"}
                            </Status>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty
                  title="没有符合此筛选条件的方案"
                  detail="切换到全部候选查看失败原因。"
                />
              )}
            </Panel>
          )}
        </>
      ) : (
        <Panel title="已保存方案" sub="方案保存设备配置、搜索时的负载与约束。">
          <div className="panel-body">
            {project.plans.length ? (
              project.plans.map((p) => (
                <div className="asset-row" key={p.id}>
                  <div className="module-icon">
                    <GitFork size={18} />
                  </div>
                  <div>
                    <strong>{p.name}</strong>
                    <p>
                      {usageText(p.resources)} · {stamp(p.time)} ·{" "}
                      {p.config.model
                        ? "对象拓扑"
                        : p.config.distribution + "分布"}
                    </p>
                  </div>
                  <div className="actions">
                    <Btn
                      icon={Play}
                      disabled={!!task}
                      onClick={() => verify(p)}
                    >
                      仿真复核
                    </Btn>
                    <Btn
                      icon={ExportIcon}
                      onClick={() =>
                        download(
                          p.name + ".json",
                          JSON.stringify(p, null, 2),
                          "application/json",
                        )
                      }
                    >
                      方案 JSON
                    </Btn>
                    <Btn
                      icon={ExportIcon}
                      onClick={async () => {
                        let g;
                        try { g = (await planningApi("topology",{config:p.config})).graph; }
                        catch (e) { notify(e.message,"error"); return; }
                        download(
                          p.name + "-配置清单.csv",
                          csv([
                            [
                              "对象",
                              "编号 / 源",
                              "网络域 / 目标",
                              "类型",
                              "角色",
                              "端口数",
                              "链路 Gbps", "线长 km", "传播 μs", "启用状态",
                            ],
                            ...g.devices.map((d) => [
                              "设备",
                              d.id,
                              names.domain(d.plane),
                              d.modelName
                                ? d.type + " · " + d.modelName
                                : d.type,
                              names.role(d.state ?? d.role),
                              d.ports,
                              "", "", "", d.enabled===false?"停用":"启用",
                            ]),
                            ...g.links
                              .filter((l) => l.ports)
                              .map((l) => [
                                "链路",
                                l.aPort ?? l.a,
                                l.bPort ?? l.b,
                                l.type,
                                "",
                                l.ports,
                                l.gbps, l.lengthKm??0, l.propagationUs, l.down?"停用":"启用",
                              ]),
                          ]),
                          "text/csv",
                        );
                      }}
                    >
                      配置清单
                    </Btn>
                    <Btn primary icon={ExportIcon} onClick={() => exportPlan(p).catch(e=>notify(e.message,"error"))}>
                      评估报告
                    </Btn>
                  </div>
                </div>
              ))
            ) : (
              <Empty
                icon={GitFork}
                title="尚无方案版本"
                detail="完成寻优后，在推荐方案或候选详情中保存一个版本。"
              />
            )}
          </div>
        </Panel>
      )}
      {picked && (
        <Modal title={picked.id + " · 方案详情"} close={() => setPicked(null)}>
          <div className="modal-body">
            <div className="actions">
              <Status pass={!!picked.pass} />
              <Badge>{usageText(picked.resources ?? preview.data?.resources)}</Badge>
            </div>
            {objectMode ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>对象</th>
                      <th>参数</th>
                      <th>基线</th>
                      <th>候选</th>
                    </tr>
                  </thead>
                  <tbody>
                    {picked.changes.map((change) => (
                      <tr
                        key={
                          change.collection +
                          "/" +
                          change.id +
                          "/" +
                          change.field
                        }
                      >
                        <td>{change.name ?? change.id}</td>
                        <td>
                          {change.field === "ratio" ? "Core 收敛比" : change.field === "lengthKm" ? "线缆长度" : change.field === "current"
                            ? "批量规则"
                            : change.field === "gbps"
                              ? "链路速率"
                              : "启用状态"}
                        </td>
                        <td>
                          {objectChangeValue(change.field, change.current)}
                        </td>
                        <td>{objectChangeValue(change.field, change.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!picked.changes.length && <p>此候选沿用基线配置。</p>}
              </div>
            ) : (
              <>
                <p>
                  {picked.config.reuseLeaves > 0 &&
                    names.role("assigned") +
                      " " +
                      picked.config.reuseLeaves +
                      " 台 Leaf，"}
                  新增 {picked.config.newLeaves} 台 Leaf，新购{" "}
                  {picked.config.newNodes} 台存储节点，采用{" "}
                  {uplinkCountLabel(picked.config)} × {picked.config.uplinkGbps}
                  G 上联。
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>网络维度</th>
                        <th>基线值</th>
                        <th>候选值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(original.data?.dimensions ?? []).filter(
                        (dimension) =>
                          picked.config[dimension.field] !==
                          analysis.input.config[dimension.field],
                      ).map((dimension) => (
                        <tr key={dimension.key}>
                          <td>{dimensionName(dimension)}</td>
                          <td>
                            {candidateValue(dimension, analysis.input.config)}
                          </td>
                          <td>
                            <b>{candidateValue(dimension, picked.config)}</b>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {picked.issues.map((x) => (
              <div className="notice" key={x}>
                <TriangleAlert size={15} />
                {names.label(x)}
              </div>
            ))}
            {picked.result && (
              <>
                <div className="mini-topology">
                  {!preview.data ? (preview.error ?? "正在加载拓扑…") : objectMode ? (
                    <ObjectGraphView graph={preview.data.graph} />
                  ) : (
                    <TopologyView
                      graph={preview.data.graph}
                      capacities={preview.data.graph.capacities}
                      domain="D02"
                    />
                  )}
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>指标</th>
                        <th>基线</th>
                        <th>正常</th>
                        {picked.fault && <th>故障</th>}
                        <th>目标</th>
                      </tr>
                    </thead>
                    <tbody>
                      {picked.result.checks.map((c) => (
                        <tr key={c.key}>
                          <td>{names.label(c.label)}</td>
                          <td>
                            {baseline
                              ? format(
                                  baseline.summary.checks.find(
                                    (check) => check.key === c.key,
                                  )?.value,
                                  3,
                                )
                              : "—"}
                          </td>
                          <td>
                            <Status pass={c.pass}>{format(c.value, 3)}</Status>
                          </td>
                          {picked.fault && (
                            <td>
                              <Status
                                pass={
                                  picked.fault.checks.find(
                                    (check) => check.key === c.key,
                                  )?.pass
                                }
                              >
                                {format(
                                  picked.fault.checks.find(
                                    (check) => check.key === c.key,
                                  )?.value,
                                  3,
                                )}
                              </Status>
                            </td>
                          )}
                          <td>
                            {c.limit} {c.unit}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <FaultResults
                  results={picked.faultResults}
                  normal={picked.result}
                />
                <div className="actions end">
                  <Btn
                    icon={Check}
                    onClick={async () => {
                      if (!await savePlan(picked, analysis)) return;
                      notify("候选方案已保存");
                    }}
                  >
                    保存方案
                  </Btn>
                  <Btn
                    primary
                    icon={Play}
                    disabled={!!task}
                    onClick={() => {
                      setPicked(null);
                      inspect(picked, analysis);
                    }}
                  >
                    查看候选诊断
                  </Btn>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
function App() {
  const [db, setDb] = useState(load);
  const pageFromHash = () =>
    location.hash === "#planning" ? "simulation" : location.hash.slice(1);
  const [page, setPage] = useState(() =>
    MODULES.some((m) => m[0] === pageFromHash()) ? pageFromHash() : "projects",
  );
  const [task, setTask] = useState(null);
  const [result, setResult] = useState(null);
  const [details, setDetails] = useState(null);
  const [plan, setPlan] = useState("");
  const [previewPlan, setPreviewPlan] = useState(null);
  const [workbenchTab, setWorkbenchTab] = useState("results");
  const [selectedFaults, setSelectedFaults] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState(null);
  const [menu, setMenu] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("通用网络规划");
  const [stage, setStage] = useState(DEFAULT_PROJECT_STAGE);
  const [starter, setStarter] = useState("clos");
  const [clusterCount, setClusterCount] = useState(1);
  const [closSettings, setClosSettings] = useState({
    spines: 2,
    computeLeaves: 2,
    storageLeaves: 2,
    uplinks: 2,
    uplinkGbps: 100,
    accessGbps: 100,
  });
  const request = useRef(null);
  const notified = useRef(null);
  const p = db.projects.find((x) => x.id === db.active) ?? db.projects[0];
  const currentPlan =
    previewPlan?.id === plan ? previewPlan : p.plans.find((x) => x.id === plan);
  function selectPlan(id) {
    const selected =
      previewPlan?.id === id
        ? previewPlan
        : p.plans.find((item) => item.id === id);
    setPlan(id);
    setSelectedFaults(faultsOf(selected?.input));
  }
  const notify = (message, type = "ok") => {
    clearTimeout(notified.current);
    setToast({ message, type });
    notified.current = setTimeout(() => setToast(null), 4600);
  };
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(db));
    } catch {
      setToast({
        message: "浏览器存储已满，当前修改仅保留在本次会话。",
        type: "error",
      });
    }
  }, [db]);
  useEffect(() => {
    const sync = () => {
      const slug = pageFromHash();
      if (MODULES.some((m) => m[0] === slug)) setPage(slug);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const changePage = (slug) => {
    setPage(slug);
    location.hash = slug;
    setMenu(false);
    window.scrollTo(0, 0);
  };
  const patchFor = (id, values) =>
    setDb((prev) => ({
      ...prev,
      projects: prev.projects.map((item) =>
        item.id === id
          ? {
              ...item,
              ...(typeof values === "function" ? values(item) : values),
            }
          : item,
      ),
    }));
  const patch = (values) => patchFor(p.id, values);
  useEffect(() => {
    if (p.config.model) return;
    const controller = new AbortController();
    const {config, display, workload, limits, search} = p;
    planningApi("migrate", {config,display,workload,limits,search}, {signal:controller.signal})
      .then(data => {
        if (!controller.signal.aborted) patch({...data,analysis:undefined,migrationIssue:undefined});
      })
      .catch(e => {
        if (!controller.signal.aborted) patch({migrationIssue:e.message});
      });
    return () => controller.abort();
  }, [p.id,p.config]);
  function abort() {
    request.current?.abort();
    request.current = null;
    setTask(null);
  }
  function open(id, destination = "simulation") {
    abort();
    setDb((prev) => ({ ...prev, active: id }));
    setResult(null);
    setPlan("");
    setPreviewPlan(null);
    setWorkbenchTab("results");
    setSelectedFaults([]);
    setDialog(null);
    changePage(destination);
  }
  function launch(type, input, options = {}) {
    if (request.current) return;
    const proc = new AbortController();
    request.current = proc;
    setTask({ type });
    const time = Date.now();
    const stop = () => {
      request.current = null;
      setTask(null);
    };
    const complete = (data) => {
      if (request.current !== proc) return;
      stop();
      const searchRun = type === "search";
      const { baselineDetail, ...analysisResult } = searchRun
        ? data.result
        : {};
      const metrics = searchRun
        ? (baselineDetail ?? analysisResult.baseline)
        : data.result;
      const faultResults =
        (searchRun ? analysisResult.baselineFaultResults : data.faultResults) ??
        options.faultResults ??
        [];
      const entry = metrics && {
        id: options.entry?.id ?? uuid(),
        time: options.entry?.time ?? time,
        input,
        fault: options.fault ?? false,
        plan: options.plan ?? "",
        label: options.label ?? "项目基线",
        summary: summary(metrics),
        faultResults,
      };
      setResult((previous) => {
        if (!entry) return null;
        const full = Array.isArray(metrics.links)
          ? metrics
          : previous &&
              !previous.partial &&
              !entry.fault &&
              !previous.fault &&
              same(withoutFaults(previous.input), withoutFaults(input))
            ? previous.result
            : null;
        return { ...entry, result: full ?? metrics, partial: !full };
      });
      if (
        searchRun ||
        (entry && !options.entry && !options.preview && !options.skipHistory)
      ) {
        patchFor(p.id, (previous) => ({
          ...(searchRun
            ? {
                analysis: {
                  time,
                  input,
                  search: options.search,
                  objective: options.search.objective,
                  result: analysisResult,
                },
              }
            : {}),
          ...(entry &&
          (input.workload.mode==="service" || !previous.history.some(
            (item) =>
              item.plan === entry.plan &&
              !item.fault &&
              !entry.fault &&
              same(item.input, entry.input),
          ))
            ? { history: [entry, ...previous.history].slice(0, 40) }
            : {}),
        }));
      }
      if (options.scroll)
        requestAnimationFrame(() =>
          document
            .getElementById("evaluation-diagnostics")
            ?.scrollIntoView({ block: "start", behavior: "smooth" }),
        );
      if (!options.quiet) {
        const pass =
          metrics?.pass &&
          faultResults.every(({ status }) => status === "passed");
        notify(
          searchRun
            ? "评估完成 · " +
                (analysisResult.recommended
                  ? analysisResult.feasible + " 个可行方案"
                  : "无可行方案")
            : "评估完成 · " + (pass ? "全部约束通过" : "存在未达标或不适用项"),
        );
      }
    };
    const searching = type === "search";
    planningApi(searching ? "optimize" : "simulate", {
      ...input,
      fault: options.fault || null,
      faults: options.detailOnly || options.fault ? [] : faultsOf(input),
      search: options.search,
      detail: true,
    }, {
      signal: proc.signal,
      onProgress: searching ? progress => {
        if (request.current === proc) setTask({ type, progress });
      } : undefined,
    }).then(response => complete(searching ? {result: response} :
      options.detailOnly ? {...response, faultResults:options.faultResults} : response))
      .catch(error => {
        if (proc.signal.aborted || request.current !== proc) return;
        stop();
        notify(error.message, "error");
      });
  }
  function run(over) {
    const selected = over?.plan ?? currentPlan;
    const input = clone(over?.entry?.input ?? over?.input ?? selected?.input ?? snapshot(p));
    const selectedFault = over?.entry?.fault ?? over?.fault ?? false;
    launch("simulate", input, {
      ...over,
      fault: selectedFault,
      plan: over?.entry?.plan ?? selected?.id ?? "",
      label: over?.entry?.label ?? selected?.name ?? "项目基线",
      preview: selected?.preview,
    });
  }
  function evaluate() {
    if (request.current) return;
    if (!currentPlan && !p.config.model && !p.migrationIssue) {
      notify("正在迁移旧版拓扑，请稍后运行");
      return;
    }
    if (!currentPlan && p.migrationIssue) {
      notify("请先在资源页导入可用的对象拓扑", "error");
      changePage("resources");
      return;
    }
    setWorkbenchTab("results");
    const base = clone(withoutFaults(currentPlan?.input ?? snapshot(p)));
    const input = selectedFaults.length
      ? { ...base, faults: clone(selectedFaults) }
      : base;
    if (currentPlan || !selectedDimensions(p.search).length) {
      run({ input });
    } else {
      launch("search", input, {search: clone(p.search)});
    }
  }

  async function inspect(row, analysis) {
    if (request.current) return;
    const proc = new AbortController();
    request.current = proc;
    setTask({type:"simulate"});
    let config;
    try {
      ({config} = await planningApi("topology",candidateInput(row,analysis),{signal:proc.signal}));
      if (proc.signal.aborted) return;
    } catch (e) {
      if (!proc.signal.aborted) notify(e.message,"error");
      return;
    } finally {
      if (request.current === proc) {
        request.current = null;
        setTask(null);
      }
    }
    const candidate = {
      id: "preview-" + analysis.time + "-" + row.id,
      name: row.id,
      preview: true,
      input: { ...analysis.input, config },
    };
    setPreviewPlan(candidate);
    setPlan(candidate.id);
    setSelectedFaults(faultsOf(candidate.input));
    setWorkbenchTab("results");
    run({
      plan: candidate,
      scroll: true,
    });
  }

  function baselineDetails() {
    const input = result?.partial ? result.input : p.analysis?.input;
    if (!input) return;
    const requested = result?.partial
      ? result
      : {
          plan: "",
          label: "项目基线",
          fault: false,
          faultResults: p.analysis?.result.baselineFaultResults,
        };
    setPlan(requested.plan);
    setSelectedFaults(faultsOf(input));
    run({
      input,
      fault: requested.fault,
      plan: {
        id: requested.plan,
        name: requested.label,
        preview: currentPlan?.preview,
      },
      detailOnly: true,
      faultResults: requested.faultResults,
      skipHistory: true,
      scroll: true,
    });
  }
  async function addProject() {
    if (!name.trim()) return;
    const id = uuid();
    let generated;
    try {
      generated = templates[starter] ? fromTemplate(starter) : starter === CROSS_CLUSTER_PRESET
        ? crossClusterProject()
        : await planningApi("template",{start:starter,clusterCount,settings:closSettings});
      if (templates[starter] || starter === CROSS_CLUSTER_PRESET)
        await planningApi("topology",{config:generated.config});
    } catch (error) {
      notify(error.message, "error");
      return;
    }
    const item = {
      ...generated,
      id,
      name: name.trim(),
      kind,
      stage,
      history: [],
      plans: [],
      display: clone(DEFAULT_DISPLAY),
      description:
        generated.description ?? (starter === "clos"
          ? "由 Clos 参数生成的对象拓扑，可按分组或逐设备编辑。"
          : "使用统一对象拓扑，可导入现网或逐项建模。"),
    };
    abort();
    setDb((prev) => ({ active: id, projects: [item, ...prev.projects] }));
    setResult(null);
    setPlan("");
    setPreviewPlan(null);
    setWorkbenchTab("results");
    setSelectedFaults([]);
    setDialog(null);
    changePage("resources");
    notify("项目已创建");
  }
  function duplicate(source) {
    const id = uuid();
    const item = { ...clone(source), id, name: source.name + "（副本）" };
    setDb((prev) => ({ ...prev, projects: [...prev.projects, item] }));
    notify("项目已复制，含已有配置及任务快照");
  }
  async function savePlan(row, analysis) {
    const id = "plan-" + analysis.time + "-" + row.id;
    const existing = p.plans.find((x) => x.id === id);
    if (existing) return existing;
    let scene;
    try { scene = await planningApi("topology",candidateInput(row,analysis)); }
    catch (e) { notify(e.message,"error"); return; }
    const {config} = scene;
    const item = {
      id,
      name:
        row.id +
        " · " +
        (config.model ? "拓扑方案" : config.distribution + "接入"),
      time: Date.now(),
      config,
      input: { ...analysis.input, config },
      ...(row.changes ? { changes: row.changes } : {}),
      result: row.result,
      fault: row.fault,
      faultResults: row.faultResults,
      resources: row.resources ?? scene.resources,
    };
    patchFor(p.id, (prev) => ({ plans: [item, ...prev.plans] }));
    return item;
  }
  function verify(item) {
    setPlan(item.id);
    setSelectedFaults(faultsOf(item.input));
    setWorkbenchTab("results");
    run({
      plan: item,
      scroll: true,
    });
  }
  const current = MODULES.find((m) => m[0] === page);
  return (
    <div className="app-shell">
      <aside className={"sidebar " + (menu ? "open" : "")}>
        <div className="brand">
          <div className="brand-icon">
            <Layers3 size={24} />
          </div>
          <div>
            <strong>智算网络规划</strong>

          </div>
        </div>
        <div className="side-main">
          <div className="side-label">当前项目</div>
          <button className="workspace" onClick={() => setDialog("switch")}>
            <div className="workspace-icon">
              <Database size={17} />
            </div>
            <div>
              <strong>{p.name}</strong>
              <small>{p.kind}</small>
            </div>
            <ChevronDown size={15} />
          </button>

          <nav>
            {MODULES.map(([key, label, Icon, num]) => (
              <button
                key={key}
                className={"nav-item " + (page === key ? "active" : "")}
                onClick={() => changePage(key)}
              >
                <Icon size={18} />
                <span>{label}</span>

              </button>
            ))}
          </nav>
        </div>
        <div className="side-bottom">
          <button className="side-help" onClick={() => setDialog("help")}>
            <CircleHelp size={17} /> 平台说明 <ArrowUpRight size={13} />
          </button>
          <div className="version">
            <span className="dot green" /> 本地工作区
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="icon-btn mobile-menu"
              aria-label="打开菜单"
              onClick={() => setMenu(!menu)}
            >
              <LayoutGrid size={19} />
            </button>
            <button onClick={() => changePage("projects")}>工作台</button>
            <ChevronRight size={14} />
            <strong>{current?.[1]}</strong>
          </div>
          <div className="top-actions">
            {task && (
              <button
                className="text-button"
                onClick={() => {
                  abort();
                  notify("计算已取消");
                }}
              >
                取消计算
              </button>
            )}
            <span className="engine-pill">
              <span className={"dot " + (task ? "pulse" : "green")} />
              {task ? "引擎运行中" : p.workload.mode === "service" ? "理论估时" : "流级引擎就绪"}
            </span>

          </div>
        </header>
        <DisplayContext.Provider
          value={
            p.config.model
              ? {
                  assigned: p.display?.assigned ?? "沿用",
                  domains: Object.fromEntries(
                    p.config.model.clusters.map(({ id, name }) => [id, name]),
                  ),
                }
              : (p.display ?? DEFAULT_DISPLAY)
          }
        >
          <main className="content" key={p.id + "-" + page}>
            {page === "compare" && <CompareRuns projects={db.projects} go={changePage} />}
            {page === "projects" && (
              <ProjectPage
                projects={db.projects}
                active={p.id}
                open={open}
                create={(initialStage = DEFAULT_PROJECT_STAGE) => {
                  setName("");
                  setKind("通用网络规划");
                  setStage(initialStage);
                  setStarter("clos");
                  setClusterCount(1);
                  setClosSettings({
                    spines: 2,
                    computeLeaves: 2,
                    storageLeaves: 2,
                    uplinks: 2,
                    uplinkGbps: 100,
                    accessGbps: 100,
                  });
                  setDialog("new");
                }}
                duplicate={duplicate}
              />
            )}
            {page === "resources" && (
              <ResourcesPage
                project={p}
                patch={patch}
                notify={notify}
                evaluate={() => {
                  setWorkbenchTab("results");
                  changePage("simulation");
                }}
              />
            )}
            {page === "workload" && (
              <WorkloadPage project={p} patch={patch} notify={notify} />
            )}
            {page === "simulation" && (
              <SimPage
                project={p}
                run={evaluate}
                task={task}
                result={result}
                plan={plan}
                setPlan={selectPlan}
                selectedPlan={currentPlan}
                setObjective={(objective) =>
                  patch({ search: { ...p.search, objective } })
                }
                selectedFaults={selectedFaults}
                setSelectedFaults={setSelectedFaults}
                details={details}
                setDetails={setDetails}
                openHistory={() => setDialog("history")}
                tab={workbenchTab}
                setTab={setWorkbenchTab}
                changePage={changePage}
                baselineAvailable={
                  !currentPlan && Boolean(p.analysis?.result.baseline)
                }
                onBaselineDetail={baselineDetails}
                results={
                  (task?.type === "search" ||
                    (p.analysis &&
                      selectedDimensions(p.search).length > 0)) && (
                    <EvaluationPlans
                      view="results"
                      selectedFaults={selectedFaults}
                      project={p}
                      task={task}
                      analysis={p.analysis}
                      savePlan={savePlan}
                      verify={verify}
                      inspect={inspect}
                      notify={notify}
                    />
                  )
                }
                reports={
                  <EvaluationPlans
                    view="reports"
                    project={p}
                    task={task}
                    analysis={p.analysis}
                    savePlan={savePlan}
                    verify={verify}
                    inspect={inspect}
                    notify={notify}
                  />
                }
              />
            )}
            <footer className="footer">
              <span>智算网络规划与仿真平台</span>
              <span>项目配置与任务快照保存在当前浏览器</span>
            </footer>
          </main>
        </DisplayContext.Provider>
      </div>
      {toast && (
        <div className={"toast " + toast.type} role="status">
          {toast.type === "error" ? (
            <TriangleAlert size={18} />
          ) : (
            <CheckCircle2 size={18} />
          )}{" "}
          {toast.message}
          <button
            className="icon-btn"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {dialog === "switch" && (
        <Modal title="切换项目" close={() => setDialog(null)}>
          <div className="modal-body">
            {db.projects.map((item) => (
              <button
                key={item.id}
                className="switch-item"
                onClick={() => open(item.id)}
              >
                <Database size={17} />
                <span>
                  <strong>{item.name}</strong>
                  <small>{projectStage(item.stage)[1]} · {item.kind}</small>
                </span>
                {item.id === p.id ? (
                  <Check size={17} />
                ) : (
                  <ChevronRight size={17} />
                )}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog === "new" && (
        <Modal title="新建项目" close={() => setDialog(null)}>
          <form
            className="modal-body new-form"
            onSubmit={(e) => {
              e.preventDefault();
              addProject();
            }}
          >
            <Field
              type="text"
              label="项目名称"
              value={name}
              onChange={setName}
            />
            <Select
              label="决策阶段"
              value={stage}
              onChange={setStage}
              options={PROJECT_STAGES.map(([id, title], index) => [id, `${index + 1}. ${title}`])}
            />
            <Select
              label="场景类型"
              value={kind}
              onChange={setKind}
              options={[
                "通用网络规划",
                "存储网络改造",
                "网络容量规划",
                "推理网络部署",
                "MoE 通信评估",
              ]}
            />
            <Select
              label="起始配置"
              value={starter}
              onChange={(value) => {
                setStarter(value);
                if (templates[value]) {
                  setName(name.trim() || templates[value].name);
                  setKind("推理网络部署");
                } else if (value === CROSS_CLUSTER_PRESET) {
                  setName(name.trim() || "跨集群推理规划");
                  setKind("推理网络部署");
                }
              }}
              options={[
                ["clos", "从 Clos 生成"],
                ["import", "导入现网"],
                ["blank", "空白建模"],
                ...Object.entries(templates).map(([id,t]) => [id,t.name]),
                [CROSS_CLUSTER_PRESET, "跨集群推理规划 · 双路互联"],
              ]}
            />
            {starter === "clos" ? (
              <>
                <p className="muted">
                  生成后进入同一个对象拓扑资源页。以下规模按每个集群计算。
                </p>
                <div className="form-grid three">
                  <Field
                    label="集群数量"
                    value={clusterCount}
                    min={1}
                    max={8}
                    onChange={setClusterCount}
                  />
                  {[
                    ["spines", "Spine 数", 1, 8],
                    ["computeLeaves", "计算 Leaf 数", 1, 16],
                    ["storageLeaves", "存储 Leaf 数", 0, 16],
                    ["uplinks", "每台 Leaf 上联", 1, 8],
                    ["uplinkGbps", "上联速率", 1, 1600, "Gbps"],
                    ["accessGbps", "接入速率", 1, 1600, "Gbps"],
                  ].map(([key, label, min, max, suffix]) => (
                    <Field
                      key={key}
                      label={label}
                      value={closSettings[key]}
                      min={min}
                      max={max}
                      suffix={suffix}
                      onChange={(value) =>
                        setClosSettings({ ...closSettings, [key]: value })
                      }
                    />
                  ))}
                </div>
              </>
            ) : (
              <p className="muted">
                {starter === "import"
                  ? "创建后在资源页上传 JSON 或 Excel。"
                  : templates[starter] || starter === CROSS_CLUSTER_PRESET
                    ? "预填两侧计算池、跨集群链路、单模型负载和 SLO。"
                    : "创建后在资源页添加集群、设备和连接。"}
              </p>
            )}
            <div className="actions end">
              <Btn type="button" onClick={() => setDialog(null)}>
                取消
              </Btn>
              <Btn type="submit" primary icon={Plus} disabled={!name.trim()}>
                创建项目
              </Btn>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "history" && (
        <Modal title="历史仿真任务" close={() => setDialog(null)}>
          <div className="modal-body">
            {p.history.length ? (
              p.history.map((item) => (
                <div className="asset-row" key={item.id}>
                  <div className="module-icon">
                    <History size={18} />
                  </div>
                  <div>
                    <strong>{item.label}</strong>
                    <p>
                      {stamp(item.time)} ·{" "}
                      {item.fault
                        ? "历史故障场景"
                        : faultsOf(item.input).length
                          ? "正常 + " + faultsOf(item.input).length + " 项故障"
                          : "正常运行"}{" "}
                      · {item.summary.service ? "P99 首 token" : "P99 消息完成"}{" "}
                      {format(item.summary.service?.p99 ?? item.summary.p99, 2)}{" "}
                      ms
                    </p>
                  </div>
                  <Status
                    pass={
                      item.summary.pass &&
                      (item.faultResults ?? []).every(
                        ({ status }) => status === "passed",
                      )
                    }
                  />
                  <Btn
                    disabled={!!task}
                    onClick={() => {
                      setPlan(
                        p.plans.some((x) => x.id === item.plan)
                          ? item.plan
                          : "",
                      );
                      setSelectedFaults(faultsOf(item.input));
                      setDialog(null);
                      run({ entry: item, quiet: true });
                    }}
                  >
                    复跑快照
                  </Btn>
                </div>
              ))
            ) : (
              <Empty
                title="暂无历史任务"
                detail="完成一次仿真后即可从这里重新打开输入快照。"
              />
            )}
          </div>
        </Modal>
      )}
      {dialog === "help" && (
        <Modal title="平台说明" close={() => setDialog(null)}>
          <div className="modal-body help">
            <p>
              项目保存拓扑、负载、约束、仿真快照及候选方案。资源建模、仿真和寻优都可独立操作。
            </p>
            <p>
              理论 PD 服务由后端事件时钟驱动。每个请求依次经历排队、Prefill、KV 交接和 Decode。链路峰值按 50 ms 窗口计算，首 token 在 Decode 首步完成时生成。固定实例的存储依赖与排队、物理路径和候选评估均由后端计算。
            </p>
            <p>
              卡型目录使用示例规格，算子时间为理论估值。节点拖动仅调整当前画布，复位可恢复布局。
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
