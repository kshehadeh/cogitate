import { basename, dirname } from "node:path";
import { displayPath } from "../store";
import type { Graph, Row } from "./engine";
import { LOCATION_FIELDS, searchFolderMap, sourceCitation, sourceLocation } from "./folder-map";
import graphRenderJs from "./graph-render.js" with { type: "text" };
import viewerHtml from "./viewer.html" with { type: "text" };

export interface GraphViewNode {
  id: string;
  kind: "project" | "revision" | "item" | "term";
  label: string;
  /** Shown on hover: the full details. */
  title: string;
  section?: string;
}

export interface GraphViewEdge {
  from: string;
  to: string;
  kind: "indexed" | "related" | "contains" | "refers" | "mentions" | "implementation";
  label?: string;
  evidence?: string;
}

export interface GraphSnapshot {
  generatedAt: string;
  nodes: GraphViewNode[];
  edges: GraphViewEdge[];
}

export interface GraphViewDetail {
  items: boolean;
  terms: boolean;
}

const truncate = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

const MARKER_SYMBOL: Record<string, string> = { must: "!", prefer: "~", uncertain: "?" };

/** Stored conversions are all named context.cog.md; the readable name is the store folder. */
const docLabel = (doc: string) => {
  const base = basename(doc);
  return base === "context.cog.md" ? basename(dirname(doc)) : base;
};

/** Long roots draw as their last two segments; the tooltip keeps the full path. */
const shortProject = (root: string) => {
  const parts = displayPath(root).split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : displayPath(root);
};

/**
 * Reads the memory graph for drawing. By default only projects and document revisions appear,
 * linked where their items share distinctive identifiers; items and terms are opt-in detail.
 */
export function snapshotGraph(graph: Graph, detail: GraphViewDetail): GraphSnapshot {
  const nodes: GraphViewNode[] = [];
  const edges: GraphViewEdge[] = [];

  for (const row of graph.query("MATCH (p:Project) RETURN p.root AS root ORDER BY p.root")) {
    const root = row.root as string;
    nodes.push({ id: `p:${root}`, kind: "project", label: shortProject(root), title: `project\n${root}` });
  }
  const revisions = graph.query(
    `MATCH (p:Project)-[:INDEXED]->(r:Revision)
     OPTIONAL MATCH (m:MapPart) WHERE m.id = r.id
     RETURN p.root AS project, r.id AS id, r.doc AS doc, r.hash AS hash, r.kind AS kind, r.scope AS scope,
            r.source AS source, r.capturedAt AS capturedAt, m.name AS name ORDER BY r.doc`,
  );
  for (const row of revisions) {
    const about = [row.kind, row.scope && `scope: ${row.scope}`, row.source && `source: ${row.source}`].filter(Boolean).join("; ");
    nodes.push({
      id: row.id as string,
      kind: "revision",
      label: truncate((row.name as string) || docLabel(row.doc as string), 40),
      title: `${displayPath(row.doc as string)}\nproject: ${displayPath(row.project as string)}\nsha256:${row.hash}\ncaptured: ${row.capturedAt}${about ? `\n${about}` : ""}`,
    });
    edges.push({ from: `p:${row.project as string}`, to: row.id as string, kind: "indexed" });
  }

  // Documents relate through the distinctive identifiers their items share.
  const termsByRevision = new Map<string, Set<string>>();
  for (const row of graph.query("MATCH (i:Item)-[:MENTIONS]->(t:Term) RETURN i.rev AS rev, t.name AS term")) {
    const list = termsByRevision.get(row.rev as string) ?? new Set<string>();
    list.add(row.term as string);
    termsByRevision.set(row.rev as string, list);
  }
  const withTerms = [...termsByRevision.keys()].sort();
  for (let a = 0; a < withTerms.length; a++) {
    for (let b = a + 1; b < withTerms.length; b++) {
      const shared = [...termsByRevision.get(withTerms[a]!)!].filter((t) => termsByRevision.get(withTerms[b]!)!.has(t)).sort();
      if (shared.length) edges.push({ from: withTerms[a]!, to: withTerms[b]!, kind: "related", label: truncate(shared.join(", "), 60) });
    }
  }

  if (detail.items) {
    const items = graph.query(
      `MATCH (r:Revision)-[:CONTAINS]->(i:Item)
       OPTIONAL MATCH (loc:MapLocation) WHERE loc.id = i.id
       RETURN ${ITEM_FIELDS}, ${LOCATION_FIELDS} ORDER BY i.doc, i.line`,
    );
    for (const row of items) {
      nodes.push(itemNode(row));
      edges.push({ from: row.rev as string, to: row.id as string, kind: "contains" });
    }
    for (const row of graph.query("MATCH (a:Item)-[:REFERS_TO]->(b:Item) RETURN a.id AS f, b.id AS t")) {
      edges.push({ from: row.f as string, to: row.t as string, kind: "refers" });
    }
    if (detail.terms) {
      addTerms(nodes, edges, graph.query("MATCH (i:Item)-[:MENTIONS]->(t:Term) RETURN i.id AS item, t.name AS name ORDER BY t.name"));
    }
    edges.push(...implementationEdges(graph, ""));
  } else {
    for (const row of graph.query(
      `MATCH (a:Item)-[e:MAP_LINK]->(b:Item) WHERE a.rev <> b.rev
       RETURN DISTINCT a.rev AS f, b.rev AS t, e.kind AS kind ORDER BY f, t, kind`,
    )) {
      edges.push({ from: row.f as string, to: row.t as string, kind: "implementation", label: row.kind as string });
    }
  }

  return { generatedAt: new Date().toISOString(), nodes, edges };
}

/** One item node, shared by the full snapshot and per-revision expansion. */
function itemNode(row: Row): GraphViewNode {
  const ref = (row.ref as string) || null;
  const marker = MARKER_SYMBOL[row.marker as string] ?? "";
  const location = sourceLocation(row);
  return {
    id: row.id as string,
    kind: "item",
    section: row.section as string,
    label: truncate(`${marker}${ref ? ` [${ref}]` : ""} ${row.text as string}`, 48),
    title: `${row.section}, ${location ? sourceCitation(location) : `line ${row.line}`}\n${row.text as string}${row.quote ? `\nquoted: "${row.quote as string}"` : row.inferred ? "\ninferred" : ""}`,
  };
}

const ITEM_FIELDS = "i.id AS id, i.rev AS rev, i.ref AS ref, i.section AS section, i.text AS text, i.marker AS marker, i.quote AS quote, i.inferred AS inferred, i.line AS line";

function implementationEdges(graph: Graph, rev: string): GraphViewEdge[] {
  return graph.query(
    `MATCH (a:Item)-[e:MAP_LINK]->(b:Item), (loc:MapLocation)
     WHERE loc.id = e.evidence AND ($rev = '' OR a.rev = $rev OR b.rev = $rev)
     RETURN a.id AS f, b.id AS t, e.kind AS kind, ${LOCATION_FIELDS}`,
    { rev },
  ).map((row) => ({
    from: row.f as string, to: row.t as string, kind: "implementation", label: row.kind as string,
    evidence: sourceCitation(sourceLocation(row)!),
  }));
}

function addTerms(nodes: GraphViewNode[], edges: GraphViewEdge[], rows: Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name as string;
    if (!seen.has(name)) {
      seen.add(name);
      nodes.push({ id: `t:${name}`, kind: "term", label: name, title: `shared identifier\n${name}` });
    }
    edges.push({ from: row.item as string, to: `t:${name}`, kind: "mentions" });
  }
}

/** The items of one revision with their contains and reference edges; drives expand-on-demand. */
export function snapshotRevisionItems(graph: Graph, revId: string, terms = false): { nodes: GraphViewNode[]; edges: GraphViewEdge[] } {
  const nodes: GraphViewNode[] = [];
  const edges: GraphViewEdge[] = [];
  for (const row of graph.query(
    `MATCH (r:Revision {id: $rev})-[:CONTAINS]->(i:Item)
     OPTIONAL MATCH (loc:MapLocation) WHERE loc.id = i.id
     RETURN ${ITEM_FIELDS}, ${LOCATION_FIELDS} ORDER BY i.line`, { rev: revId },
  )) {
    nodes.push(itemNode(row));
    edges.push({ from: revId, to: row.id as string, kind: "contains" });
  }
  edges.push(...implementationEdges(graph, revId));
  const here = new Set(nodes.map((n) => n.id));
  for (const row of graph.query("MATCH (a:Item)-[:REFERS_TO]->(b:Item) WHERE a.rev = $rev RETURN a.id AS f, b.id AS t", { rev: revId })) {
    if (here.has(row.t as string)) edges.push({ from: row.f as string, to: row.t as string, kind: "refers" });
  }
  if (terms) {
    addTerms(nodes, edges, graph.query(
      "MATCH (i:Item)-[:MENTIONS]->(t:Term) WHERE i.rev = $rev RETURN i.id AS item, t.name AS name ORDER BY t.name",
      { rev: revId },
    ));
  }
  return { nodes, edges };
}

/** Searches item text and evidence even when the corresponding revisions are collapsed. */
export function searchGraphItems(graph: Graph, query: string, project: string) {
  const mapped = searchFolderMap(graph, project, query, 25, false).map(({ rev, row }) =>
    ({ revision: rev, document: row.scope as string, item: itemNode(row) }));
  const contexts = graph.query(
    `MATCH (r:Revision)-[:CONTAINS]->(i:Item)
     OPTIONAL MATCH (m:MapPart) WHERE m.id = r.id
     WITH r, i, m
     WHERE ($project = '' OR r.project = $project)
       AND m.id IS NULL
       AND (lower(i.text) CONTAINS $query OR lower(i.quote) CONTAINS $query
         OR lower(i.ref) CONTAINS $query)
     RETURN ${ITEM_FIELDS}, r.doc AS doc ORDER BY r.doc, i.line LIMIT 50`,
    { project, query: query.toLowerCase() },
  ).map((row) => ({ revision: row.rev as string, document: docLabel(row.doc as string), item: itemNode(row) }));
  return [...mapped, ...contexts].slice(0, 50);
}

/** Keeps only one project's nodes and the edges between them; terms cut off from their items are dropped. */
export function filterToProject(snapshot: GraphSnapshot, project: string): GraphSnapshot {
  const root = `p:${project}`;
  const keep = new Set([root]);
  for (const e of snapshot.edges) {
    if (e.kind === "indexed" && e.from === root) keep.add(e.to);
  }
  for (const e of snapshot.edges) {
    if (e.kind === "contains" && keep.has(e.from)) keep.add(e.to);
  }
  for (const e of snapshot.edges) {
    if (e.kind === "mentions" && keep.has(e.from)) keep.add(e.to);
  }
  const edges = snapshot.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  return { ...snapshot, nodes: snapshot.nodes.filter((n) => keep.has(n.id)), edges };
}
/** A self-contained interactive page: no network, no dependencies. */
export function renderGraphHtml(snapshot: GraphSnapshot): string {
  return viewerHtml
    .replace("__GRAPH_DATA__", () => JSON.stringify(snapshot).replace(/<\//g, "<\\/"))
    .replace("__GRAPH_RENDER_JS__", () => graphRenderJs);
}
