import { useLayoutEffect, useRef, type RefObject } from "react";
import type { GraphHandle, PositionedNode } from "../memory/graph-render";
import "../memory/graph-render.js";
import type { GraphLayout } from "./useMemoryGraph";

type Props = {
  layout: GraphLayout | null;
  handle: RefObject<GraphHandle | null>;
  query: string;
  focus: { id: string } | null;
  error: string;
  onClick: (node: PositionedNode) => void;
  onPreview: (node: PositionedNode) => void;
};

export function GraphCanvas({ layout, handle, query, focus, error, onClick, onPreview }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const legend = useRef<HTMLDivElement>(null);
  const meta = useRef<HTMLDivElement>(null);
  const previous = useRef<{ positions: ReturnType<GraphHandle["positions"]>; view: GraphHandle["view"] }>(null);

  useLayoutEffect(() => {
    if (!layout || !svg.current) return;
    const graph = window.mountCogitateGraph(svg.current, layout.snapshot, {
      keepPositions: previous.current?.positions,
      keepView: previous.current?.view,
      origin: layout.origin,
      onNodeClick: onClick,
      onNodePreview: onPreview,
      legend: legend.current,
      meta: meta.current,
    });
    handle.current = graph;
    return () => {
      previous.current = { positions: graph.positions(), view: graph.view };
      graph.dispose();
      handle.current = null;
    };
  }, [layout, handle, onClick, onPreview]);

  useLayoutEffect(() => {
    if (focus) handle.current?.focus(focus.id);
  }, [focus, handle]);

  useLayoutEffect(() => {
    const term = query.trim().toLowerCase();
    const graph = handle.current;
    if (focus) graph?.highlight((node) => node.id === focus.id);
    else graph?.highlight(term ? (node) => `${node.label}\n${node.title}`.toLowerCase().includes(term) : null);
  }, [layout, handle, query, focus]);

  return (
    <main>
      <svg id="canvas" ref={svg} aria-label="Memory graph" />
      <div id="error" role="alert" hidden={!error}>{error}</div>
      <div id="panel">
        <h2>Memory graph</h2>
        <div id="meta" ref={meta} />
        <div id="legend" ref={legend} />
        <div className="hint">click a revision to expand or collapse · double-click a revision or item to read it · scroll to zoom</div>
      </div>
    </main>
  );
}
