import React, { useId, useMemo, useState, useRef, useEffect } from "react";

export const deviceGroupKey = (device, tier) =>
  JSON.stringify([device.group ?? device.plane, tier, device.model]);
const active = (device) => device.enabled !== false;
const SWATCHES = {
  core: ["#273e60", "#e5edf8", "#98adcc"],
  spine: ["#215bc1", "#edf4ff", "#b3cbfa"],
  leaf: ["#0f797d", "#e9f8f5", "#a8dcd3"],
  C: ["#4f579b", "#f1f1fe", "#c6c8f0"],
  S: ["#80533a", "#fff5e9", "#edcba9"],
};
const TIER = { core: "Core", spine: "Spine", leaf: "Leaf", C: "计算节点", S: "存储节点" };
const trim = (value, count) =>
  value.length > count ? value.slice(0, count - 1) + "…" : value;

export function topologyTiers(graph) {
  return new Map(graph.devices.map(d => [d.id, d.tier]));
}

export function deviceGroupTitle(graph, device, tier) {
  return (
    graph.groupNames[device.group]?.split(" · ").at(-1) ??
    (["compute", "storage", "switch"].includes(device.type)
      ? TIER[tier]
      : device.type)
  );
}

function collect(graph, network, mode, focus, reserve) {
  const splitClusters = new Set(graph.devices.map(d=>d.plane).filter(Boolean)).size > 1;
  const enabled = graph.links.filter(
    (link) => !link.down && (!network || link.network === network),
  );
  const scoped = graph.links.filter(
    (link) => !network || link.network === network,
  );
  const incident = new Map();
  for (const link of scoped) {
    for (const [id, peer] of [
      [link.a, link.b],
      [link.b, link.a],
    ]) {
      if (!incident.has(id))
        incident.set(id, { networks: new Set(), peers: new Set() });
      incident.get(id).networks.add(link.network);
      if (!link.down || reserve) incident.get(id).peers.add(peer);
    }
  }
  const adjacent = new Set(focus?.ids ?? []);
  if (focus)
    for (const id of focus.ids)
      for (const peer of incident.get(id)?.peers ?? []) adjacent.add(peer);
  const devices = graph.devices.filter(
    (device) =>
      (mode === "group" ||
        reserve ||
        active(device) ||
        focus?.ids.includes(device.id)) &&
      (!network || incident.has(device.id)) &&
      (!focus || adjacent.has(device.id)),
  );
  const tiers = topologyTiers(graph);
  const nodes = new Map();
  const projection = new Map();
  for (const device of devices) {
    const networks = [...(incident.get(device.id)?.networks ?? [])];
    const clusterLane = splitClusters && device.plane;
    const lane = clusterLane
      ? "cluster/" + device.plane
      : splitClusters ? "shared" : network || (networks.length === 1 ? networks[0] : "shared");
    const type = tiers.get(device.id);
    const key =
      mode === "group" ? deviceGroupKey(device, type) + "@" + lane : device.id;
    projection.set(device.id, key);
    if (!nodes.has(key))
      nodes.set(key, {
        key,
        id: device.id,
        lane,
        type,
        title:
          mode === "device" ? device.id : deviceGroupTitle(graph, device, type),
        model: device.modelName,
        ids: [],
        count: 0,
      });
    const node = nodes.get(key);
    node.ids.push(device.id);
    node.count += Number(active(device));
  }

  const edges = new Map();
  for (const link of mode === "device" && reserve ? scoped : enabled) {
    const a = projection.get(link.a),
      b = projection.get(link.b);
    if (!a || !b || a === b) continue;
    const key = JSON.stringify([a, b].sort());
    if (!edges.has(key))
      edges.set(key, { key, a, b, ids: [], capacity: 0, up: 0, interCluster: false });
    const edge = edges.get(key);
    edge.ids.push(link.id);
    edge.distance = edge.distance===undefined ? link.lengthKm : edge.distance===link.lengthKm ? edge.distance : null;
    edge.rate=edge.rate===undefined?link.gbps:edge.rate===link.gbps?edge.rate:null;
    edge.capacity += link.down ? 0 : link.gbps;
    edge.up += Number(!link.down);
    edge.interCluster ||= link.interCluster;
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

function arrange(nodes, networkNames, mode) {
  const lanes = new Map();
  for (const node of nodes) {
    if (!lanes.has(node.lane))
      lanes.set(node.lane, {
        key: node.lane,
        title:
          networkNames[node.lane] ??
          (node.lane === "shared" ? "共享或未接线设备" : "物理网络"),
        nodes: [],
      });
    lanes.get(node.lane).nodes.push(node);
  }
  // A shared backbone sits over the cluster columns, never inside a third column.
  const shared = lanes.get("shared");
  const bridge = lanes.size > 1 && shared?.nodes.every(n=>n.type==="core")
    && nodes.every(n=>n.type!=="core" || n.lane==="shared");
  if (bridge) lanes.delete("shared");
  const slots = 4;
  const compact = mode === "group" && nodes.some(n => n.type === "core");
  const cell = mode === "group" ? 140 : 127;
  const height = mode === "group" && !compact ? 61 : 50;
  const gap = 13;
  const switches = nodes.some(n => n.type === "core") ? ["core","spine","leaf"] : ["spine","leaf"];
  const end = switches.length;
  const order = [...switches,"C","S"];
  const bands = [...switches,"end"];
  const heights = bands.map(() => compact ? 100 : 110);
  let width = 0;
  for (const lane of lanes.values()) {
    const byTier = order.map((type) =>
      lane.nodes.filter((node) => node.type === type),
    );
    const split = byTier[end].length && byTier[end+1].length;
    const perTier = byTier.map((group, i) =>
      Math.max(1, Math.min(split && i >= end ? 3 : slots, group.length)),
    );
    const widths = byTier.map((group, i) =>
      group.length ? perTier[i] * cell : 0,
    );
    lane.width = Math.max(
      lanes.size === 1 ? 620 : 310,
      ...widths.slice(0,end).map(w => w+30),
      widths[end] + widths[end+1] + (split ? 16 : 0) + 30,
    );
    lane.x = width + 10;
    width += lane.width + 14;
    lane.rows = byTier;
    lane.slots = perTier;
    lane.split = split;
    lane.endWidths = widths.slice(end);
    const rowCounts = byTier.map((group, i) =>
      Math.ceil(group.length / perTier[i]),
    );
    for (let i = 0; i < bands.length; i++)
      heights[i] = Math.max(
        heights[i],
        (compact ? 40 : 63) +
          Math.max(rowCounts[i], i === end ? rowCounts[end+1] : 0) * (height + gap),
      );
  }
  if (bridge) {
    width = Math.max(width, Math.min(slots,shared.nodes.length)*cell+30);
    heights[0] = Math.max(heights[0],Math.ceil(shared.nodes.length/slots)*(height+gap)+34);
  }
  const y = bands.map((_,i) => 54 + heights.slice(0,i).reduce((a,b)=>a+b,0));
  const positions = new Map();
  for (const lane of lanes.values()) {
    for (const [index, group] of lane.rows.entries()) {
      const band = Math.min(end, index);
      const slots = lane.slots[index];
      const endTotal = lane.endWidths[0] + lane.endWidths[1] + 16;
      const center =
        lane.split && index >= end
          ? lane.x +
            (lane.width - endTotal) / 2 +
            (index === end
              ? lane.endWidths[0] / 2
              : lane.endWidths[0] + 16 + lane.endWidths[1] / 2)
          : lane.x + lane.width / 2;
      group.forEach((node, i) => {
        const row = Math.floor(i / slots),
          col = i % slots;
        const last = Math.min(slots, group.length - row * slots);
        const spacing = compact && last === 2 && !lane.split ? Math.min(290,lane.width/2) : cell;
        positions.set(node.key, {
          x: center + (col - (last - 1) / 2) * spacing,
          // Route lower rows through gaps between the upper cards.
          gutter: row && band === end ? center + (col - Math.floor(last/2) + (slots%2 ? .5 : 0)) * cell : null,
          entryY: y[band] + (compact ? 43 : 53) - height / 2 - 4,
          y: y[band] + (compact ? 43 : 53) + row * (height + gap),
          w: cell - 13,
          h: height,
        });
      });
    }
  }
  if(bridge) shared.nodes.forEach((n,i)=>{
    const row = Math.floor(i/slots);
    const count = Math.min(slots,shared.nodes.length-row*slots);
    positions.set(n.key,{x:width/2+4+(i%slots-(count-1)/2)*cell, y:y[0]+37+row*(height+gap),w:cell-13,h:height});
  });
  return {
    bridge,
    lanes: [...lanes.values()],
    bands,
    heights,
    y,
    width: Math.max(width + 8, 640),
    height: y[end] + heights[end] + 10,
    positions,
  };
}

function edgePath(a, b) {
  if (a.y === b.y) {
    const top = Math.min(a.y - a.h / 2, b.y - b.h / 2) - 14;
    return (
      "M " +
      a.x +
      " " +
      (a.y - a.h / 2) +
      " Q " +
      (a.x + b.x) / 2 +
      " " +
      (top - 14) +
      " " +
      b.x +
      " " +
      (b.y - b.h / 2)
    );
  }
  const [start, end] = a.y < b.y ? [a, b] : [b, a];
  const first = start.y + start.h / 2,
    last = end.y - end.h / 2;
  if (end.gutter != null && first < end.entryY) {
    const turn = (first + end.entryY)/2;
    return `M ${start.x} ${first} C ${start.x} ${turn} ${end.gutter} ${turn} ${end.gutter} ${end.entryY} V ${last-6} H ${end.x} V ${last}`;
  }
  const mid = (first + last) / 2;
  return (
    "M " +
    start.x +
    " " +
    first +
    " C " +
    start.x +
    " " +
    mid +
    " " +
    end.x +
    " " +
    mid +
    " " +
    end.x +
    " " +
    last
  );
}

export function ObjectGraphView({
  graph,
  selection,
  onSelect,
  mode: selectedMode,
  onMode,
  focus,
  clearFocus,
  edgeLoad,
  nodeLoad,
}) {
  const pattern = useId();
  const [localMode, setLocalMode] = useState("group");
  const [filter, setFilter] = useState("");
  const [reserve, setReserve] = useState(false);
  const mode = selectedMode ?? localMode;
  const setMode = onMode ?? setLocalMode;
  const networkIds = [...new Set(graph.links.map((link) => link.network))];
  const network = networkIds.includes(filter) ? filter : "";
  const { nodes, edges } = useMemo(
    () => collect(graph, network, mode, focus, reserve),
    [graph, network, mode, focus, reserve],
  );
  const nodeIds = new Map(nodes.map(node=>[node.key,node.ids]));
  const nameCounts = new Map();
  for (const node of nodes) {
    const key = JSON.stringify([node.lane, node.type, node.title]);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const layout = useMemo(
    () => arrange(nodes, {
      ...graph.networkNames,
      ...Object.fromEntries(
        Object.entries(graph.clusterNames ?? {}).map(([id, name]) => ["cluster/" + id, name]),
      ),
    }, mode),
    [nodes, graph.networkNames, graph.clusterNames, mode],
  );
  const svg = useRef(null);
  const gesture = useRef(null);
  const moved = useRef(false);
  const [view,setView] = useState({x:0,y:0,k:1});
  const [offsets,setOffsets] = useState({});
  const reset = () => {setView({x:0,y:0,k:1}); setOffsets({});};
  useEffect(reset,[mode,network,focus,reserve,layout.width,layout.height]);
  const point = event => new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.current.getScreenCTM().inverse());
  const zoom = (factor,p={x:layout.width/2,y:layout.height/2}) => setView(v=>{
    const k = Math.min(5,Math.max(.35,v.k*factor));
    return {k,x:p.x-(p.x-v.x)*k/v.k,y:p.y-(p.y-v.y)*k/v.k};
  });
  useEffect(()=>{
    const el=svg.current;
    if(!el) return;
    const wheel=e=>{e.preventDefault();zoom(Math.exp(-e.deltaY*.0015),point(e));};
    el.addEventListener("wheel",wheel,{passive:false});
    return ()=>el.removeEventListener("wheel",wheel);
  },[!!nodes.length]);
  function startDrag(e) {
    if(e.button!==0) return;
    moved.current=false;
    const key=e.target.closest("[data-node]")?.dataset.node;
    const p = point(e);
    gesture.current={p,key,view,base:offsets[key]??{x:0,y:0}};
    e.target.setPointerCapture(e.pointerId);
  }
  function drag(e) {
    const g=gesture.current;
    if(!g) return;
    const p=point(e),x=p.x-g.p.x,y=p.y-g.p.y;
    if(!moved.current && Math.hypot(x,y)<3)return;
    moved.current=true;
    if(g.key) setOffsets(old=>({...old,[g.key]:{x:g.base.x+x/g.view.k,y:g.base.y+y/g.view.k}}));
    else setView({...g.view,x:g.view.x+x,y:g.view.y+y});
  }
  const position = key => {
    const box=layout.positions.get(key), d=offsets[key];
    return d ? {...box,x:box.x+d.x,y:box.y+d.y,gutter:null}:box;
  };
  const activeIds = new Set(selection?.ids ?? []);
  const linksSelected =
    selection?.type === "link" || selection?.type === "edge";
  const selectedNodes = new Set(
    nodes
      .filter(
        (node) => !linksSelected && node.ids.some((id) => activeIds.has(id)),
      )
      .map((node) => node.key),
  );
  const selectedEdges = new Set(
    edges
      .filter((edge) =>
        linksSelected
          ? edge.ids.some((id) => activeIds.has(id))
          : selectedNodes.has(edge.a) || selectedNodes.has(edge.b),
      )
      .map((edge) => edge.key),
  );
  const emphasis = selectedNodes.size || selectedEdges.size;
  const aria = (fn) =>
    onSelect
      ? {
          role: "button",
          tabIndex: 0,
          onClick: e=>{if(!e.detail || !moved.current) fn();},
          onKeyDown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              fn();
            }
          },
        }
      : {};
  return (
    <div className="object-graph topology-canvas">
      <div className="topology-toolbar">
        <div className="segmented" aria-label="拓扑粒度">
          <button
            type="button"
            className={mode === "group" ? "selected" : ""}
            aria-pressed={mode === "group"}
            onClick={() => {
              clearFocus?.();
              setMode("group");
            }}
          >
            分组级
          </button>
          <button
            type="button"
            className={mode === "device" ? "selected" : ""}
            aria-pressed={mode === "device"}
            onClick={() => setMode("device")}
          >
            设备级
          </button>
        </div>
        {!edgeLoad && networkIds.length > 1 && (
          <label className="topology-filter">
            网络
            <select
              aria-label="图中网络"
              value={network}
              onChange={(event) => {
                setFilter(event.target.value);
                clearFocus?.();
              }}
            >
              <option value="">全部网络</option>
              {networkIds.map((key) => (
                <option key={key} value={key}>
                  {graph.networkNames[key] ?? key}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === "device" && (
          <label className="checkline">
            <input
              type="checkbox"
              checked={reserve}
              onChange={(event) => setReserve(event.target.checked)}
            />
            预留设备
          </label>
        )}
        <div className="zoom-buttons">
          <button aria-label="缩小" onClick={()=>zoom(.8)}>−</button>
          <output>{Math.round(view.k*100)}%</output>
          <button aria-label="放大" onClick={()=>zoom(1.25)}>＋</button>
          <button onClick={reset}>复位</button>
        </div>
      </div>
      {focus && (
        <div className="topology-focus">
          <span>已展开 {focus.title} 及直连设备</span>
          <button className="text-button" type="button" onClick={clearFocus}>
            查看全网
          </button>
        </div>
      )}
      {nodes.length ? (
        <div className="topology-scroll">
          <svg
            viewBox={"0 0 " + layout.width + " " + layout.height}
            ref={svg} onPointerDown={startDrag} onPointerMove={drag}
            onPointerUp={()=>gesture.current=null} onPointerCancel={()=>gesture.current=null}
            style={{height:"clamp(375px,51vh,610px)",touchAction:"none",userSelect:"none",cursor:"grab"}}
            role={onSelect ? "group" : "img"}
            aria-label="设备与实际连接拓扑"
          >
            <defs>
              <pattern
                id={pattern}
                width="18"
                height="18"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="2" cy="2" r=".7" fill="#d2e1f5" />
              </pattern>
            </defs>
            <rect
              width={layout.width}
              height={layout.height}
              fill={`url(#${pattern})`}
            />
            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>

            {layout.lanes.map((lane) => (
              <g key={lane.key}>
                <text className="topology-network-title" x={lane.x + lane.width/2} textAnchor="middle" y="30">
                  {trim(lane.title, layout.bridge ? 12 : 19)}
                </text>
                {layout.bands.map((band, i) => layout.bridge && !i ? null : (
                  <g key={band}>
                    <rect
                      x={lane.x}
                      y={layout.y[i] - 8}
                      width={lane.width}
                      height={layout.heights[i] - 5}
                      rx="12"
                      className={"topology-band band-" + band}
                    />
                    <text
                      className="topology-band-title"
                      x={lane.x + 15}
                      y={layout.y[i] + 13}
                    >
                      {band === "end" ? "节点" : TIER[band]}
                    </text>
                  </g>
                ))}
              </g>
            ))}
            {edges.map((edge) => {
              const a = position(edge.a),
                b = position(edge.b);
              const hot = selectedEdges.has(edge.key);
              const load = edgeLoad?.(edge.ids, nodeIds.get(edge.a), a.y <= b.y);
              return (
                <g
                  key={edge.key}
                  {...aria(() =>
                    onSelect?.({
                      type: edge.ids.length === 1 ? "link" : "edge",
                      id: edge.ids[0],
                      ids: edge.ids,
                      title:
                        edge.ids.length === 1
                          ? edge.ids[0]
                          : edge.ids.length + " 条物理链路",
                    }),
                  )}
                  aria-label={(edge.interCluster ? "跨集群 · " : "") + (
                    edge.ids.length === 1
                      ? edge.ids[0]
                      : edge.ids.length + " 条链路 " + edge.ids[0]
                  )}
                  className={"topology-edge" + (edge.interCluster ? " inter-cluster" : "") + (hot ? " selected" : "")}
                  opacity={!load && emphasis && !hot ? 0.26 : 1}
                >
                  <title>
                    {edge.interCluster ? "跨集群 · " : ""}
                    {load && load.title + " · "}
                    {edge.ids.length} 条链路 · {edge.capacity} Gbps
                    {edge.distance ? " · "+edge.distance+" km" : ""}{edge.up ? "" : " · 预留"}
                  </title>
                  <path
                    d={edgePath(a, b)}
                    fill="none"
                    stroke="transparent"
                    strokeWidth="13"
                  />
                  <path
                    d={edgePath(a, b)}
                    fill="none"
                    className="topology-edge-line"
                    style={load && { stroke: load.color, strokeWidth: hot ? 6 : 3.5 }}
                    strokeDasharray={edge.up ? undefined : "5 5"}
                    pointerEvents="none"
                  />
                  {load?.motion.map(({reverse,level})=>(
                    <path key={String(reverse)} d={edgePath(a,b)} fill="none" pointerEvents="none"
                      className={"rp-motion level-"+level+(reverse?" reverse":"")} />
                  ))}
                  {mode === "group" && (load || layout.bands.includes("core")) && a.y !== b.y && edges.length <= 10 && (
                    <g transform={`translate(${(a.x + b.x) / 2}, ${(a.y + b.y) / 2})`}>
                      <rect x={edge.distance?-53:-32} y="-10" width={edge.distance?106:64} height="19" rx="6" fill="#fff" stroke="#bdd3e3"/>
                      <text y="3" textAnchor="middle" className="topology-inter-cluster-label">
                        {load ? load.label : (edge.up && edge.rate ? edge.up+"×"+edge.rate+"G" : edge.capacity+"G") + (edge.distance ? " · "+edge.distance+" km" : "")}
                      </text>
                    </g>
                  )}
                  {edge.interCluster && mode === "group" && a.y === b.y && (
                    <g transform={`translate(${(a.x + b.x) / 2}, ${Math.min(a.y - a.h / 2, b.y - b.h / 2) - 19})`}>
                      <rect className="topology-inter-cluster-chip" x="-86" y="-13" width="172" height="22" rx="6" />
                      <text className="topology-inter-cluster-label" y="2" textAnchor="middle">
                        跨集群 · {edge.up} 条链路 · {load ? load.label : edge.capacity+" Gbps"}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
            {nodes.map((node) => {
              const { x, y, w, h } = position(node.key);
              const activity = nodeLoad?.(node.ids);
              const [ink, background, border] = SWATCHES[node.type];
              const selected = selectedNodes.has(node.key);
              const duplicate =
                nameCounts.get(
                  JSON.stringify([node.lane, node.type, node.title]),
                ) > 1;
              const count = node.count + " / " + node.ids.length + " 台";
              const note =
                mode === "device"
                  ? node.model
                  : duplicate
                    ? count + " · " + node.model
                    : node.type==="C" ? node.model+" · "+node.count+" 台" : count;
              return (
                <g
                  key={node.key}
                  {...aria(() =>
                    onSelect?.({
                      type: mode === "group" ? "group" : "device",
                      id: node.id,
                      ids: node.ids,
                      title: node.title,
                    }),
                  )}
                  aria-label={
                    (mode === "group" ? "分组 " : "设备 ") + node.title
                  }
                  data-node={node.key} data-tier={node.type}
                  className={"topology-node" + (selected ? " selected" : "")}
                  opacity={node.count ? 1 : 0.62}
                >
                  <title>
                    {node.title} · {mode === "group" ? count + " · " : ""}
                    {node.model}
                  </title>
                  <rect
                    x={x - w / 2}
                    y={y - h / 2}
                    width={w}
                    height={h}
                    rx="10"
                    fill={selected ? "#e8f2ff" : background}
                    stroke={selected ? "#6798df" : border}
                    strokeWidth="1.2"
                  />
                  {activity && <g className="rp-node" transform={"translate("+(x+w/2-5)+" "+(y-h/2+1)+")"}>
                    <rect x="-36" y="-9" width="72" height="18" rx="8" fill="#154e92"/>
                    <text y="3.5" textAnchor="middle" fontSize="10" fill="white">{activity}</text>
                  </g>}
                  <rect
                    x={x - w / 2 + 9}
                    y={y - h / 2 + 10}
                    width="19"
                    height="19"
                    rx="5"
                    fill={ink}
                  />
                  <path
                    d={
                      ["core","spine","leaf"].includes(node.type)
                        ? "M 4 7 h11 M 4 12 h11 M 7 5 v4 M 12 10 v4"
                        : "M 5 6 h9 v7 H5 Z M 7 15 h5"
                    }
                    transform={
                      "translate(" +
                      (x - w / 2 + 9) +
                      " " +
                      (y - h / 2 + 10) +
                      ")"
                    }
                    fill="none"
                    stroke="white"
                    strokeWidth="1.3"
                  />
                  <text
                    x={x - w / 2 + 35}
                    y={y - h / 2 + 23}
                    className="topology-card-title"
                    style={{ fill: ink }}
                  >
                    {trim(node.title, mode === "group" ? 9 : 11)}
                  </text>
                  <text
                    x={x - w / 2 + 10}
                    y={y + h / 2 - (h === 50 ? 7 : 11)}
                    className="topology-card-note"
                  >
                    {trim(note, mode === "group" ? 20 : 17)}
                  </text>
                </g>
              );
            })}
            </g>
          </svg>
        </div>
      ) : (
        <div className="object-note">
          当前范围没有设备。可调整网络筛选或导入拓扑。
        </div>
      )}
      <div className="topology-foot">
        <span>
          {nodes.length} 个{mode === "group" ? "分组" : "设备"}
        </span>
        <span>
          {mode === "group"
            ? edges.length
            : edges.reduce((count, edge) => count + edge.ids.length, 0)}{" "}
          条{mode === "group" ? "分组连接" : "物理链路"}
        </span>
        {onSelect && <span>{edgeLoad ? "连线按组内最忙链路着色，点击查看对应链路" : "点选对象查看属性与寻优维度"}</span>}
      </div>
    </div>
  );
}
