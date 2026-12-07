import { useCallback, useEffect, useRef, useState } from "react";
import type { Point } from "../memory/graph-render";
import type { GraphSnapshot, GraphViewEdge } from "../memory/graph-view";
import { api, errorMessage } from "./api";

export type GraphLayout = { snapshot: GraphSnapshot; origin?: Point };

type GraphSession = {
  snapshot: GraphSnapshot;
  terms: boolean;
  expanded: Set<string>;
  pending: Map<string, Promise<boolean>>;
  requests: AbortController;
};

const edgeKey = (edge: GraphViewEdge) => JSON.stringify([edge.kind, edge.from, edge.to, edge.label]);

export function useMemoryGraph(project: string, terms: boolean, refresh: number, onError: (message: string) => void) {
  const current = useRef<GraphSession | null>(null);
  const [layout, setLayout] = useState<GraphLayout | null>(null);
  const [projects, setProjects] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    const request = new AbortController();
    api.graph(project, terms, request.signal).then((snapshot) => {
      if (request.signal.aborted) return;
      current.current?.requests.abort();
      current.current = {
        snapshot,
        terms,
        expanded: new Set(snapshot.edges.filter((edge) => edge.kind === "contains").map((edge) => edge.from)),
        pending: new Map(),
        requests: new AbortController(),
      };
      setLayout({ snapshot });
      setProjects((previous) => {
        const next = new Map(previous);
        for (const node of snapshot.nodes) {
          if (node.kind === "project") next.set(node.id.slice(2), node.label);
        }
        return next;
      });
      onError("");
    }).catch((error) => {
      if (!request.signal.aborted) onError(errorMessage(error));
    });
    return () => request.abort();
  }, [project, terms, refresh, onError]);

  useEffect(() => () => {
    current.current?.requests.abort();
    current.current = null;
  }, []);

  const expand = useCallback(async (id: string, origin?: Point) => {
    const session = current.current;
    if (!session?.snapshot.nodes.some((node) => node.id === id)) return false;
    if (session.expanded.has(id)) return true;
    const pending = session.pending.get(id);
    if (pending) return pending;

    const request = api.revision(id, session.terms, session.requests.signal).then((items) => {
      if (current.current !== session) return false;
      const { snapshot } = session;
      const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
      const edgeIds = new Set(snapshot.edges.map(edgeKey));
      session.snapshot = {
        ...snapshot,
        nodes: [...snapshot.nodes, ...items.nodes.filter((node) => !nodeIds.has(node.id))],
        edges: [...snapshot.edges, ...items.edges.filter((edge) => !edgeIds.has(edgeKey(edge)))],
      };
      session.expanded.add(id);
      setLayout({ snapshot: session.snapshot, origin });
      return true;
    }).catch((error) => {
      if (current.current === session) onError(errorMessage(error));
      return false;
    }).finally(() => session.pending.delete(id));
    session.pending.set(id, request);
    return request;
  }, [onError]);

  const toggle = useCallback((id: string, origin: Point) => {
    const session = current.current;
    if (!session?.expanded.delete(id)) {
      void expand(id, origin);
      return;
    }
    const { snapshot } = session;
    const removed = new Set(snapshot.edges.filter((edge) => edge.kind === "contains" && edge.from === id).map((edge) => edge.to));
    const edges = snapshot.edges.filter((edge) => !removed.has(edge.from) && !removed.has(edge.to));
    const terms = new Set(edges.filter((edge) => edge.kind === "mentions").map((edge) => edge.to));
    session.snapshot = {
      ...snapshot,
      edges,
      nodes: snapshot.nodes.filter((node) => !removed.has(node.id) && (node.kind !== "term" || terms.has(node.id))),
    };
    setLayout({ snapshot: session.snapshot });
  }, [expand]);

  return { layout, projects, expand, toggle };
}
