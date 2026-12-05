import { createHash } from "node:crypto";
import { normalizeInput } from "./parse";
import type { Block, CogDocument } from "./types";

export const CANONICAL_FORMAT = "cogitate/0.2";

export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

function canonicalBlock(b: Block): CanonicalValue {
  switch (b.kind) {
    case "item":
      return {
        kind: "item",
        marker: b.marker,
        done: b.done,
        id: b.id,
        text: b.text,
        refs: b.refs,
        anchors: b.anchors,
        inferred: b.inferred,
        children: b.children.map(canonicalBlock),
      };
    case "text":
      return { kind: "text", text: b.text, refs: b.refs };
    case "code":
      return { kind: "code", lang: b.lang, code: b.code };
    case "heading":
      return { kind: "heading", level: b.level, text: b.text };
  }
}

/** Canonical form of a document. Line numbers and the check section are excluded. */
export function canonicalize(doc: CogDocument): CanonicalValue {
  return {
    format: CANONICAL_FORMAT,
    meta: { ...doc.meta },
    preamble: doc.preamble.map(canonicalBlock),
    sections: doc.sections.map((s) => ({ name: s.name, blocks: s.blocks.map(canonicalBlock) })),
  };
}

/** RFC 8785 (JCS) serialization. Canonical values only contain strings, booleans, null and small integers. */
export function jcs(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(value[k]!)}`).join(",")}}`;
}

export function hashDocument(doc: CogDocument): string {
  return createHash("sha256").update(jcs(canonicalize(doc)), "utf8").digest("hex");
}

/** Hash of a source document after input normalization (BOM, line endings, NFC). */
export function hashSource(source: string): string {
  return createHash("sha256").update(normalizeInput(source), "utf8").digest("hex");
}

/**
 * Normalization used to match anchors against a source: typographic quotes become ASCII,
 * Markdown emphasis characters are dropped, whitespace collapses, and case is folded.
 */
export function normalizeForMatch(s: string): string {
  return normalizeInput(s)
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201F]/g, '"')
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
