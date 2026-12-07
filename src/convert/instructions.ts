import type { Diagnostic, SourceKind } from "../types";

export const FORMAT_RULES = `Cogitate is Markdown with conventions:
- Front matter between --- lines with key: value pairs.
- Level-1 headings name sections: # goal, # summary, # context, # facts, # relationships, # inconsistencies, # constraints, # decisions, # tasks, # open, # notes. Custom sections start with x- (for example # x-glossary).
- Items are bullets: - <marker>? <checkbox>? <[id]>? text <anchors>
  - Markers: ! = hard requirement, ~ = preference, ? = unconfirmed or possible. No marker = plain statement.
  - Checkboxes: [ ] not done, [x] done (tasks only).
  - [id] right after the bullet names the item. [id] anywhere else in text refers to that item.
  - Anchors end the item: << "exact words from the source"  (several allowed), or << inferred.
- Indent a bullet two spaces to nest it under the previous item.
- Paragraph text is allowed in # goal, # summary, and # context.`;

export const CONVERSION_RULES = `1. Use only information in the source. Do not invent facts, constraints, decisions, or tasks.
2. Every item in summary, facts, relationships, inconsistencies, constraints, decisions, tasks, and open must end with at least one anchor: << "words copied exactly from the source". Keep each quote short (3-15 words) and distinctive. Copy it character for character, without ellipses. Write \\" for a double quote inside an anchor.
3. If an item is your own inference (for example an open question the source implies but never asks), end it with << inferred instead of a quote.
4. Use ! only when the source uses must, required, never, or equally firm wording. Use ~ for preferences. Use ? for anything stated as a possibility, assumption, or unconfirmed claim.
5. Give items short ids: f1, f2 for facts; r1 for relationships; i1 for inconsistencies; c1 for constraints; d1 for decisions; t1 for tasks; q1 for open questions. Reference ids with [id] where items relate.
6. Use the previously classified source kind. For task-oriented sources, include # goal and any supported facts, constraints, decisions, tasks, and open questions. For informational sources, begin with # summary, then # facts, then # relationships, in that order. Do not invent a goal or tasks. Give every fact an id. Describe how facts relate using at least two fact references per relationship (for example "[f1] explains [f2]"). Never invent causation from correlation; label inferred relationships with << inferred.
7. For informational sources, optionally add # inconsistencies after relationships when facts appear contrary to one another. Each item must reference at least two conflicting facts, explain the apparent conflict, and use ? for uncertainty. Preserve both claims, including their dates, scope, attribution, and qualifiers; do not call different time periods or scopes contradictions without evidence. Use << inferred for an apparent conflict you infer, or quote a conflict the source explicitly identifies. Never manufacture inconsistencies or silently resolve them. If the source supports no relationships, retain # relationships with the paragraph "No relationships supported by the source." Omit other empty sections. Do not write a # check section; it is added automatically.
8. Front matter must include "cogitate: 0.2", the classified "kind:", and a one-line "scope:".
9. Do not modify files or run commands. Reply with text only.`;

export type PromptSource =
  | { mode: "text"; label: string; text: string }
  | { mode: "fetch"; reference: string };

const DOC_TAG = "cogitate-document";
const SOURCE_TAG = "cogitate-source";
const KIND_TAG = "cogitate-kind";

export function classificationPrompt(source: PromptSource): string {
  return [
    "First classify the source by its primary purpose, before converting or summarizing it.",
    `Task-oriented sources ask for work, a change, a deliverable, or a resolution: look for an intended outcome, actionable requests, acceptance criteria, deadlines, or blockers. A request to investigate a question or produce a design is task-oriented.
Informational sources explain, describe, report, or document a subject: look for observations, definitions, evidence, background, and relationships between claims.
Use context clues from the whole source, not its filename, URL, ticket key, or isolated words. A reference manual saying "must" describes a rule, not necessarily a task; a report of completed work is not a request to do that work.
For mixed sources, choose task-oriented when the primary purpose is to request work; otherwise choose informational. Do not invent an action or goal for informational material.
Reply with exactly <${KIND_TAG}>task-oriented</${KIND_TAG}> or <${KIND_TAG}>informational</${KIND_TAG}>. Do not produce a Cogitate document yet.`,
    source.mode === "fetch"
      ? `First retrieve "${source.reference}" using your available read/fetch tools. Classify the actual retrieved content, not the reference. Also return the exact retrieved text between <${SOURCE_TAG}> and </${SOURCE_TAG}>. Do not modify files or run commands.`
      : `Do not modify files or run commands.\n## Source (${source.label})\n<source>\n${source.text.trim()}\n</source>`,
  ].join("\n\n");
}

export function initialPrompt(source: PromptSource, existing?: string, kind?: SourceKind): string {
  const parts = [
    `Convert the source below into a Cogitate context document.`,
    `## Format\n${FORMAT_RULES}`,
    `## Conversion rules\n${CONVERSION_RULES}`,
  ];
  if (kind) parts.push(`## Source classification\nThe source has been classified as ${kind}. Use kind: ${kind} and the corresponding section structure. Do not reclassify it during conversion.`);
  if (source.mode === "fetch") {
    parts.push(
      `## Output\nFirst retrieve "${source.reference}" using the tools available to you (for example a Jira, Notion, or web connector). ` +
        `Reply with the exact text you retrieved between <${SOURCE_TAG}> and </${SOURCE_TAG}>, then the document between <${DOC_TAG}> and </${DOC_TAG}>. ` +
        `Anchors must quote the retrieved text. Put nothing else inside the tags.`,
    );
  } else {
    parts.push(`## Output\nReply with the document between <${DOC_TAG}> and </${DOC_TAG}>. Put nothing else inside the tags.`);
  }
  if (existing) {
    parts.push(
      `## Existing document\nUpdate this document instead of starting over. Keep the ids of items that still apply, ` +
        `give new items new ids, and remove items the source no longer supports. The current source classification takes precedence over the existing document's kind and section structure.\n<existing-document>\n${existing.trim()}\n</existing-document>`,
    );
  }
  if (source.mode === "text") parts.push(`## Source (${source.label})\n<source>\n${source.text.trim()}\n</source>`);
  return parts.join("\n\n");
}

export function repairPrompt(problems: string[], diagnostics: Diagnostic[], candidate: string | null): string {
  const lines = candidate?.split("\n") ?? [];
  const issues = [
    ...problems.map((p) => `- ${p}`),
    ...diagnostics.map((d) => {
      const at = lines[d.line - 1]?.trim();
      return `- ${d.code}: ${d.message}${at ? `\n  at: ${at}` : ""}`;
    }),
  ];
  return [
    `Your reply did not pass validation. Fix every problem below, then reply with the complete corrected document between <${DOC_TAG}> and </${DOC_TAG}>.`,
    `For a missing anchor, quote the source exactly or remove the item if the source does not support it.`,
    issues.join("\n"),
  ].join("\n\n");
}

/** Returns the content of the last <tag>...</tag> block, unwrapping a surrounding code fence. */
export function extractTag(reply: string, tag: string): string | null {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const end = reply.lastIndexOf(close);
  if (end < 0) return null;
  const start = reply.lastIndexOf(open, end);
  if (start < 0) return null;
  let body = reply.slice(start + open.length, end).replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fenced = /^```[\w-]*\n([\s\S]*)\n```$/.exec(body.trim());
  if (fenced) body = fenced[1]!;
  return body;
}

export const TAGS = { document: DOC_TAG, source: SOURCE_TAG, kind: KIND_TAG };
