import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { hashDocument } from "../canonical";
import { parse } from "../parse";
import type { Graph } from "../memory/engine";
import { LOCATION_FIELDS, sourceCitation, sourceLocation } from "../memory/folder-map";
import { filterToProject, searchGraphItems, snapshotGraph, snapshotRevisionItems, type GraphViewDetail } from "../memory/graph-view";
import { enabledMemory, openMemory, projectRoot, recall } from "../memory/memory";
import { recentEntries } from "../store";
import { VERSION } from "../version";
import { dashboardResponse } from "./dashboard";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2) + "\n", { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** Opens the memory graph for one request and closes it immediately, like the CLI does. */
async function withMemory<T>(fn: (graph: Graph) => T | Promise<T>): Promise<Response> {
  const store = enabledMemory();
  if (!store) return json({ error: "memory is not enabled; run cogitate memory init" }, 503);
  const graph = await openMemory(store);
  try {
    const result = await fn(graph);
    return result instanceof Response ? result : json(result);
  } finally {
    graph.close();
  }
}

function detailFor(detail: string): GraphViewDetail {
  return { items: detail === "items" || detail === "terms", terms: detail === "terms" };
}

async function contexts(): Promise<Response> {
  const entries = await recentEntries();
  const indexed = new Map<string, string[]>();
  const store = enabledMemory();
  if (store) {
    try {
      const graph = await openMemory(store);
      try {
        for (const row of graph.query("MATCH (r:Revision) RETURN r.doc AS doc, r.id AS id ORDER BY r.id")) {
          const doc = row.doc as string;
          indexed.set(doc, [...(indexed.get(doc) ?? []), row.id as string]);
        }
      } finally {
        graph.close();
      }
    } catch {
      // Memory unreadable right now; the context list still works without it.
    }
  }
  return json({
    contexts: entries.map((e) => {
      const context = join(e.dir, "context.cog.md");
      let doc = context;
      try {
        doc = realpathSync(context);
      } catch {
        // Not on disk anymore.
      }
      return { ...e, context, revisionIds: indexed.get(doc) ?? [] };
    }),
  });
}

function renderMarkdown(markdown: string): string {
  return Bun.markdown.html(markdown, { noHtmlBlocks: true, noHtmlSpans: true });
}

async function preview(kind: string, id: string): Promise<Response> {
  return withMemory(async (graph) => {
    if (kind === "item") {
      const [item] = graph.query(
        `MATCH (i:Item {id: $id}) OPTIONAL MATCH (loc:MapLocation) WHERE loc.id = i.id
         RETURN i.section AS section, i.ref AS ref, i.text AS text, i.quote AS quote, i.line AS line, i.inferred AS inferred, ${LOCATION_FIELDS}`,
        { id },
      );
      if (!item) return json({ error: "This item is no longer indexed. Refresh the graph." }, 404);
      const location = sourceLocation(item);
      return json({
        title: item.ref ? `[${item.ref}] ${item.section}` : item.section,
        detail: `${location ? `${sourceCitation(location)} · ${location.root}` : `Line ${item.line}`}${item.inferred ? " · inferred" : ""}`,
        html: location ? `<p>${Bun.escapeHTML(item.text as string)}</p>` : renderMarkdown(item.text as string),
        quote: item.quote || undefined,
      });
    }

    const [part] = graph.query(
      `MATCH (m:MapPart {id: $id}), (r:Revision {id: $id})
       RETURN m.name AS name, m.root AS root, r.kind AS kind, r.capturedAt AS capturedAt`,
      { id },
    );
    if (part) {
      const items = snapshotRevisionItems(graph, id).nodes;
      return json({
        title: part.name,
        detail: `${part.kind} · ${part.root} · ${part.capturedAt}`,
        html: items.length ? `<ul>${items.map((item) => `<li>${Bun.escapeHTML(item.title.replace(/\n/g, " — "))}</li>`).join("")}</ul>` :
          "No findings for this component.",
      });
    }

    const [revision] = graph.query("MATCH (r:Revision {id: $id}) RETURN r.doc AS doc, r.hash AS hash", { id });
    if (!revision) return json({ error: "This revision is no longer indexed. Refresh the graph." }, 404);
    const path = revision.doc as string;
    if (!(await stat(path).catch(() => null))?.isFile()) {
      return json({ error: "The indexed context file is unavailable." }, 404);
    }
    const markdown = await readFile(path, "utf8");
    if (hashDocument(parse(markdown).document) !== revision.hash) {
      return json({ error: "The context file has changed. Index it again to preview the new revision." }, 409);
    }
    return json({
      title: basename(path) === "context.cog.md" ? basename(dirname(path)) : basename(path),
      detail: path,
      html: renderMarkdown(markdown.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/, "")),
    });
  });
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const dashboard = await dashboardResponse(path);
  if (dashboard) return dashboard;
  if (path === "/api/health") return json({ ok: true, version: VERSION, memory: enabledMemory() !== null });
  if (path === "/api/contexts") return contexts();
  if (path === "/api/graph") {
    return withMemory((graph) => {
      let snapshot = snapshotGraph(graph, detailFor(url.searchParams.get("detail") ?? "collapsed"));
      const project = url.searchParams.get("project");
      if (project) snapshot = filterToProject(snapshot, project);
      return snapshot;
    });
  }
  if (path === "/api/preview") {
    const kind = url.searchParams.get("kind");
    const id = url.searchParams.get("id");
    if ((kind !== "revision" && kind !== "item") || !id) {
      return json({ error: "Provide an indexed revision or item ID." }, 400);
    }
    return preview(kind, id);
  }
  if (path === "/api/search") {
    const query = url.searchParams.get("q")?.trim() ?? "";
    if (!query || query.length > 200) return json({ error: "q must contain 1 to 200 characters" }, 400);
    return withMemory((graph) => searchGraphItems(graph, query, url.searchParams.get("project") ?? ""));
  }
  if (path.startsWith("/api/revision/") && path.endsWith("/items")) {
    const id = decodeURIComponent(path.slice("/api/revision/".length, -"/items".length));
    return withMemory((graph) => snapshotRevisionItems(graph, id, url.searchParams.get("terms") === "true"));
  }
  if (path === "/api/recall") {
    const file = url.searchParams.get("path");
    if (!file) return json({ error: "the path query parameter is required" }, 400);
    const abs = resolve(file);
    if (!abs.endsWith(".cog.md")) return json({ error: "path must name a .cog.md file" }, 400);
    if (!(await stat(abs).catch(() => null))?.isFile()) return json({ error: `file not found: ${file}` }, 404);
    const doc = realpathSync(abs);
    if (!doc.endsWith(".cog.md")) return json({ error: "path must resolve to a .cog.md file" }, 400);
    const text = await readFile(doc, "utf8");
    return withMemory((graph) => recall(graph, projectRoot(url.searchParams.get("cwd") ?? dirname(abs)), doc, text));
  }
  return json({ error: "not found" }, 404);
}

/** Serves the API and homepage on loopback. port 0 picks a free port, reported on the handle. */
export function startServer(options: { port: number; token: string; shutdown: () => void }) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port,
    async fetch(req, server) {
      const host = `127.0.0.1:${server.port}`;
      const origin = req.headers.get("origin");
      if ((req.headers.get("host") !== host && !(server.port === 80 && req.headers.get("host") === "127.0.0.1")) ||
          (origin && origin !== new URL(`http://${host}`).origin)) {
        return json({ error: "invalid host or origin" }, 403);
      }
      if (req.method !== "GET" && new URL(req.url).pathname !== "/_server/stop") {
        return json({ error: "method not allowed" }, 405);
      }
      if (new URL(req.url).pathname.startsWith("/_server/")) {
        if (req.headers.get("authorization") !== `Bearer ${options.token}`) return json({ error: "forbidden" }, 403);
        if (req.method === "GET" && new URL(req.url).pathname === "/_server/status") return json({ pid: process.pid });
        if (req.method === "POST" && new URL(req.url).pathname === "/_server/stop") {
          setTimeout(options.shutdown, 0);
          return json({ stopping: true });
        }
        return json({ error: "not found" }, 404);
      }
      try {
        return await route(req);
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    },
  });
  return { port: server.port!, stop: () => server.stop() };
}
