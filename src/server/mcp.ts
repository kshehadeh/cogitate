import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { hashSource } from "../canonical";
import { SUPPORTED_VERSION, verify } from "../lint";
import { renderQuestionEvidence } from "../memory/ask";
import type { Graph } from "../memory/engine";
import { enabledMemory, openMemory, retrieveForQuestion, indexContext, type MemoryStore } from "../memory/memory";
import { normalizeText } from "../parse";
import { seal } from "../seal";
import { VERSION } from "../version";

async function withMemory<T>(fn: (graph: Graph, store: MemoryStore) => T | Promise<T>): Promise<T> {
  const store = enabledMemory();
  if (!store) throw new Error("Memory is not enabled; run cogitate memory init.");
  const graph = await openMemory(store);
  try {
    return await fn(graph, store);
  } finally {
    graph.close();
  }
}

async function saveMemory(project: string, text: string, format: "text" | "cogitate") {
  // A paragraph keeps plain text from being parsed as Cogitate headings or item anchors.
  const input = format === "cogitate" ? text :
    `---\ncogitate: ${SUPPORTED_VERSION}\n---\n\n# notes\nNote: ${normalizeText(text)}\n\n# check\nrefs: ignore\n`;
  const checked = verify(input);
  if (!checked.ok) {
    const errors = checked.diagnostics.filter((d) => d.severity === "error").slice(0, 5);
    throw new Error(errors.map((d) => `Line ${d.line} (${d.code}): ${d.message}`).join("\n"));
  }
  const { document } = checked;
  if (document.meta.cogitate !== SUPPORTED_VERSION) throw new Error(`Expected cogitate: ${SUPPORTED_VERSION} in the document front matter.`);
  const blocks = [...document.preamble, ...document.sections.flatMap((section) => section.blocks)];
  if (!blocks.some((block) => (block.kind === "item" || block.kind === "text") && block.text)) {
    throw new Error("The document must contain at least one text paragraph or item.");
  }
  const { output, hash } = seal(input);

  return withMemory(async (graph, store) => {
    const dir = join(store.dir, "notes");
    const path = join(dir, `${hashSource(output)}.cog.md`);
    const created = !(await Bun.file(path).exists());
    if (created) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // Use immutable files so existing citations stay valid. Publish the file before indexing it.
      const temporary = `${path}.tmp`;
      try {
        await writeFile(temporary, output, { mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    }
    try {
      return { status: indexContext(graph, project, path, output), project, path, hash };
    } catch (error) {
      if (created) await unlink(path).catch(() => {});
      throw error;
    }
  });
}

const textResult = (text: string) => ({ content: [{ type: "text" as const, text }] });

export async function runMemoryMcp(project: string): Promise<void> {
  const server = new McpServer({ name: "cogitate", version: VERSION }, {
    instructions: "Store project knowledge with memory_add. Use memory_query to retrieve historical evidence and cite its sources.",
  });
  server.registerTool("memory_add", {
    description: "Save a note or a Cogitate document in this project's memory. Submitting identical content again is a no-op.",
    inputSchema: {
      text: z.string().trim().min(1).max(32_768).describe("Plain note text, or an entire Cogitate document if format is cogitate."),
      format: z.enum(["text", "cogitate"]).default("text").describe("Use text for a plain note or cogitate for a structured .cog.md document."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ text, format }) => {
    const saved = await saveMemory(project, text, format);
    return { ...textResult(JSON.stringify(saved)), structuredContent: saved };
  });
  server.registerTool("memory_query", {
    description: "Retrieve ranked, cited evidence from this project's saved notes, indexed contexts, and folder maps. Returns evidence for you to interpret.",
    inputSchema: {
      query: z.string().trim().min(1).max(2_000).describe("Natural-language question, keywords, ticket key, symbol, or path."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ query }) => {
    const items = await withMemory((graph) => retrieveForQuestion(graph, project, query));
    return textResult(items.length ? renderQuestionEvidence(items, 1600) : "No matching evidence in this project's memory.");
  });

  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 512 * 1024 });
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  server.server.onclose = stop;
  process.stdin.once("end", stop);
  try {
    await server.connect(transport);
    if (!process.stdin.readableEnded) await stopped;
  } finally {
    process.stdin.off("end", stop);
    await server.close();
  }
}
