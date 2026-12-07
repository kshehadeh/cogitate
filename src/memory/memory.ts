import { closeSync, existsSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { hashDocument } from "../canonical";
import { parse } from "../parse";
import { contextHome, displayPath } from "../store";
import type { Block, CogDocument } from "../types";
import { openGraph, type Graph, type Row } from "./engine";
import { FOLDER_SCHEMA, LOCATION_FIELDS, searchFolderMap, sourceCitation, sourceLocation, type SourceLocation } from "./folder-map";
import { mapWords, type MapLink } from "./folder-build";

/** The single memory graph shared by every project. Enabled once by `cogitate memory init`. */
export interface MemoryStore {
  dir: string;
  graph: string;
  config: string;
}

interface MemoryConfig {
  createdAt: string;
}

export interface RecalledRevision {
  /** Root of the project the revision was indexed from. */
  project: string;
  path: string;
  hash: string;
  kind: string;
  scope: string;
  source: string;
  capturedAt: string;
}

export interface RecalledItem {
  /** The item id inside its document, such as f1, or null for unlabeled items and paragraphs. */
  ref: string | null;
  section: string;
  text: string;
  marker: string;
  quote: string;
  inferred: boolean;
  line: number;
  /** Identifiers this item shares with the current context. */
  matched: string[];
  /** How a linked item connects to a matched one. */
  link: { relation: "cites" | "cited by"; ref: string } |
    { relation: MapLink["kind"]; ref: string; direction: "incoming" | "outgoing"; location: SourceLocation } | null;
  location?: SourceLocation;
  /** False for items recalled from another project. */
  local: boolean;
  revision: RecalledRevision;
}

export interface Recall {
  project: string;
  items: RecalledItem[];
}

const MAX_SEEDS = 6;
const MAX_ITEMS = 12;
/** Identifiers mentioned by more items than this are too common to explain a match. */
const MAX_TERM_ITEMS = 25;
const SECTION_RANK: Record<string, number> = { decisions: 0, constraints: 1, inconsistencies: 2, facts: 3, relationships: 4, open: 5 };

/** The Git root containing cwd, or cwd itself outside Git, with symlinks resolved. */
export function projectRoot(cwd = process.cwd()): string {
  let top = "";
  try {
    const git = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd, stdout: "pipe", stderr: "ignore" });
    if (git.exitCode === 0) top = git.stdout.toString().trim();
  } catch {
    // Git is not installed; use the directory itself.
  }
  return realpathSync(top || cwd);
}

export function memoryStore(): MemoryStore {
  const dir = join(contextHome(), "memory");
  return { dir, graph: join(dir, "graph.lbug"), config: join(dir, "config.json") };
}

/** The memory store, if memory has been enabled. */
export function enabledMemory(): MemoryStore | null {
  const store = memoryStore();
  return existsSync(store.config) ? store : null;
}

const SCHEMA = [
  "CREATE NODE TABLE IF NOT EXISTS Project(root STRING, PRIMARY KEY(root))",
  "CREATE NODE TABLE IF NOT EXISTS Revision(id STRING, project STRING, doc STRING, hash STRING, kind STRING, scope STRING, source STRING, capturedAt STRING, PRIMARY KEY(id))",
  "CREATE NODE TABLE IF NOT EXISTS Item(id STRING, rev STRING, project STRING, doc STRING, ref STRING, section STRING, text STRING, marker STRING, quote STRING, inferred BOOLEAN, line INT64, PRIMARY KEY(id))",
  "CREATE NODE TABLE IF NOT EXISTS Term(name STRING, PRIMARY KEY(name))",
  "CREATE REL TABLE IF NOT EXISTS INDEXED(FROM Project TO Revision)",
  "CREATE REL TABLE IF NOT EXISTS CONTAINS(FROM Revision TO Item)",
  "CREATE REL TABLE IF NOT EXISTS REFERS_TO(FROM Item TO Item)",
  "CREATE REL TABLE IF NOT EXISTS MENTIONS(FROM Item TO Term)",
  ...FOLDER_SCHEMA,
];

/** Enables memory for every project. Returns created: false when it already was. */
export async function initMemory(): Promise<{ store: MemoryStore; created: boolean }> {
  const store = memoryStore();
  const created = !enabledMemory();
  const graph = await openMemory(store);
  graph.close();
  if (created) {
    const config: MemoryConfig = { createdAt: new Date().toISOString() };
    await Bun.write(store.config, JSON.stringify(config, null, 2) + "\n");
  }
  return { store, created };
}

const LOCK_WAIT_MS = 5000;
/** Grace period for locks from older versions that did not record the owner. */
const LOCK_STALE_MS = 60_000;

function staleLock(path: string): boolean {
  const owner = Number(readFileSync(path, "utf8"));
  if (!Number.isSafeInteger(owner) || owner <= 0) return Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS;
  try {
    process.kill(owner, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The engine does not lock its file against other processes, so cogitate does. */
async function lock(path: string): Promise<() => void> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeFileSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(path);
        } catch {
          // Already removed as stale by another process.
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      // An older build may still be publishing a large map.
      if (staleLock(path)) unlinkSync(path);
    } catch {
      // Released meanwhile.
    }
    if (Date.now() > deadline) throw new Error("memory is in use by another cogitate process");
    await Bun.sleep(50);
  }
}

/** Opens the memory graph for exclusive use until close(). Keep it open briefly. */
export async function openMemory(store: MemoryStore): Promise<Graph> {
  await mkdir(store.dir, { recursive: true });
  const release = await lock(`${store.graph}.lock`);
  let graph: Graph;
  try {
    graph = await openGraph(store.graph);
  } catch (e) {
    release();
    throw e;
  }
  const close = () => {
    try {
      graph.close();
    } finally {
      release();
    }
  };
  try {
    for (const statement of SCHEMA) graph.query(statement);
  } catch (e) {
    close();
    throw e;
  }
  return { query: graph.query, close };
}

const TOKEN_RE = /[A-Za-z0-9][\w./-]*[A-Za-z0-9]/g;
const CODE_RE = /`([^`\n]+)`/g;

function distinctive(token: string): boolean {
  if (!/[A-Za-z]/.test(token) || /^https?$/i.test(token)) return false;
  if (/^[A-Z][A-Z0-9]+-\d+$/.test(token)) return true; // ticket key
  if (token.includes("_")) return true; // snake_case
  if (/[a-z][A-Z]/.test(token)) return true; // camelCase
  if (token.includes("/")) return token.includes(".") || token.split("/").length >= 3; // path
  return /^[\w-]{2,}\.[A-Za-z][A-Za-z0-9]{0,5}$/.test(token); // file name
}

/** Identifiers specific enough that sharing one suggests two texts concern the same thing. */
export function distinctiveTerms(text: string): string[] {
  const terms = new Set<string>();
  for (const m of text.matchAll(CODE_RE)) {
    const code = m[1]!.trim();
    if (code.length >= 2 && code.length <= 80) terms.add(code.toLowerCase());
  }
  for (const m of text.replace(/https?:\/\/\S+/g, " ").matchAll(TOKEN_RE)) {
    if (distinctive(m[0])) terms.add(m[0].toLowerCase());
  }
  return [...terms];
}

interface FlatItem {
  ref: string | null;
  section: string;
  text: string;
  marker: string;
  quote: string;
  inferred: boolean;
  line: number;
  refs: string[];
}

function flatten(doc: CogDocument): FlatItem[] {
  const out: FlatItem[] = [];
  const visit = (section: string, blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "item") {
        out.push({
          ref: b.id,
          section,
          text: b.text,
          marker: b.marker ?? "",
          quote: b.anchors.join(" / "),
          inferred: b.inferred,
          line: b.line,
          refs: b.refs,
        });
        visit(section, b.children);
      } else if (b.kind === "text") {
        out.push({ ref: null, section, text: b.text, marker: "", quote: "", inferred: false, line: b.line, refs: b.refs });
      }
    }
  };
  visit("preamble", doc.preamble);
  for (const s of doc.sections) visit(s.name, s.blocks);
  return out;
}

export type IndexOutcome = "indexed" | "unchanged";

/**
 * Makes a validated context the document's only revision for this project. The same file indexed
 * from two projects is kept once per project. Repeating an index is a no-op.
 */
export function indexContext(graph: Graph, project: string, path: string, text: string, now = new Date()): IndexOutcome {
  const doc = realpathSync(path);
  const parsed = parse(text).document;
  const hash = hashDocument(parsed);
  const current = graph.query("MATCH (r:Revision) WHERE r.project = $project AND r.doc = $doc RETURN r.hash AS hash", { project, doc });
  if (current.length === 1 && current[0]!.hash === hash) return "unchanged";

  const rev = `${project}|${doc}@${hash}`;
  const items = flatten(parsed);
  const ids = new Map<string, string>();
  const keyed = items.map((item) => {
    const local = item.ref && !ids.has(item.ref) ? item.ref : `@${item.line}`;
    const id = `${rev}#${local}`;
    if (item.ref && !ids.has(item.ref)) ids.set(item.ref, id);
    return { item, id };
  });

  graph.query("BEGIN TRANSACTION");
  try {
    graph.query("MATCH (i:Item) WHERE i.project = $project AND i.doc = $doc DETACH DELETE i", { project, doc });
    graph.query("MATCH (r:Revision) WHERE r.project = $project AND r.doc = $doc DETACH DELETE r", { project, doc });
    graph.query("MERGE (:Project {root: $project})", { project });
    graph.query(
      `MATCH (p:Project {root: $project})
       CREATE (p)-[:INDEXED]->(:Revision {id: $id, project: $project, doc: $doc, hash: $hash, kind: $kind, scope: $scope, source: $source, capturedAt: $at})`,
      {
        id: rev,
        project,
        doc,
        hash,
        kind: parsed.meta.kind ?? "",
        scope: parsed.meta.scope ?? "",
        source: parsed.meta["source-file"] ?? parsed.meta.source ?? "",
        at: now.toISOString(),
      },
    );
    for (const { item, id } of keyed) {
      graph.query(
        `MATCH (r:Revision {id: $rev})
         CREATE (r)-[:CONTAINS]->(:Item {id: $id, rev: $rev, project: $project, doc: $doc, ref: $ref, section: $section, text: $text, marker: $marker, quote: $quote, inferred: $inferred, line: $line})`,
        { rev, id, project, doc, ref: item.ref ?? "", section: item.section, text: item.text, marker: item.marker, quote: item.quote, inferred: item.inferred, line: item.line },
      );
      for (const name of distinctiveTerms(item.text)) {
        graph.query("MERGE (:Term {name: $name})", { name });
        graph.query("MATCH (i:Item {id: $id}), (t:Term {name: $name}) CREATE (i)-[:MENTIONS]->(t)", { id, name });
      }
    }
    for (const { item, id } of keyed) {
      for (const ref of item.refs) {
        const target = ids.get(ref);
        if (target && target !== id) graph.query("MATCH (a:Item {id: $a}), (b:Item {id: $b}) CREATE (a)-[:REFERS_TO]->(b)", { a: id, b: target });
      }
    }
    graph.query("MATCH (t:Term) WHERE NOT EXISTS { MATCH (t)<-[:MENTIONS]-(:Item) } DELETE t");
    graph.query("COMMIT");
  } catch (e) {
    try {
      graph.query("ROLLBACK");
    } catch {
      // The failed statement may already have ended the transaction.
    }
    throw e;
  }
  return "indexed";
}

const ITEM_FIELDS =
  "i.id AS id, i.ref AS ref, i.section AS section, i.text AS text, i.marker AS marker, i.quote AS quote, i.inferred AS inferred, i.line AS line, " +
  "r.project AS project, r.doc AS documentPath, r.hash AS hash, r.kind AS kind, r.scope AS scope, r.source AS source, r.capturedAt AS capturedAt";

function toItem(row: Row, project: string, matched: string[], link: RecalledItem["link"]): RecalledItem {
  return {
    ref: (row.ref as string) || null,
    section: row.section as string,
    text: row.text as string,
    marker: row.marker as string,
    quote: row.quote as string,
    inferred: Boolean(row.inferred),
    line: Number(row.line),
    matched,
    link,
    local: row.project === project,
    revision: {
      project: row.project as string,
      path: row.documentPath as string,
      hash: row.hash as string,
      kind: row.kind as string,
      scope: row.scope as string,
      source: row.source as string,
      capturedAt: row.capturedAt as string,
    },
  };
}

/** Rank question matches across both kinds of memory, then bring in one hop of explicit evidence. */
export function retrieveForQuestion(graph: Graph, project: string, question: string, allProjects = false): RecalledItem[] {
  const words = new Set(mapWords(question.replace(/\b(?:did|why|tell|me)\b/gi, " ")));
  const identifiers = distinctiveTerms(question);
  if (!words.size && !identifiers.length) return [];

  const rows = graph.query(
    `MATCH (r:Revision)-[:CONTAINS]->(i:Item)
     OPTIONAL MATCH (loc:MapLocation) WHERE loc.id = i.id
     WITH r, i, loc
     WHERE $allProjects OR r.project = $project
       OR (loc.id IS NOT NULL AND starts_with($project, loc.root + $sep))
     RETURN ${ITEM_FIELDS}, ${LOCATION_FIELDS}`,
    { allProjects, project, sep },
  );
  const frequency = new Map<string, number>();
  const candidates = rows.map((row) => {
    const path = row.documentPath as string;
    const title = row.root ? (row.text as string).split(" — ", 1)[0] : row.scope;
    // The source path for a mapped finding is separate from its revision's component path.
    const location = sourceLocation(row);
    const heading = `${title ?? ""} ${row.ref ?? ""} ${basename(path)} ${location?.path ?? ""}`;
    const text = `${row.text} ${row.quote} ${heading}`;
    const headingWords = new Set(mapWords(heading));
    const matched = mapWords(text).filter((word) => words.has(word));
    for (const word of matched) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    const relativePath = path.startsWith(`${row.project}${sep}`) ? path.slice(String(row.project).length + 1) : path;
    const storedIdentifiers = identifiers.length ? new Set(distinctiveTerms(`${text} ${path} ${relativePath}`)) : null;
    const exact = identifiers.filter((term) => storedIdentifiers?.has(term));
    return { row, headingWords, matched, exact };
  }).filter(({ matched, exact }) => matched.length || exact.length);

  const ranked = candidates.map(({ row, headingWords, matched, exact }) => ({
    row,
    matched: [...new Set([...exact, ...matched])],
    score: exact.length * 5 + matched.reduce((score, word) =>
      score + (headingWords.has(word) ? 1.8 : 1) * (1 + Math.log((rows.length + 1) / frequency.get(word)!)), 0),
  })).sort((a, b) =>
    b.score - a.score ||
    Number(b.row.project === project) - Number(a.row.project === project) ||
    String(b.row.capturedAt).localeCompare(String(a.row.capturedAt)) ||
    String(a.row.id).localeCompare(String(b.row.id)));

  const items: RecalledItem[] = [];
  const seeds: string[] = [];
  const seen = new Set<string>();
  const add = (row: Row, matched: string[], link: RecalledItem["link"]): boolean => {
    if (items.length >= MAX_ITEMS) return false;
    const location = sourceLocation(row);
    const key = JSON.stringify([location ? join(location.root, location.path) : row.documentPath, row.line, location?.end, row.text]);
    if (seen.has(key)) return false;
    seen.add(key);
    const item = toItem(row, project, matched, link);
    if (location) item.location = location;
    items.push(item);
    return true;
  };

  for (const { row, matched } of ranked) {
    if (seeds.length >= MAX_SEEDS) break;
    if (add(row, matched, null)) seeds.push(row.id as string);
  }
  if (!seeds.length) return items;

  const byId = new Map(rows.map((row) => [row.id as string, row]));
  for (const relation of ["REFERS_TO", "MAP_LINK"] as const) {
    const mapFields = relation === "MAP_LINK" ? ", e.kind AS kind, e.evidence AS evidence" : "";
    const edges = graph.query(
      `MATCH (a:Item)-[e:${relation}]->(b:Item)
       WHERE a.id IN $seeds OR b.id IN $seeds
       RETURN a.id AS origin, b.id AS target${mapFields} ORDER BY a.id, b.id${relation === "MAP_LINK" ? ", e.kind" : ""}`,
      { seeds },
    );
    for (const seed of seeds) {
      const row = byId.get(seed)!;
      const seedLocation = sourceLocation(row);
      let added = 0;
      for (const edge of edges) {
        if (added >= 2 || items.length >= MAX_ITEMS) break;
        if (edge.origin !== seed && edge.target !== seed) continue;
        const outgoing = edge.origin === seed;
        const other = byId.get((outgoing ? edge.target : edge.origin) as string);
        if (!other) continue;
        const evidence = byId.get(edge.evidence as string);
        const evidenceLocation = evidence && sourceLocation(evidence);
        if (relation === "MAP_LINK" && (!seedLocation || !evidenceLocation)) continue;
        const link: RecalledItem["link"] = seedLocation && evidenceLocation ? {
          relation: edge.kind as MapLink["kind"], ref: sourceCitation(seedLocation),
          direction: outgoing ? "outgoing" : "incoming", location: evidenceLocation,
        } : { relation: outgoing ? "cited by" : "cites", ref: (row.ref as string) || `line ${row.line}` };
        if (add(other, [], link)) added++;
      }
    }
  }
  for (const { row, matched } of ranked) {
    if (items.length >= MAX_ITEMS) break;
    add(row, matched, null);
  }
  return items;
}

/**
 * Items from other documents that share distinctive identifiers with this one, plus the items they
 * are explicitly linked to. Matches from `project` come first; other projects fill the remaining
 * slots. Returns nothing when no identifier is shared.
 */
export function recall(graph: Graph, project: string, path: string, text: string): Recall {
  const doc = existsSync(path) ? realpathSync(path) : path;
  const items = flatten(parse(text).document);
  const task = items.filter((i) => i.section === "goal" || i.section === "tasks").map((i) => i.text).join(" ");
  const mapped = searchFolderMap(graph, project, task || items.map((i) => i.text).join(" ")).map((hit) => hit.item);
  const terms = [...new Set(items.flatMap((i) => distinctiveTerms(i.text)))];
  return { project, items: [...mapped, ...recallContexts(graph, project, doc, terms, MAX_ITEMS - mapped.length)] };
}

function recallContexts(graph: Graph, project: string, doc: string, terms: string[], limit: number): RecalledItem[] {
  if (terms.length === 0) return [];

  const hits = graph.query(
    "MATCH (t:Term)<-[:MENTIONS]-(i:Item) WHERE t.name IN $terms RETURN t.name AS term, i.id AS id, i.doc AS doc, i.project AS project",
    { terms },
  );
  // A file indexed from several projects is the same evidence; prefer this project's copy.
  const localDocs = new Set(hits.filter((h) => h.project === project).map((h) => h.doc as string));
  const termCounts = new Map<string, number>();
  for (const h of hits) termCounts.set(h.term as string, (termCounts.get(h.term as string) ?? 0) + 1);
  const matches = new Map<string, string[]>();
  for (const h of hits) {
    if (h.doc === doc || termCounts.get(h.term as string)! > MAX_TERM_ITEMS) continue;
    if (h.project !== project && localDocs.has(h.doc as string)) continue;
    const list = matches.get(h.id as string) ?? [];
    list.push(h.term as string);
    matches.set(h.id as string, list);
  }
  if (matches.size === 0) return [];

  const fetch = (id: string) => graph.query(`MATCH (r:Revision)-[:CONTAINS]->(i:Item {id: $id}) RETURN ${ITEM_FIELDS}`, { id })[0];
  const seeds = [...matches.entries()]
    .map(([id, matched]) => ({ row: fetch(id)!, matched: matched.sort() }))
    .filter((s) => s.row)
    .sort((a, b) =>
      Number(b.row.project === project) - Number(a.row.project === project) ||
      b.matched.length - a.matched.length ||
      (SECTION_RANK[a.row.section as string] ?? 9) - (SECTION_RANK[b.row.section as string] ?? 9) ||
      String(a.row.id).localeCompare(String(b.row.id)))
    .slice(0, MAX_SEEDS);

  const seen = new Set<string>();
  const items: RecalledItem[] = [];
  const add = (row: Row, matched: string[], link: RecalledItem["link"]) => {
    if (items.length >= limit || seen.has(row.id as string)) return;
    seen.add(row.id as string);
    items.push(toItem(row, project, matched, link));
  };
  const label = (row: Row) => (row.ref as string) || `line ${row.line}`;
  const linked = (id: string, outgoing: boolean) =>
    graph.query(
      outgoing
        ? `MATCH (s:Item {id: $id})-[:REFERS_TO]->(i:Item)<-[:CONTAINS]-(r:Revision) RETURN ${ITEM_FIELDS} ORDER BY i.line`
        : `MATCH (s:Item {id: $id})<-[:REFERS_TO]-(i:Item)<-[:CONTAINS]-(r:Revision) RETURN ${ITEM_FIELDS} ORDER BY i.line`,
      { id },
    );

  for (const s of seeds) add(s.row, s.matched, null);
  for (const s of seeds) {
    const citing = linked(s.row.id as string, false);
    for (const row of citing) add(row, [], { relation: "cites", ref: label(s.row) });
    for (const row of linked(s.row.id as string, true)) add(row, [], { relation: "cited by", ref: label(s.row) });
    // What a citing item (such as a decision) itself rests on.
    for (const c of citing) {
      for (const row of linked(c.id as string, true)) add(row, [], { relation: "cited by", ref: label(c) });
    }
  }
  return items;
}

const MARKERS: Record<string, string> = { must: "! ", prefer: "~ ", uncertain: "? " };

/** Groups recalled items by the revision they came from, this project's revisions first. */
export function revisionsOf(r: Recall): { revision: RecalledRevision; local: boolean; items: RecalledItem[] }[] {
  const groups = new Map<string, { revision: RecalledRevision; local: boolean; items: RecalledItem[] }>();
  for (const item of r.items) {
    const key = `${item.revision.project}|${item.revision.path}@${item.revision.hash}`;
    const group = groups.get(key) ?? { revision: item.revision, local: item.local, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(b.local) - Number(a.local));
}

/** Plain-text brief of recalled evidence, citing each item's project, document, revision, and line. */
export function renderRecall(r: Recall): string {
  const out: string[] = [];
  for (const { revision, local, items } of revisionsOf(r)) {
    const origin = items[0]?.location ? `mapped folder: ${displayPath(items[0].location.root)}` :
      local ? "this project" : `another project: ${displayPath(revision.project)}`;
    const about = [revision.kind, revision.scope && `scope: ${revision.scope}`, revision.source && `source: ${revision.source}`].filter(Boolean).join("; ");
    out.push(`### ${displayPath(revision.path)} (${origin}; revision sha256:${revision.hash.slice(0, 12)}, captured ${revision.capturedAt.slice(0, 10)}${about ? `; ${about}` : ""})`);
    for (const i of items) {
      const matches = i.matched.map((m) => `\`${m}\``).join(", ");
      const why = i.link && "direction" in i.link
        ? `${i.link.direction === "outgoing" ? `${i.link.ref} → ${i.link.relation} → here` : `here → ${i.link.relation} → ${i.link.ref}`}; evidence: ${sourceCitation(i.link.location)}`
        : i.link ? `${i.link.relation} ${i.link.ref}` : i.location ? `matched ${matches}` : `shares ${matches}`;
      const provenance = i.quote ? `; quoted: "${i.quote}"` : i.inferred ? "; inferred" : "";
      const at = i.location ? sourceCitation(i.location) : `line ${i.line}`;
      out.push(`- ${MARKERS[i.marker] ?? ""}${i.ref ? `[${i.ref}] ` : ""}${i.text.replace(/\s+/g, " ")} (${i.section}, ${at}; ${why}${provenance})`);
    }
    out.push("");
  }
  return out.join("\n").trim();
}
