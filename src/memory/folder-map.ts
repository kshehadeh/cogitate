import { basename, join, sep } from "node:path";
import { mapWords, type FolderMap, type MapLink } from "./folder-build";
import { sha256, type FolderInput } from "./folder-input";
import type { Graph, Row } from "./engine";
import type { RecalledItem } from "./memory";

export const FOLDER_SCHEMA = [
  "CREATE NODE TABLE IF NOT EXISTS FolderMap(root STRING, hash STRING, PRIMARY KEY(root))",
  "CREATE NODE TABLE IF NOT EXISTS MapPart(id STRING, root STRING, name STRING, PRIMARY KEY(id))",
  "CREATE NODE TABLE IF NOT EXISTS MapLocation(id STRING, root STRING, path STRING, startLine INT64, endLine INT64, hash STRING, PRIMARY KEY(id))",
  "CREATE REL TABLE IF NOT EXISTS MAP_LINK(FROM Item TO Item, kind STRING, evidence STRING)",
];

export interface SourceLocation {
  root: string;
  path: string;
  start: number;
  end: number;
  hash: string;
}

export const LOCATION_FIELDS = "loc.root AS root, loc.path AS path, loc.startLine AS firstLine, loc.endLine AS lastLine, loc.hash AS sourceHash";

export function sourceLocation(row: Row): SourceLocation | undefined {
  if (!row.path || !row.root) return undefined;
  return { root: row.root as string, path: row.path as string, start: Number(row.firstLine), end: Number(row.lastLine), hash: row.sourceHash as string };
}

export function sourceCitation(location: SourceLocation): string {
  return `${location.path}:${location.start}${location.end === location.start ? "" : `-${location.end}`}`;
}

export function folderMapHash(graph: Graph, root: string): string | null {
  return (graph.query("MATCH (m:FolderMap {root: $root}) RETURN m.hash AS hash", { root })[0]?.hash as string | undefined) ?? null;
}

/** Publish all parts and links together. A failed refresh leaves the previous map intact. */
export function publishFolderMap(graph: Graph, input: FolderInput, map: FolderMap, project: string, expected: string | null): boolean {
  const { root, hash, mode } = input;
  const active = folderMapHash(graph, root);
  if (active === hash) return false;
  if (active !== expected) throw new Error("another build updated this folder; rerun memory build");
  const parts = new Set(input.files.map((file) => file.component));
  if (!parts.size) parts.add(".");
  const revisions = new Map<string, { id: string; doc: string }>();
  const ids = new Map<string, string>();
  const at = new Date().toISOString();
  graph.query("BEGIN TRANSACTION");
  try {
    const old = graph.query("MATCH (m:MapPart {root: $root}) RETURN m.id AS id", { root }).map((r) => r.id as string);
    if (old.length) {
      graph.query("MATCH (i:Item) WHERE i.rev IN $old DETACH DELETE i", { old });
      graph.query("MATCH (r:Revision) WHERE r.id IN $old DETACH DELETE r", { old });
      graph.query("MATCH (m:MapPart {root: $root}) DELETE m", { root });
      graph.query("MATCH (loc:MapLocation {root: $root}) DELETE loc", { root });
    }
    graph.query("MERGE (m:FolderMap {root: $root}) SET m.hash = $hash", { root, hash });
    graph.query("MERGE (:Project {root: $project})", { project });
    for (const part of parts) {
      const id = `map:${sha256(JSON.stringify([root, part, hash]))}`;
      const doc = join(root, part);
      revisions.set(part, { id, doc });
      graph.query(
        `MATCH (p:Project {root: $project})
         CREATE (p)-[:INDEXED]->(:Revision {id: $id, project: $project, doc: $doc, hash: $hash, kind: $mode, scope: $name, source: $root, capturedAt: $at}),
                (:MapPart {id: $id, root: $root, name: $name})`,
        { project, id, doc, hash, mode, name: part === "." ? basename(root) || root : part, root, at },
      );
    }
    for (const item of map.findings) {
      const revision = revisions.get(item.component)!;
      const id = `${revision.id}#${item.id}`;
      ids.set(item.id, id);
      graph.query(
        `MATCH (r:Revision {id: $rev})
         CREATE (r)-[:CONTAINS]->(:Item {id: $id, rev: $rev, project: $project, doc: $doc, ref: $ref, section: $kind, text: $text, marker: '', quote: '', inferred: $unknown, line: $firstLine}),
                (:MapLocation {id: $id, root: $root, path: $path, startLine: $firstLine, endLine: $lastLine, hash: $sourceHash})`,
        {
          rev: revision.id, id, project, doc: revision.doc, ref: item.id, kind: item.kind,
          text: `${item.title} — ${item.summary}`, unknown: item.kind === "unknown",
          root, path: item.path, firstLine: item.start, lastLine: item.end, sourceHash: item.hash,
        },
      );
    }
    for (const link of map.links) {
      graph.query(
        "MATCH (a:Item {id: $from}), (b:Item {id: $to}) CREATE (a)-[:MAP_LINK {kind: $kind, evidence: $evidence}]->(b)",
        { from: ids.get(link.from)!, to: ids.get(link.to)!, kind: link.kind, evidence: ids.get(link.evidence)! },
      );
    }
    graph.query("COMMIT");
  } catch (e) {
    try {
      graph.query("ROLLBACK");
    } catch {
      // A failing statement can already have rolled back.
    }
    throw e;
  }
  return true;
}

export interface MapResult {
  id: string;
  rev: string;
  row: Row;
  item: RecalledItem;
}

/** Rank ordinary words and identifiers only against maps visible to the current project. */
export function searchFolderMap(graph: Graph, project: string, query: string, limit = 6, followLinks = true): MapResult[] {
  const words = mapWords(query);
  if (!words.length) return [];
  const rows = graph.query(
    `MATCH (r:Revision)-[:CONTAINS]->(i:Item), (loc:MapLocation), (m:MapPart)
     WHERE i.id = loc.id AND r.id = m.id
       AND ($project = '' OR r.project = $project OR starts_with($project, loc.root + $sep))
     RETURN i.id AS id, i.rev AS rev, i.ref AS ref, i.section AS section, i.text AS text, i.inferred AS inferred,
            ${LOCATION_FIELDS}, r.project AS project, r.doc AS doc, r.hash AS hash, r.kind AS kind, m.name AS scope, r.capturedAt AS capturedAt`,
    { project, sep },
  );
  const frequency = new Map<string, number>();
  const queryWords = new Set(words);
  const candidates = rows.map((row) => {
    const text = row.text as string;
    const titleWords = new Set(mapWords(`${text.split(" — ", 1)[0]} ${row.path}`));
    const matched = mapWords(`${text} ${row.path}`).filter((word) => queryWords.has(word));
    for (const word of matched) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    return { row, matched, titleWords };
  }).filter(({ matched }) => matched.length);
  const phrase = query.trim().toLowerCase();
  const ranked = candidates.map(({ row, matched, titleWords }) => ({
    row,
    matched,
    score: matched.reduce((score, word) =>
      score + (titleWords.has(word) ? 1.8 : 1) * (1 + Math.log((rows.length + 1) / frequency.get(word)!)), 0) +
      ((row.text as string).toLowerCase().includes(phrase) || (row.path as string).toLowerCase() === phrase ? 3 : 0),
  })).sort((a, b) => b.score - a.score || String(b.row.capturedAt).localeCompare(String(a.row.capturedAt)) ||
    String(a.row.id).localeCompare(String(b.row.id)));

  const byId = new Map(rows.map((row) => [row.id as string, row]));
  const output: MapResult[] = [];
  const seen = new Set<string>();
  const add = (row: Row, matched: string[], link: RecalledItem["link"] = null) => {
    const location = sourceLocation(row)!;
    const key = `${join(location.root, location.path)}:${location.start}:${location.end}:${row.text}`;
    if (seen.has(key) || output.length >= limit) return;
    seen.add(key);
    output.push({
      id: row.id as string, rev: row.rev as string, row,
      item: {
        ref: row.ref as string, section: row.section as string, text: row.text as string, marker: "", quote: "",
        inferred: Boolean(row.inferred), line: location.start, matched, link, location, local: true,
        revision: {
          project: row.project as string, path: row.doc as string, hash: row.hash as string,
          kind: row.kind as string, scope: row.scope as string, source: location.root, capturedAt: row.capturedAt as string,
        },
      },
    });
  };
  const seedLimit = followLinks ? Math.ceil(limit / 2) : limit;
  for (const { row, matched } of ranked) {
    if (output.length >= seedLimit) break;
    add(row, matched);
  }
  if (followLinks && output.length) {
    const seeds = output.map((hit) => hit.id);
    const links = graph.query(
      `MATCH (a:Item)-[e:MAP_LINK]->(b:Item)
       WHERE a.id IN $seeds OR b.id IN $seeds
       RETURN a.id AS from, b.id AS to, e.kind AS kind, e.evidence AS evidence ORDER BY e.kind, a.id, b.id`,
      { seeds },
    );
    for (const seed of seeds) {
      for (const edge of links) {
        if (edge.from !== seed && edge.to !== seed) continue;
        const outgoing = edge.from === seed;
        const other = byId.get((outgoing ? edge.to : edge.from) as string);
        const evidence = byId.get(edge.evidence as string);
        const location = evidence && sourceLocation(evidence);
        if (other && location) {
          add(other, [], {
            relation: edge.kind as MapLink["kind"], ref: sourceCitation(sourceLocation(byId.get(seed)!)!),
            direction: outgoing ? "outgoing" : "incoming", location,
          });
        }
      }
    }
    for (const { row, matched } of ranked) add(row, matched);
  }
  return output;
}
