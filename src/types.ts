export type Marker = "must" | "prefer" | "uncertain";
export type Severity = "error" | "warning";
export type SourceKind = "task-oriented" | "informational";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  line: number;
}

export interface ItemBlock {
  kind: "item";
  marker: Marker | null;
  done: boolean | null;
  id: string | null;
  text: string;
  refs: string[];
  anchors: string[];
  inferred: boolean;
  children: ItemBlock[];
  line: number;
}

export interface TextBlock {
  kind: "text";
  text: string;
  refs: string[];
  line: number;
}

export interface CodeBlock {
  kind: "code";
  lang: string | null;
  code: string;
  line: number;
}

export interface HeadingBlock {
  kind: "heading";
  level: number;
  text: string;
  line: number;
}

export type Block = ItemBlock | TextBlock | CodeBlock | HeadingBlock;

export interface Section {
  name: string;
  blocks: Block[];
  line: number;
}

export interface CheckEntry {
  key: string;
  value: string;
  line: number;
}

export interface CheckSection {
  line: number;
  endLine: number;
  entries: CheckEntry[];
}

export interface CogDocument {
  meta: Record<string, string>;
  preamble: Block[];
  sections: Section[];
  check: CheckSection | null;
}

export interface ParseResult {
  document: CogDocument;
  diagnostics: Diagnostic[];
}
