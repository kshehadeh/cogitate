import type { Diagnostic } from "../types";

export const FORMAT_RULES = `Cogitate is Markdown with conventions:
- Front matter between --- lines with key: value pairs.
- Level-1 headings name sections: # goal, # context, # facts, # constraints, # decisions, # tasks, # open, # notes. Custom sections start with x- (for example # x-glossary).
- Items are bullets: - <marker>? <checkbox>? <[id]>? text <anchors>
  - Markers: ! = hard requirement, ~ = preference, ? = unconfirmed or possible. No marker = plain statement.
  - Checkboxes: [ ] not done, [x] done (tasks only).
  - [id] right after the bullet names the item. [id] anywhere else in text refers to that item.
  - Anchors end the item: << "exact words from the source"  (several allowed), or << inferred.
- Indent a bullet two spaces to nest it under the previous item.
- Paragraph text is allowed in # goal and # context.`;

export const CONVERSION_RULES = `1. Use only information in the source. Do not invent facts, constraints, decisions, or tasks.
2. Every item in facts, constraints, decisions, tasks, and open must end with at least one anchor: << "words copied exactly from the source". Keep each quote short (3-15 words) and distinctive. Copy it character for character, without ellipses. Write \\" for a double quote inside an anchor.
3. If an item is your own inference (for example an open question the source implies but never asks), end it with << inferred instead of a quote.
4. Use ! only when the source uses must, required, never, or equally firm wording. Use ~ for preferences. Use ? for anything stated as a possibility, assumption, or unconfirmed claim.
5. Give items short ids: f1, f2 for facts; c1 for constraints; d1 for decisions; t1 for tasks; q1 for open questions. Reference ids with [id] where items relate.
6. Always include # goal. Omit sections that would be empty. Do not write a # check section; it is added automatically.
7. Front matter must include "cogitate: 0.2" and a one-line "scope:".
8. Do not modify files or run commands. Reply with text only.`;

export type PromptSource =
  | { mode: "text"; label: string; text: string }
  | { mode: "fetch"; reference: string };

const DOC_TAG = "cogitate-document";
const SOURCE_TAG = "cogitate-source";

export function initialPrompt(source: PromptSource, existing?: string): string {
  const parts = [
    `Convert the source below into a Cogitate context document.`,
    `## Format\n${FORMAT_RULES}`,
    `## Conversion rules\n${CONVERSION_RULES}`,
  ];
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
        `give new items new ids, and remove items the source no longer supports.\n<existing-document>\n${existing.trim()}\n</existing-document>`,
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

export const TAGS = { document: DOC_TAG, source: SOURCE_TAG };
