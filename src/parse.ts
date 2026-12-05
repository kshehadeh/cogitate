import type {
  Block,
  CodeBlock,
  CogDocument,
  Diagnostic,
  ItemBlock,
  Marker,
  ParseResult,
  Section,
  TextBlock,
} from "./types";

const ID = "[A-Za-z][A-Za-z0-9_.-]*";
const LEADING_ID_RE = new RegExp(`^\\[(${ID})\\](?!\\()(?:\\s+|$)`);
const REF_RE = new RegExp(`\\[(${ID})\\](?!\\()`, "g");
const CHECKBOX_RE = /^\[( |x|X)\](?:\s+|$)/;
const MARKER_RE = /^([!~?])(?:\s+|$)/;
const BULLET_RE = /^(?:[-*+]|\d+[.)])\s+(.*)$|^[-*+]$/;
const H1_RE = /^#\s+(.+?)(?:\s+#+)?$/;
const HN_RE = /^(#{2,6})\s+(.+?)(?:\s+#+)?$/;
const FENCE_OPEN_RE = /^(`{3,})\s*([^`]*)$/;
const KEY_VALUE_RE = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/;
const CHECK_ENTRY_RE = /^(?:[-*+]\s+)?([A-Za-z][\w-]*)\s*:\s*(.*)$/;

const MARKERS: Record<string, Marker> = { "!": "must", "~": "prefer", "?": "uncertain" };

// "x" is reserved so a checked task box `[x]` is never read as a reference.
const RESERVED_IDS = new Set(["x"]);

export function normalizeInput(src: string): string {
  return src.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").normalize("NFC");
}

export function normalizeText(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

const ANCHOR_TAIL_RE = /\s*<<\s*(?:"((?:[^"\\]|\\.)*)"|\u201C([^\u201D]*)\u201D|(inferred))\s*$/i;

/** Splits trailing `<< "quote"` / `<< inferred` anchors off normalized item text. */
export function splitAnchors(text: string): { text: string; anchors: string[]; inferred: boolean } {
  let rest = text;
  const anchors: string[] = [];
  let inferred = false;
  for (let m = ANCHOR_TAIL_RE.exec(rest); m; m = ANCHOR_TAIL_RE.exec(rest)) {
    if (m[3] !== undefined) inferred = true;
    else anchors.unshift(normalizeText(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]!));
    rest = rest.slice(0, m.index);
  }
  return { text: rest.trimEnd(), anchors, inferred };
}

export function extractRefs(text: string): string[] {
  const withoutCode = text.replace(/`[^`]*`/g, "");
  const refs: string[] = [];
  for (const m of withoutCode.matchAll(REF_RE)) {
    const id = m[1]!.toLowerCase();
    if (!RESERVED_IDS.has(id) && !refs.includes(id)) refs.push(id);
  }
  return refs;
}

function expandLeadingTabs(line: string): string {
  const m = /^[\t ]*/.exec(line)![0];
  return m.replace(/\t/g, "    ") + line.slice(m.length);
}

function stripIndent(line: string, n: number): string {
  let i = 0;
  while (i < n && line[i] === " ") i++;
  return line.slice(i);
}

function parseItem(rest: string, line: number): ItemBlock {
  let s = rest.trim();
  let marker: Marker | null = null;
  let done: boolean | null = null;
  let id: string | null = null;

  const mk = MARKER_RE.exec(s);
  if (mk) {
    marker = MARKERS[mk[1]!]!;
    s = s.slice(mk[0].length);
  }
  const cb = CHECKBOX_RE.exec(s);
  if (cb) {
    done = cb[1] !== " ";
    s = s.slice(cb[0].length);
  }
  const idm = LEADING_ID_RE.exec(s);
  if (idm && !RESERVED_IDS.has(idm[1]!.toLowerCase())) {
    id = idm[1]!.toLowerCase();
    s = s.slice(idm[0].length);
  }
  return { kind: "item", marker, done, id, text: s, refs: [], anchors: [], inferred: false, children: [], line };
}

function finalize(blocks: Block[]): void {
  for (const b of blocks) {
    if (b.kind === "item") {
      const split = splitAnchors(normalizeText(b.text));
      b.text = split.text;
      b.anchors = split.anchors;
      b.inferred = split.inferred;
      b.refs = extractRefs(b.text);
      finalize(b.children);
    } else if (b.kind === "text") {
      b.text = normalizeText(b.text);
      b.refs = extractRefs(b.text);
    }
  }
}

export function parse(input: string): ParseResult {
  const lines = normalizeInput(input).split("\n");
  const diagnostics: Diagnostic[] = [];
  const doc: CogDocument = { meta: {}, preamble: [], sections: [], check: null };
  const err = (code: string, message: string, line: number) =>
    diagnostics.push({ severity: "error", code, message, line });

  let i = 0;
  if (lines[0]?.trim() === "---") {
    let closed = false;
    const meta: Record<string, string> = {};
    const metaDiags: Diagnostic[] = [];
    for (i = 1; i < lines.length; i++) {
      const t = lines[i]!.trim();
      if (t === "---") {
        closed = true;
        i++;
        break;
      }
      if (t === "") continue;
      const m = KEY_VALUE_RE.exec(t);
      if (!m) {
        metaDiags.push({ severity: "error", code: "P001", message: `invalid front matter line: ${t}`, line: i + 1 });
        continue;
      }
      const key = m[1]!.toLowerCase();
      if (key in meta) {
        metaDiags.push({ severity: "error", code: "P002", message: `duplicate front matter key "${key}"`, line: i + 1 });
      }
      meta[key] = normalizeText(m[2]!);
    }
    if (closed) {
      doc.meta = meta;
      diagnostics.push(...metaDiags);
    } else {
      err("P001", "front matter is not closed with ---; treating it as body text", 1);
      i = 1;
    }
  }

  let blocks: Block[] = doc.preamble;
  let inCheck = false;
  let para: TextBlock | null = null;
  let stack: { indent: number; item: ItemBlock }[] = [];
  let afterBlank = false;
  let code: { block: CodeBlock; fence: string; indent: number; lines: string[] } | null = null;

  for (; i < lines.length; i++) {
    const raw = expandLeadingTabs(lines[i]!);
    const lineNo = i + 1;
    const t = raw.trim();

    if (code) {
      if (/^`{3,}$/.test(t) && t.length >= code.fence.length) {
        code.block.code = code.lines.join("\n");
        code = null;
      } else {
        code.lines.push(stripIndent(raw, code.indent).replace(/\s+$/, ""));
      }
      continue;
    }

    const indent = raw.length - raw.trimStart().length;

    if (t === "") {
      para = null;
      afterBlank = true;
      continue;
    }
    const fence = FENCE_OPEN_RE.exec(t);
    if (fence) {
      para = null;
      stack = [];
      afterBlank = false;
      const block: CodeBlock = { kind: "code", lang: normalizeText(fence[2]!).toLowerCase() || null, code: "", line: lineNo };
      if (inCheck) err("P004", "code blocks are not allowed in the check section", lineNo);
      else blocks.push(block);
      code = { block, fence: fence[1]!, indent, lines: [] };
      continue;
    }

    const h1 = indent === 0 ? H1_RE.exec(t) : null;
    if (h1) {
      para = null;
      stack = [];
      afterBlank = false;
      const name = normalizeText(h1[1]!).toLowerCase();
      if (name === "check") {
        if (doc.check) err("P005", "duplicate check section", lineNo);
        else doc.check = { line: lineNo, endLine: lineNo, entries: [] };
        inCheck = true;
        continue;
      }
      inCheck = false;
      const section: Section = { name, blocks: [], line: lineNo };
      doc.sections.push(section);
      blocks = section.blocks;
      continue;
    }

    if (inCheck) {
      doc.check!.endLine = lineNo;
      const m = CHECK_ENTRY_RE.exec(t);
      if (!m) err("P004", `invalid check line (expected "key: value"): ${t}`, lineNo);
      else doc.check!.entries.push({ key: m[1]!.toLowerCase(), value: normalizeText(m[2]!), line: lineNo });
      continue;
    }

    const hn = indent < 4 ? HN_RE.exec(t) : null;
    if (hn) {
      para = null;
      stack = [];
      afterBlank = false;
      blocks.push({ kind: "heading", level: hn[1]!.length, text: normalizeText(hn[2]!), line: lineNo });
      continue;
    }

    const bullet = BULLET_RE.exec(t);
    if (bullet) {
      para = null;
      afterBlank = false;
      const item = parseItem(bullet[1] ?? "", lineNo);
      while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
      if (stack.length) stack[stack.length - 1]!.item.children.push(item);
      else blocks.push(item);
      stack.push({ indent, item });
      continue;
    }

    if (stack.length && (!afterBlank || indent > stack[stack.length - 1]!.indent)) {
      const top = stack[stack.length - 1]!.item;
      top.text += " " + t;
      afterBlank = false;
      continue;
    }

    stack = [];
    afterBlank = false;
    if (para) {
      para.text += " " + t;
    } else {
      para = { kind: "text", text: t, refs: [], line: lineNo };
      blocks.push(para);
    }
  }

  if (code) {
    err("P003", "code block is not closed", code.block.line);
    code.block.code = code.lines.join("\n");
  }

  finalize(doc.preamble);
  for (const s of doc.sections) finalize(s.blocks);
  return { document: doc, diagnostics };
}
