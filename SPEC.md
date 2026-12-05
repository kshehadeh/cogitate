# Cogitate Format Specification, version 0.2

Cogitate is a plain-text format for giving an AI a lot of context at once. It is
Markdown with a few conventions on top:

- A person can write it quickly in any editor.
- A model can read it without ever having seen this spec.
- A tool can parse it into a canonical form, so it can be checked and hashed
  deterministically. Checking is **optional**. A document that fails lint is
  still usable input for an AI.

Files use the extension `.cog.md`, so editors and renderers treat them as Markdown.

## 1. Document structure

```markdown
---
cogitate: 0.2
scope: billing-service refactor
---

Optional preamble text.

# goal
...

# facts
- [f1] ...

# check
sha256: ...
```

A document has, in order:

1. Optional **front matter**: a first line of exactly `---`, then `key: value`
   lines, then a closing `---`. Keys are case-insensitive and stored in
   lowercase. Values are single-line strings. `cogitate: 0.2` declares the
   version.
2. An optional **preamble**: any content before the first section.
3. **Sections**: each starts with a level-1 heading (`# name`) at column 0.
   Section names are case-insensitive.
4. An optional **check section** (`# check`). It holds verification data and is
   never part of the content.

### 1.1 Section types

| Section       | Purpose                                                  |
|---------------|----------------------------------------------------------|
| `goal`        | What the work is trying to achieve.                      |
| `summary`     | A concise overview of informational material.           |
| `context`     | Background, narrative, and history.                      |
| `facts`       | Things that are true (or believed true) right now.       |
| `relationships` | Connections between facts, linked with `[id]` references. |
| `inconsistencies` | Apparent conflicts between facts, without choosing a winner. |
| `constraints` | Rules the solution must or should follow.                |
| `decisions`   | Choices already made, ideally citing their reasons.      |
| `tasks`       | Work items, usually with checkboxes.                     |
| `open`        | Unresolved questions.                                    |
| `notes`       | Anything else.                                           |

Custom sections must start with `x-` (for example `# x-glossary`). Other unknown
names produce a lint warning but still parse.

### 1.2 Source kind

Converted documents record `kind: task-oriented` or `kind: informational` in
front matter. Handwritten and older documents may omit it.

Before conversion, the agent classifies the source's primary purpose using
context clues from its actual content:

- **Task-oriented**: asks for work, change, a deliverable, or a resolution.
  Typical clues include an intended outcome, action requests, acceptance
  criteria, deadlines, and blockers. The document includes `# goal`, followed
  by whatever task-oriented sections the source supports.
- **Informational**: explains, describes, reports, or documents a subject.
  Typical clues include observations, definitions, evidence, background, and
  connections between claims. The document begins with `# summary`, then
  `# facts`, then `# relationships`, in that order, rather than inventing a
  `# goal` or `# tasks`.

Classification uses intent, not a filename, URL, ticket key, or isolated
keywords. A reference manual saying "must" can be informational; a report of
completed work is not necessarily a new task. For mixed sources, use
task-oriented when requesting work is the primary purpose, otherwise
informational. Updating a document reclassifies the current source rather than
preserving an obsolete kind.

Informational facts have IDs. Each relationship item references at least two
distinct facts and describes their connection. Do not invent causation from
correlation. Use `<< inferred` when the connection is inferred rather than
stated by the source. If no relationships are supported, keep the section with
the paragraph `No relationships supported by the source.`

An optional `# inconsistencies` section follows relationships. Each item
references at least two apparently conflicting facts, preserves both claims,
and explains the apparent conflict. Use `?` for uncertainty and `<< inferred`
for an inferred conflict. Keep dates, scope, attribution, and qualifiers: claims
about different periods or scopes need not contradict each other. Do not
manufacture inconsistencies, silently resolve them, or include an empty section.

These section names and the optional metadata are additions to version 0.2;
the canonical block shapes have not changed. Adding a kind or new sections to
a document changes its content hash, as any content edit does.

## 2. Blocks

A section contains a sequence of blocks:

- **Item**: a bullet line starting with `-`, `*`, `+`, or `1.` / `1)`.
- **Text**: a paragraph of consecutive non-blank lines.
- **Code**: a fenced block using three or more backticks, optionally with a language.
- **Heading**: a `##` to `######` heading inside a section.

### 2.1 Items

```
- <marker>? <checkbox>? <[id]>? text <anchors>?
```

All three prefixes are optional, but they must appear in this order. Anchors
come last (see below).

**Markers** say how strongly a statement holds. Each must be followed by a space.

| Marker | Meaning   | Canonical value |
|--------|-----------|-----------------|
| `!`    | must, a hard requirement      | `"must"`        |
| `~`    | prefer, a soft preference     | `"prefer"`      |
| `?`    | uncertain, unconfirmed        | `"uncertain"`   |
| none   | plain statement               | `null`          |

**Checkboxes**: `[ ]` means not done and `[x]` (or `[X]`) means done. With no
checkbox, `done` is `null`.

**IDs**: `[id]` right after the bullet (and any marker or checkbox) gives the
item a name that other blocks can refer to. An ID matches
`[A-Za-z][A-Za-z0-9_.-]*` and is case-insensitive (stored in lowercase). `x` is
reserved for checkboxes. A bracket followed by `(` is a Markdown link, not an ID.

**Nesting**: a bullet indented further than the bullet above it becomes a child
of that item. Leading tabs count as four spaces.

**Continuation**: a non-bullet line right after an item adds to that item's
text. After a blank line, a line continues the item only if it is indented more
than the item's bullet. Otherwise it starts a new paragraph.

**Source anchors**: an item can end with one or more anchors that tie it to the
document it was derived from:

```
- ! [c1] No schema changes before Q2. << "must not change the invoices schema before Q2"
- [q1] Who owns the CSV consumer? << inferred
```

- `<< "quote"` gives words copied from the source. Inside the quote, `\"` is a
  double quote and `\\` is a backslash. Typographic quotes (`<< “quote”`) are
  also accepted.
- `<< inferred` marks an item as the writer's own inference, with no quote.
- Anchors must come at the very end of the item, after any continuation lines.
  `<<` anywhere else is ordinary text.
- Anchors are removed from the item text. They are stored in the item's
  `anchors` list (quotes, in order) and `inferred` flag, and they never produce
  references.

Anchors are optional. They become required only when the check section says
`grounding: required` (see section 3).

### 2.2 References

Any `[id]` inside item or text content is a reference, unless:

- it is the item's own leading ID,
- it is followed by `(`, which makes it a Markdown link, or
- it is inside an inline code span.

The order of first appearance is kept, and duplicates are dropped. Relation
words such as `Because:` or `Blocks:` have no special meaning. They help human
and model readers, while the references themselves carry the links.

## 3. Check section

The check section holds `key: value` lines (a bullet prefix is allowed):

| Key         | Value                                   | Effect                                     |
|-------------|-----------------------------------------|--------------------------------------------|
| `require`   | comma-separated section names           | Error if any listed section is missing.    |
| `refs`      | `resolve` (default), `warn`, `ignore`   | How unresolved references are reported.    |
| `grounding` | `optional` (default), `required`        | With `required`, every item in `summary`, `facts`, `relationships`, `inconsistencies`, `constraints`, `decisions`, `tasks`, and `open` needs at least one anchor (a quote or `inferred`). |
| `sha256`    | 64 hex characters                       | Error if it differs from the canonical hash. |

The check section is excluded from the canonical form and the hash, so adding or
updating it never changes the hash.

### 3.1 Provenance and source checks

A document derived from another document records where it came from in its
front matter:

| Key             | Meaning                                                        |
|-----------------|----------------------------------------------------------------|
| `source`        | Where the source came from: a path, URL, or ticket key.        |
| `source-file`   | Path to a saved copy of the source text, relative to this document. |
| `source-sha256` | SHA-256 of the source text after input normalization (section 4, rule 1). |
| `converted-by`  | Name and version of the tool or agent that produced the document. |

When the source text is available, either passed to the linter or found
through `source-file`, the linter checks it:

- Every anchor quote must appear in the source after **match normalization**:
  apply input normalization; turn typographic quotes (`‘ ’ “ ”`) into ASCII
  quotes; remove `*`, `_`, and backticks; collapse whitespace; and lowercase.
  The check is a plain substring test on the normalized text. Quotes don't have
  to align with word boundaries.
- `source-sha256`, if present, must match the source.

These checks show that every quote really exists in that exact source text. They
can't show that an item's paraphrase is faithful to the quote. When an agent
fetched the source itself, they also can't show that the saved copy matches what
the original system holds.

## 4. Canonical form

Parsing applies these normalizations:

1. Strip a leading BOM, convert CRLF and CR line endings to LF, and apply
   Unicode NFC normalization.
2. In item, text, and heading content, collapse any run of whitespace to a
   single space and trim the ends. Rewrapping a paragraph or item therefore
   does not change the canonical form.
3. Keep code block content verbatim, except that the fence's indentation and
   trailing whitespace on each line are removed.
4. Lowercase front matter keys, section names, IDs, and references.

The canonical value is:

```json
{
  "format": "cogitate/0.2",
  "meta": { "<key>": "<value>" },
  "preamble": [Block],
  "sections": [{ "name": "<name>", "blocks": [Block] }]
}
```

The block shapes are:

```json
{ "kind": "item", "marker": "must|prefer|uncertain|null", "done": true|false|null,
  "id": "<id>|null", "text": "...", "refs": ["..."], "anchors": ["..."],
  "inferred": true|false, "children": [Item] }
{ "kind": "text", "text": "...", "refs": ["..."] }
{ "kind": "code", "lang": "<lang>|null", "code": "..." }
{ "kind": "heading", "level": 2, "text": "..." }
```

Line numbers are not part of the canonical form.

**Serialization** follows RFC 8785 (JSON Canonicalization Scheme): object keys
are sorted, there is no insignificant whitespace, and the output is UTF-8.
**The hash** is the lowercase hex SHA-256 of that serialization.

## 5. Diagnostics

Parse diagnostics (`P`) and lint diagnostics (`L`):

| Code | Severity | Meaning                                              |
|------|----------|------------------------------------------------------|
| P001 | error    | Invalid or unterminated front matter                 |
| P002 | error    | Duplicate front matter key                           |
| P003 | error    | Unclosed code block                                  |
| P004 | error    | Invalid line in the check section                    |
| P005 | error    | More than one check section                          |
| L001 | error    | Duplicate ID                                         |
| L002 | error*   | Unresolved reference (*a warning with `refs: warn`)  |
| L003 | error    | A section listed in `require` is missing             |
| L004 | error    | `sha256` is malformed or does not match              |
| L005 | warning  | Unknown section name                                 |
| L006 | warning  | No `cogitate` version in the front matter            |
| L007 | warning  | Empty section                                        |
| L008 | warning  | A decision cites an item marked uncertain (`?`)      |
| L009 | warning  | A section name appears more than once                |
| L010 | warning  | Unknown, duplicate, or invalid check key             |
| L011 | warning  | Unsupported version                                  |
| L012 | error    | An anchor quote is empty or not found in the source  |
| L013 | error    | `source-sha256` does not match the source            |
| L014 | error    | An item has no anchor under `grounding: required`    |
| L015 | warning  | Anchors or `source-sha256` present, but no source available to check them |
| L016 | error    | Invalid `kind` metadata                              |
| L017 | error    | Informational section order is invalid, or a goal/task section is present |
| L018 | error    | An informational relationship or inconsistency item references fewer than two distinct facts |
| L019 | error    | An informational fact item has no ID                  |

The parser is tolerant. It always produces a document, even when it reports
errors.

## 6. Version history

- **0.2**: source anchors, the `anchors` and `inferred` item fields, provenance
  front matter, `grounding` in the check section, and L012 to L015. Because the
  canonical item shape changed, 0.2 hashes differ from 0.1 hashes. 0.1 documents
  still parse but get an L011 warning.
- **0.1**: initial version.
