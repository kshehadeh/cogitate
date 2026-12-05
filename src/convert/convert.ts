import type { AgentSession } from "../acp/client";
import { hashSource } from "../canonical";
import { verify } from "../lint";
import { normalizeInput, normalizeText, parse } from "../parse";
import { seal } from "../seal";
import type { Block, Diagnostic, SourceKind } from "../types";
import { classificationPrompt, extractTag, initialPrompt, repairPrompt, TAGS, type PromptSource } from "./instructions";

export interface Provenance {
  source: string;
  sourceFile: string | null;
  sourceSha256: string;
  convertedBy: string;
  kind?: SourceKind;
}

const OWNED_META = ["cogitate", "kind", "source", "source-file", "source-sha256", "converted-by"];

/** Rewrites front matter with provenance and replaces any check section with the conversion's own. */
export function applyProvenance(docText: string, p: Provenance): string {
  const src = normalizeInput(docText).trim() + "\n";
  const lines = src.split("\n");
  const { document } = parse(src);
  const kind = p.kind ?? (document.meta.kind === "informational" ? "informational" : "task-oriented");
  if (document.check) lines.splice(document.check.line - 1, document.check.endLine - document.check.line + 1);

  const meta: [string, string][] = [];
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      for (const l of lines.slice(1, end)) {
        const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(l.trim());
        const key = m?.[1]?.toLowerCase();
        if (key && !OWNED_META.includes(key) && !meta.some(([k]) => k === key)) meta.push([key, normalizeText(m![2]!)]);
      }
      body = lines.slice(end + 1);
    }
  }
  const front: [string, string][] = [
    ["cogitate", "0.2"],
    ["kind", kind],
    ...meta,
    ["source", normalizeText(p.source)],
    ...(p.sourceFile ? ([["source-file", p.sourceFile]] as [string, string][]) : []),
    ["source-sha256", p.sourceSha256],
    ["converted-by", normalizeText(p.convertedBy)],
  ];
  return [
    "---",
    ...front.map(([k, v]) => `${k}: ${v}`),
    "---",
    "",
    body.join("\n").trim(),
    "",
    "# check",
    kind === "informational" ? "require: summary, facts, relationships" : "require: goal",
    "grounding: required",
    "",
  ].join("\n");
}

function collectIds(text: string): Set<string> {
  const ids = new Set<string>();
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind !== "item") continue;
      if (b.id) ids.add(b.id);
      walk(b.children);
    }
  };
  const { document } = parse(text);
  walk(document.preamble);
  for (const s of document.sections) walk(s.blocks);
  return ids;
}

export function diffIds(before: string, after: string): { added: string[]; removed: string[] } {
  const a = collectIds(before);
  const b = collectIds(after);
  return {
    added: [...b].filter((id) => !a.has(id)).sort(),
    removed: [...a].filter((id) => !b.has(id)).sort(),
  };
}

export interface ConvertOptions {
  session: AgentSession;
  source: PromptSource;
  /** Where the source came from, and the path of its saved copy relative to the output document. */
  provenance: { source: string; sourceFile: string | null };
  existing?: string;
  maxAttempts?: number;
  log?: (line: string) => void;
}

export interface ConvertResult {
  ok: boolean;
  /** Sealed document on success; the last unsealed candidate (or null) on failure. */
  document: string | null;
  hash: string | null;
  sourceText: string | null;
  attempts: number;
  diagnostics: Diagnostic[];
  problems: string[];
  idChanges: { added: string[]; removed: string[] } | null;
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const log = opts.log ?? (() => {});
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  let sourceText = opts.source.mode === "text" ? opts.source.text : null;

  log(`classifying ${opts.provenance.source} with ${opts.session.agentName}`);
  let kind: SourceKind | null = null;
  let classification = await opts.session.prompt(classificationPrompt(opts.source));
  for (let attempt = 1; ; attempt++) {
    if (opts.source.mode === "fetch") {
      const fetched = extractTag(classification, TAGS.source);
      if (fetched?.trim()) sourceText = fetched;
    }
    const classified = extractTag(classification, TAGS.kind)?.trim();
    const problems: string[] = [];
    if (classified !== "informational" && classified !== "task-oriented") {
      problems.push(`Reply with <${TAGS.kind}>informational</${TAGS.kind}> or <${TAGS.kind}>task-oriented</${TAGS.kind}>.`);
    }
    if (sourceText === null) problems.push(`Return the retrieved source text in a <${TAGS.source}> block before classifying it.`);
    if (problems.length === 0) {
      kind = classified as SourceKind;
      break;
    }
    if (attempt >= maxAttempts) {
      return { ok: false, document: null, hash: null, sourceText, attempts: attempt, diagnostics: [], problems, idChanges: null };
    }
    const source: PromptSource = sourceText === null ? opts.source : {
      mode: "text", label: opts.provenance.source, text: sourceText,
    };
    classification = await opts.session.prompt(classificationPrompt(source) + "\n\nFix these problems:\n" + problems.join("\n"));
  }
  log(`source kind: ${kind}`);
  log(`attempt 1: asking ${opts.session.agentName} to convert ${opts.provenance.source}`);
  const source: PromptSource = { mode: "text", label: opts.provenance.source, text: sourceText! };
  let reply = await opts.session.prompt(initialPrompt(source, opts.existing, kind));

  for (let attempt = 1; ; attempt++) {
    const problems: string[] = [];
    let diagnostics: Diagnostic[] = [];
    let candidate: string | null = null;

    const body = extractTag(reply, TAGS.document);
    if (body === null || !body.trim()) problems.push(`The reply did not contain a <${TAGS.document}> block.`);
    if (sourceText === null) problems.push(`The reply did not contain the retrieved source text in a <${TAGS.source}> block.`);

    if (body?.trim() && sourceText !== null) {
      candidate = applyProvenance(body, {
        ...opts.provenance,
        sourceSha256: hashSource(sourceText),
        convertedBy: opts.session.agentName,
        kind,
      });
      log(`attempt ${attempt}: validating document`);
      const result = verify(candidate, { source: sourceText });
      diagnostics = result.diagnostics;
      if (result.ok) {
        const sealed = seal(candidate);
        log(`attempt ${attempt}: document passed validation`);
        return {
          ok: true,
          document: sealed.output,
          hash: sealed.hash,
          sourceText,
          attempts: attempt,
          diagnostics,
          problems: [],
          idChanges: opts.existing ? diffIds(opts.existing, sealed.output) : null,
        };
      }
    }

    const errors = diagnostics.filter((d) => d.severity === "error");
    log(`attempt ${attempt}: ${problems.length + errors.length} problem(s)`);
    if (attempt >= maxAttempts) {
      return { ok: false, document: candidate, hash: null, sourceText, attempts: attempt, diagnostics, problems, idChanges: null };
    }
    log(`attempt ${attempt + 1}: sending problems back to the agent`);
    reply = await opts.session.prompt(repairPrompt(problems, errors, candidate));
  }
}
