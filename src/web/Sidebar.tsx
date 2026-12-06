import type { ContextEntry, SearchResult } from "./api";

type Props = {
  query: string;
  project: string;
  terms: boolean;
  projects: Map<string, string>;
  results: SearchResult[] | null;
  searchError: string;
  contexts: ContextEntry[] | null;
  contextError: string;
  onQuery: (query: string) => void;
  onProject: (project: string) => void;
  onTerms: (terms: boolean) => void;
  onRefresh: () => void;
  onResult: (result: SearchResult) => void;
  onContext: (context: ContextEntry) => void;
};

function ago(iso: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 90) return "just now";
  const minutes = seconds / 60;
  if (minutes < 90) return `${Math.round(minutes)}m ago`;
  const hours = minutes / 60;
  if (hours < 36) return `${Math.round(hours)}h ago`;
  const days = hours / 24;
  if (days < 60) return `${Math.round(days)}d ago`;
  return iso.slice(0, 10);
}

export function Sidebar(props: Props) {
  return (
    <aside id="sidebar">
      <h1 className="brand"><span className="brand-mark" aria-hidden="true">c.</span>cogitate</h1>
      <div id="controls">
        <input type="search" id="search" aria-label="Search memory" maxLength={200}
          placeholder="search the graph…" value={props.query} onChange={(event) => props.onQuery(event.target.value)} />
        <select id="project" aria-label="Filter by project" value={props.project} onChange={(event) => props.onProject(event.target.value)}>
          <option value="">all projects</option>
          {[...props.projects].map(([root, label]) => <option key={root} value={root}>{label}</option>)}
        </select>
        <label><input type="checkbox" id="terms" checked={props.terms} onChange={(event) => props.onTerms(event.target.checked)} /> show shared identifiers</label>
        <button type="button" id="refresh" onClick={props.onRefresh}>Refresh</button>
      </div>
      <div id="search-results" aria-live="polite" hidden={!props.query.trim()}>
        {props.searchError || (props.results?.length === 0 && "No matching items.")}
        {props.results?.map((result) => (
          <button type="button" key={result.item.id} className="context" title={result.item.title} onClick={() => props.onResult(result)}>
            {result.item.label} · {result.document}
          </button>
        ))}
      </div>
      <div id="contexts">
        <h2 className="section-label">Recent contexts</h2>
        {props.contextError && `Could not load contexts: ${props.contextError}`}
        {props.contexts?.length === 0 && <div className="empty-contexts">No stored contexts yet.</div>}
        {props.contexts?.map((context) => (
          <button type="button" key={context.dir} className="context"
            title={context.context + (context.task ? `\n${context.task}` : "")} onClick={() => props.onContext(context)}>
            <span className="name">{context.input}</span>
            <span className="sub">
              {context.status} · {ago(context.activity)}{context.revisionIds.length ? "" : " · not in memory"}
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
