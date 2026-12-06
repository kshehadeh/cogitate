import type { GraphSnapshot, GraphViewNode } from "../memory/graph-view";
import type { RecentEntry } from "../store";

export type ContextEntry = RecentEntry & { context: string; revisionIds: string[] };
export type SearchResult = { revision: string; document: string; item: GraphViewNode };
export type Preview = { title: string; detail: string; html: string; quote?: string };

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${response.status}`);
  }
  return response.json();
}

export const api = {
  contexts: (signal: AbortSignal) => get<{ contexts: ContextEntry[] }>("/api/contexts", signal),
  graph(project: string, terms: boolean, signal: AbortSignal) {
    const params = new URLSearchParams({ detail: terms ? "terms" : "collapsed" });
    if (project) params.set("project", project);
    return get<GraphSnapshot>(`/api/graph?${params}`, signal);
  },
  revision(id: string, terms: boolean, signal: AbortSignal) {
    const params = new URLSearchParams({ terms: String(terms) });
    return get<Pick<GraphSnapshot, "nodes" | "edges">>(`/api/revision/${encodeURIComponent(id)}/items?${params}`, signal);
  },
  search(query: string, project: string, signal: AbortSignal) {
    const params = new URLSearchParams({ q: query, project });
    return get<SearchResult[]>(`/api/search?${params}`, signal);
  },
  preview(node: GraphViewNode, signal: AbortSignal) {
    const params = new URLSearchParams({ kind: node.kind, id: node.id });
    return get<Preview>(`/api/preview?${params}`, signal);
  },
};

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
