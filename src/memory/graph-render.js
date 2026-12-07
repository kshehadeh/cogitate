"use strict";
// Shared interactive renderer for cogitate memory graph pages. No dependencies.
// const handle = window.mountCogitateGraph(svg, snapshot, {
//   keepPositions: Map(id -> {x, y}),  // preserve positions across re-mounts
//   origin: {x, y},                    // where fresh nodes appear
//   onNodeClick: (node) => {},         // click (not drag) on a node
//   legend: element, meta: element,    // optional panel slots
// });
window.mountCogitateGraph = function (svg, data, options) {
  options = options || {};
  const NS = "http://www.w3.org/2000/svg";
  const NODE_COLORS = {
    project: "var(--graph-project, #7c3aed)",
    revision: "var(--graph-revision, #0369a1)",
    term: "var(--graph-term, #6b7280)",
  };
  const SECTION_COLORS = {
    decisions: "var(--graph-decisions, #b91c1c)",
    constraints: "var(--graph-constraints, #b45309)",
    facts: "var(--graph-facts, #15803d)",
    relationships: "var(--graph-relationships, #0e7490)",
    inconsistencies: "var(--graph-inconsistencies, #be185d)",
  };
  // The offline graph uses the fallback colors when dashboard CSS is unavailable.
  const linkColor = "var(--graph-link, #f59e0b)";
  const labelColor = "var(--ink, #334155)";
  const edgeColor = "var(--graph-edge, #cbd5e1)";
  const EDGE_STYLE = {
    indexed: { stroke: edgeColor, width: 1 },
    contains: { stroke: edgeColor, width: 1 },
    mentions: { stroke: "var(--graph-mention, #e2e8f0)", width: 1, dash: "3 3" },
    refers: { stroke: linkColor, width: 1.5, arrow: true },
    implementation: { stroke: linkColor, width: 1.5, arrow: true },
    related: { stroke: linkColor, width: 2 },
  };
  const REST = { indexed: 150, related: 240, contains: 110, refers: 170, mentions: 100 };

  function el(name, attrs) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  const colorOf = (n) => n.kind === "item" ? (SECTION_COLORS[n.section] || "#4b5563") : (NODE_COLORS[n.kind] || "#4b5563");
  const small = (n) => n.kind === "item" || n.kind === "term";

  const keep = options.keepPositions || new Map();
  const origin = options.origin || { x: 0, y: 0 };
  const nodes = data.nodes.map((n, i) => {
    const p = keep.get(n.id);
    const node = Object.assign({}, n, { x: 0, y: 0, vx: 0, vy: 0, w: 0, h: 0 });
    node.w = small(node) ? 14 : node.label.length * 6.2 + 18;
    node.h = small(node) ? 14 : node.kind === "project" ? 26 : 22;
    if (p) {
      node.x = p.x; node.y = p.y;
    } else {
      const a = (i / Math.max(data.nodes.length, 1)) * Math.PI * 2;
      node.x = origin.x + Math.cos(a) * 220;
      node.y = origin.y + Math.sin(a) * 220;
    }
    return node;
  });
  const byId = new Map(nodes.map((n, i) => [n.id, i]));
  const links = [];
  for (const e of data.edges) {
    const s = byId.get(e.from), t = byId.get(e.to);
    if (s !== undefined && t !== undefined) links.push({ s, t, kind: e.kind, label: e.label, evidence: e.evidence });
  }

  // Force layout: repulsion, springs along edges, gentle pull to the center.
  // Carried-over positions need far fewer iterations to settle than a fresh layout.
  const iterations = keep.size ? 180 : 500;
  for (let it = 0; it < iterations && nodes.length; it++) {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy || 0.01;
      if (d2 > 250000) continue;
      const d = Math.sqrt(d2);
      const f = 4000 / (d2 * d);
      a.vx -= dx * f; a.vy -= dy * f;
      b.vx += dx * f; b.vy += dy * f;
    }
    for (const l of links) {
      const a = nodes[l.s], b = nodes[l.t];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const rest = Math.max(REST[l.kind] || 150, (a.w + b.w) / 2 + 40);
      const f = (d - rest) * 0.02 / d;
      a.vx += dx * f; a.vy += dy * f;
      b.vx -= dx * f; b.vy -= dy * f;
    }
    for (const n of nodes) {
      n.vx *= 0.5; n.vy *= 0.5;
      n.x += n.vx; n.y += n.vy;
      n.x -= n.x * 0.003; n.y -= n.y * 0.003;
    }
  }

  svg.textContent = "";
  const world = el("g", {});
  svg.appendChild(world);
  const defs = el("defs", {});
  const marker = el("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
  marker.appendChild(el("path", { d: "M 0 1 L 9 5 L 0 9 z", fill: linkColor }));
  defs.appendChild(marker);
  world.appendChild(defs);

  const edgeEls = links.map((l) => {
    const st = EDGE_STYLE[l.kind] || EDGE_STYLE.indexed;
    const line = el("line", { stroke: st.stroke, "stroke-width": st.width });
    if (st.dash) line.setAttribute("stroke-dasharray", st.dash);
    if (st.arrow) line.setAttribute("marker-end", "url(#arrow)");
    if (l.evidence) {
      const title = el("title", {});
      title.textContent = `${l.label}: ${l.evidence}`;
      line.appendChild(title);
    }
    world.appendChild(line);
    let label = null;
    if (l.label) {
      label = el("text", { "font-size": 10, fill: "var(--graph-link, #b45309)", "text-anchor": "middle" });
      label.textContent = l.label;
      world.appendChild(label);
    }
    return { l, line, label };
  });

  const nodeEls = nodes.map((n) => {
    const g = el("g", { cursor: "pointer" });
    if (options.onNodePreview && (n.kind === "revision" || n.kind === "item")) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
      g.setAttribute("aria-label", "Preview " + n.label);
    }
    const title = el("title", {});
    title.textContent = n.title;
    g.appendChild(title);
    if (small(n)) {
      g.appendChild(el("circle", { r: n.kind === "item" ? 7 : 5, fill: colorOf(n) }));
    } else {
      g.appendChild(el("rect", { x: -n.w / 2, y: -n.h / 2, width: n.w, height: n.h, rx: n.kind === "project" ? 8 : 5, fill: colorOf(n) }));
    }
    const text = el("text", {
      "font-size": small(n) ? 9 : 11,
      "text-anchor": "middle",
      fill: small(n) ? labelColor : "var(--paper, #fff)",
      y: small(n) ? 20 : 4,
    });
    text.textContent = n.label;
    g.appendChild(text);
    world.appendChild(g);
    return { n, g };
  });

  function position() {
    for (const e of edgeEls) {
      const a = nodes[e.l.s], b = nodes[e.l.t];
      e.line.setAttribute("x1", a.x); e.line.setAttribute("y1", a.y);
      e.line.setAttribute("x2", b.x); e.line.setAttribute("y2", b.y);
      if (e.label) {
        e.label.setAttribute("x", (a.x + b.x) / 2);
        e.label.setAttribute("y", (a.y + b.y) / 2 - 4);
      }
    }
    for (const ne of nodeEls) ne.g.setAttribute("transform", "translate(" + ne.n.x + "," + ne.n.y + ")");
  }
  position();

  const view = options.keepView || { x: 0, y: 0, k: 1 };
  function apply() { world.setAttribute("transform", "translate(" + view.x + "," + view.y + ") scale(" + view.k + ")"); }
  function fit() {
    if (!nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.w); maxX = Math.max(maxX, n.x + n.w);
      minY = Math.min(minY, n.y - 30); maxY = Math.max(maxY, n.y + 30);
    }
    const w = svg.clientWidth || 1200, h = svg.clientHeight || 800;
    const k = Math.min(1.2, (w - 80) / (maxX - minX || 1), (h - 80) / (maxY - minY || 1));
    view.k = k;
    view.x = (w - (maxX + minX) * k) / 2;
    view.y = (h - (maxY + minY) * k) / 2;
    apply();
  }
  if (options.keepView) apply(); else fit();

  const listeners = new AbortController();
  const signal = listeners.signal;
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const k2 = Math.min(8, Math.max(0.05, view.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    view.x = mx - (mx - view.x) * (k2 / view.k);
    view.y = my - (my - view.y) * (k2 / view.k);
    view.k = k2;
    apply();
  }, { passive: false, signal });

  function toWorld(e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    return pt.matrixTransform(world.getScreenCTM().inverse());
  }
  let drag = null;
  svg.addEventListener("pointerdown", (e) => {
    svg.setPointerCapture(e.pointerId);
    const hit = nodeEls.find((ne) => ne.g.contains(e.target));
    if (hit) {
      const p = toWorld(e);
      drag = { node: hit.n, dx: hit.n.x - p.x, dy: hit.n.y - p.y, sx: e.clientX, sy: e.clientY, moved: false };
    } else {
      drag = { pan: true, sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
    }
  }, { signal });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (drag.pan) {
      view.x = drag.ox + e.clientX - drag.sx;
      view.y = drag.oy + e.clientY - drag.sy;
      apply();
    } else {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 5) drag.moved = true;
      const p = toWorld(e);
      drag.node.x = p.x + drag.dx;
      drag.node.y = p.y + drag.dy;
      position();
    }
  }, { signal });
  let pendingClick;
  function cancelClick() {
    clearTimeout(pendingClick?.timer);
    pendingClick = undefined;
  }

  svg.addEventListener("pointerup", () => {
    const node = drag && !drag.pan && !drag.moved ? drag.node : null;
    drag = null;
    if (!node) return;
    if (!options.onNodePreview) {
      options.onNodeClick?.(node);
      return;
    }
    if (node.kind !== "revision" && node.kind !== "item") return;
    if (pendingClick?.node === node) {
      cancelClick();
      options.onNodePreview(node);
      return;
    }
    cancelClick();
    pendingClick = {
      node,
      timer: setTimeout(() => {
        pendingClick = undefined;
        options.onNodeClick?.(node);
      }, 400),
    };
  }, { signal });
  svg.addEventListener("pointercancel", () => { drag = null; }, { signal });
  svg.addEventListener("keydown", (event) => {
    if (!options.onNodePreview || (event.key !== "Enter" && event.key !== " ")) return;
    const hit = nodeEls.find(({ g }) => g === event.target && g.hasAttribute("tabindex"));
    if (!hit) return;
    event.preventDefault();
    cancelClick();
    if (event.key === "Enter") options.onNodePreview(hit.n);
    else options.onNodeClick?.(hit.n);
  }, { signal });

  if (!nodes.length) {
    const t = el("text", { x: 40, y: 90, "font-size": 15, fill: "var(--muted, #64748b)" });
    t.textContent = "Nothing to draw yet.";
    world.appendChild(t);
  }

  if (options.meta) {
    options.meta.textContent =
      data.nodes.length + " nodes · " + data.edges.length + " edges · generated " + (data.generatedAt || "").slice(0, 19).replace("T", " ") + "Z";
  }
  if (options.legend) {
    const legend = options.legend;
    legend.textContent = "";
    const kinds = new Set(data.nodes.map((n) => n.kind));
    const sections = [...new Set(data.nodes.filter((n) => n.kind === "item").map((n) => n.section))].sort();
    const entries = [];
    if (kinds.has("project")) entries.push([NODE_COLORS.project, "project", false]);
    if (kinds.has("revision")) entries.push([NODE_COLORS.revision, "context revision", false]);
    for (const s of sections) entries.push([SECTION_COLORS[s] || "#4b5563", s, false]);
    if (kinds.has("term")) entries.push([NODE_COLORS.term, "shared identifier", false]);
    if (data.edges.some((e) => e.kind === "related")) entries.push([linkColor, "documents share identifiers", true]);
    if (data.edges.some((e) => e.kind === "refers")) entries.push([linkColor, "refers to", true]);
    for (const entry of entries) {
      const d = document.createElement("div");
      const sw = document.createElement("span");
      sw.className = "sw" + (entry[2] ? " edge" : "");
      sw.style.background = entry[0];
      d.appendChild(sw);
      d.appendChild(document.createTextNode(entry[1]));
      legend.appendChild(d);
    }
  }

  return {
    dispose: () => {
      cancelClick();
      listeners.abort();
    },
    nodes,
    view,
    fit,
    positions: () => new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }])),
    /** Dim everything pred rejects; pass null to clear. */
    highlight(pred) {
      for (const ne of nodeEls) ne.g.setAttribute("opacity", !pred || pred(ne.n) ? "1" : "0.12");
      for (const e of edgeEls) {
        const on = pred && (pred(nodes[e.l.s]) || pred(nodes[e.l.t]));
        e.line.setAttribute("opacity", !pred || on ? "1" : "0.06");
        if (e.label) e.label.setAttribute("opacity", !pred || on ? "1" : "0.06");
      }
    },
    /** Center the view on one node. */
    focus(id) {
      const n = byId.get(id);
      if (n === undefined) return false;
      const node = nodes[n];
      const w = svg.clientWidth || 1200, h = svg.clientHeight || 800;
      if (view.k < 0.6) view.k = 0.6;
      view.x = w / 2 - node.x * view.k;
      view.y = h / 2 - node.y * view.k;
      apply();
      return true;
    },
  };
};
