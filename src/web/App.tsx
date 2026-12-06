import { useCallback, useEffect, useRef, useState } from "react";
import type { GraphHandle, PositionedNode } from "../memory/graph-render";
import type { GraphViewNode } from "../memory/graph-view";
import { api, errorMessage, type ContextEntry, type SearchResult } from "./api";
import { GraphCanvas } from "./GraphCanvas";
import { PreviewDialog } from "./PreviewDialog";
import { Sidebar } from "./Sidebar";
import { useMemoryGraph } from "./useMemoryGraph";

export function App() {
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [terms, setTerms] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<GraphViewNode | null>(null);
  const [focus, setFocus] = useState<{ id: string; temporary?: boolean } | null>(null);
  const [search, setSearch] = useState<{ results?: SearchResult[]; error?: string }>({});
  const [contexts, setContexts] = useState<{ entries?: ContextEntry[]; error?: string }>({});
  const selection = useRef(0);
  const handle = useRef<GraphHandle | null>(null);
  const { layout, projects, expand, toggle } = useMemoryGraph(project, terms, refresh, setError);

  useEffect(() => {
    const request = new AbortController();
    api.contexts(request.signal).then(({ contexts }) => {
      if (!request.signal.aborted) setContexts({ entries: contexts });
    }).catch((error) => {
      if (!request.signal.aborted) setContexts({ error: errorMessage(error) });
    });
    return () => request.abort();
  }, [refresh]);

  useEffect(() => {
    setSearch({});
    const term = query.trim();
    if (!term) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      api.search(term, project, request.signal).then((results) => {
        if (!request.signal.aborted) setSearch({ results });
      }).catch((error) => {
        if (!request.signal.aborted) setSearch({ error: errorMessage(error) });
      });
    }, 200);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [query, project, refresh]);

  useEffect(() => {
    if (!focus?.temporary) return;
    const timer = setTimeout(() => setFocus(null), 1200);
    return () => clearTimeout(timer);
  }, [focus]);

  const clearFocus = useCallback(() => {
    selection.current++;
    setFocus(null);
  }, []);

  const toggleRevision = useCallback((node: PositionedNode) => {
    if (node.kind !== "revision") return;
    clearFocus();
    toggle(node.id, { x: node.x, y: node.y });
  }, [clearFocus, toggle]);

  async function focusResult(result: SearchResult) {
    const revision = handle.current?.nodes.find((node) => node.id === result.revision);
    if (!revision) return;
    const request = ++selection.current;
    const expanded = await expand(revision.id, { x: revision.x, y: revision.y });
    if (expanded && request === selection.current) setFocus({ id: result.item.id });
  }

  function focusContext(context: ContextEntry) {
    if (!handle.current) return;
    if (!context.revisionIds.length) {
      setError(`${context.input} is not in memory yet; convert or run it first.`);
      return;
    }
    const node = handle.current.nodes.find((node) => node.kind === "revision" && context.revisionIds.includes(node.id));
    if (!node) {
      setError(`${context.input} is not in the current view (check the project filter).`);
      return;
    }
    selection.current++;
    setError("");
    setFocus({ id: node.id, temporary: true });
  }

  return (
    <>
      <Sidebar query={query} project={project} terms={terms} projects={projects}
        results={search.results ?? null} searchError={search.error ?? ""}
        contexts={contexts.entries ?? null} contextError={contexts.error ?? ""}
        onQuery={(value) => { clearFocus(); setQuery(value); }}
        onProject={(value) => { clearFocus(); setProject(value); }}
        onTerms={(value) => { clearFocus(); setTerms(value); }}
        onRefresh={() => { clearFocus(); setRefresh((value) => value + 1); }}
        onResult={focusResult} onContext={focusContext} />
      <GraphCanvas layout={layout} handle={handle} query={query} focus={focus} error={error}
        onClick={toggleRevision} onPreview={setPreview} />
      {preview && <PreviewDialog key={preview.id} node={preview} onClose={() => setPreview(null)} />}
    </>
  );
}
