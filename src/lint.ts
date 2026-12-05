import { hashDocument, hashSource, normalizeForMatch } from "./canonical";
import { parse } from "./parse";
import type { Block, CogDocument, Diagnostic, ItemBlock } from "./types";

export const KNOWN_SECTIONS = new Set([
  "goal",
  "summary",
  "context",
  "facts",
  "relationships",
  "inconsistencies",
  "constraints",
  "decisions",
  "tasks",
  "open",
  "notes",
]);
export const GROUNDED_SECTIONS = new Set(["summary", "facts", "relationships", "inconsistencies", "constraints", "decisions", "tasks", "open"]);
export const SUPPORTED_VERSION = "0.2";
const KNOWN_CHECK_KEYS = new Set(["require", "refs", "sha256", "grounding"]);

export interface LintOptions {
  /** Source text the document was derived from; enables anchor and source-sha256 checks. */
  source?: string | null;
}

function* walkItems(blocks: Block[]): Generator<ItemBlock> {
  for (const b of blocks) {
    if (b.kind !== "item") continue;
    yield b;
    yield* walkItems(b.children);
  }
}

function* walkReferencing(blocks: Block[]): Generator<{ refs: string[]; line: number }> {
  for (const b of blocks) {
    if (b.kind === "text") yield b;
    if (b.kind === "item") {
      yield b;
      yield* walkReferencing(b.children);
    }
  }
}

export function lint(doc: CogDocument, options: LintOptions = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const error = (code: string, message: string, line: number) => out.push({ severity: "error", code, message, line });
  const warn = (code: string, message: string, line: number) => out.push({ severity: "warning", code, message, line });

  const version = doc.meta["cogitate"];
  if (version === undefined) warn("L006", `front matter has no "cogitate" version`, 1);
  else if (version !== SUPPORTED_VERSION) warn("L011", `unsupported version "${version}" (expected ${SUPPORTED_VERSION})`, 1);

  const allBlocks = [doc.preamble, ...doc.sections.map((s) => s.blocks)];

  const ids = new Map<string, ItemBlock>();
  for (const blocks of allBlocks) {
    for (const item of walkItems(blocks)) {
      if (!item.id) continue;
      const prev = ids.get(item.id);
      if (prev) error("L001", `duplicate id [${item.id}] (first defined on line ${prev.line})`, item.line);
      else ids.set(item.id, item);
    }
  }

  const seen = new Map<string, number>();
  for (const s of doc.sections) {
    if (!KNOWN_SECTIONS.has(s.name) && !s.name.startsWith("x-")) {
      warn("L005", `unknown section "${s.name}" (prefix custom sections with "x-")`, s.line);
    }
    const first = seen.get(s.name);
    if (first !== undefined) warn("L009", `section "${s.name}" repeats (first on line ${first})`, s.line);
    else seen.set(s.name, s.line);
    if (s.blocks.length === 0) warn("L007", `section "${s.name}" is empty`, s.line);
  }

  const kind = doc.meta.kind;
  if (kind !== undefined && kind !== "informational" && kind !== "task-oriented") {
    error("L016", `kind must be informational or task-oriented (got "${kind}")`, 1);
  }
  if (kind === "informational") {
    const expected = ["summary", "facts", "relationships"];
    if (expected.some((name, i) => doc.sections[i]?.name !== name)) {
      error("L017", "informational documents must begin with summary, facts, relationships, in that order", 1);
    }
    for (const s of doc.sections) {
      if (s.name === "goal" || s.name === "tasks") error("L017", `informational documents must not contain "${s.name}"`, s.line);
      if (s.name === "facts") {
        for (const item of walkItems(s.blocks)) {
          if (!item.id) error("L019", "informational facts must have ids so relationships can refer to them", item.line);
        }
      }
    }
    const facts = new Set(doc.sections.filter((s) => s.name === "facts")
      .flatMap((s) => [...walkItems(s.blocks)]).map((item) => item.id).filter((id) => id !== null));
    for (const s of doc.sections) {
      if (s.name !== "relationships" && s.name !== "inconsistencies") continue;
      for (const item of walkItems(s.blocks)) {
        if (item.refs.filter((ref) => facts.has(ref)).length < 2) {
          error("L018", `${s.name} items must reference at least two distinct facts`, item.line);
        }
      }
    }
  }

  const check = new Map<string, { value: string; line: number }>();
  for (const e of doc.check?.entries ?? []) {
    if (!KNOWN_CHECK_KEYS.has(e.key)) warn("L010", `unknown check key "${e.key}"`, e.line);
    else if (check.has(e.key)) warn("L010", `duplicate check key "${e.key}"`, e.line);
    else check.set(e.key, e);
  }

  const refsMode = check.get("refs")?.value ?? "resolve";
  if (!["resolve", "warn", "ignore"].includes(refsMode)) {
    warn("L010", `refs must be resolve, warn or ignore (got "${refsMode}")`, check.get("refs")!.line);
  }
  if (refsMode !== "ignore") {
    for (const blocks of allBlocks) {
      for (const b of walkReferencing(blocks)) {
        for (const ref of b.refs) {
          if (ids.has(ref)) continue;
          const msg = `unresolved reference [${ref}]`;
          if (refsMode === "warn") warn("L002", msg, b.line);
          else error("L002", msg, b.line);
        }
      }
    }
  }

  for (const s of doc.sections) {
    if (s.name !== "decisions") continue;
    for (const item of walkItems(s.blocks)) {
      for (const ref of item.refs) {
        if (ids.get(ref)?.marker === "uncertain") {
          warn("L008", `decision${item.id ? ` [${item.id}]` : ""} relies on uncertain [${ref}]`, item.line);
        }
      }
    }
  }

  const require = check.get("require");
  if (require) {
    const names = require.value.split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
    for (const name of names) {
      if (!seen.has(name)) error("L003", `required section "${name}" is missing`, require.line);
    }
  }

  const grounding = check.get("grounding");
  if (grounding && !["required", "optional"].includes(grounding.value)) {
    warn("L010", `grounding must be required or optional (got "${grounding.value}")`, grounding.line);
  }
  if (grounding?.value === "required") {
    for (const s of doc.sections) {
      if (!GROUNDED_SECTIONS.has(s.name)) continue;
      for (const item of walkItems(s.blocks)) {
        if (item.anchors.length === 0 && !item.inferred) {
          error("L014", `item${item.id ? ` [${item.id}]` : ""} has no source anchor (add << "quote" or << inferred)`, item.line);
        }
      }
    }
  }

  const anchored = allBlocks.flatMap((blocks) => [...walkItems(blocks)]).filter((i) => i.anchors.length > 0);
  const sourceSha = doc.meta["source-sha256"];
  if (options.source != null) {
    const haystack = normalizeForMatch(options.source);
    for (const item of anchored) {
      for (const quote of item.anchors) {
        const needle = normalizeForMatch(quote);
        if (!needle) error("L012", `empty source anchor`, item.line);
        else if (!haystack.includes(needle)) error("L012", `anchor not found in source: "${quote}"`, item.line);
      }
    }
    if (sourceSha !== undefined && sourceSha.toLowerCase() !== hashSource(options.source)) {
      error("L013", `source-sha256 does not match the source (source is ${hashSource(options.source)})`, 1);
    }
  } else if (anchored.length > 0 || sourceSha !== undefined) {
    warn("L015", `source not available; anchors and source-sha256 were not verified`, 1);
  }

  const sha = check.get("sha256");
  if (sha) {
    const expected = sha.value.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) {
      error("L004", `sha256 must be 64 hex characters`, sha.line);
    } else {
      const actual = hashDocument(doc);
      if (actual !== expected) error("L004", `content hash mismatch (document is ${actual})`, sha.line);
    }
  }

  return out.sort((a, b) => a.line - b.line || a.code.localeCompare(b.code));
}

/** Parse and lint in one step; diagnostics are sorted by line. */
export function verify(input: string, options: LintOptions = {}) {
  const { document, diagnostics } = parse(input);
  const all = [...diagnostics, ...lint(document, options)].sort((a, b) => a.line - b.line || a.code.localeCompare(b.code));
  return { document, diagnostics: all, ok: !all.some((d) => d.severity === "error") };
}
