import type { GraphSnapshot, GraphViewNode } from "./graph-view";

export type Point = { x: number; y: number };
export type PositionedNode = GraphViewNode & Point;

export interface GraphHandle {
  nodes: PositionedNode[];
  view: Point & { k: number };
  dispose(): void;
  positions(): Map<string, Point>;
  highlight(predicate: ((node: PositionedNode) => boolean) | null): void;
  focus(id: string): boolean;
}

declare global {
  interface Window {
    mountCogitateGraph(svg: SVGSVGElement, data: GraphSnapshot, options: {
      keepPositions?: Map<string, Point>;
      keepView?: GraphHandle["view"];
      origin?: Point;
      onNodePreview: (node: PositionedNode) => void;
      onNodeClick: (node: PositionedNode) => void;
      legend: HTMLElement | null;
      meta: HTMLElement | null;
    }): GraphHandle;
  }
}

// graph-render.js is imported with `with { type: "text" }`; it resolves to its contents.
declare const text: string;
export default text;
