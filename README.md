# cogitate

Cogitate is a context format that people can write quickly and an AI can read
consistently. It is Markdown with a few conventions: typed sections, strength
markers (`!` must, `~` prefer, `?` uncertain), `[id]` cross-references, and
optional `<< "quote"` anchors that tie items to a source document. Optional
deterministic checks catch broken references, missing sections, quotes that
aren't in the source, and edited or truncated content.

- [SPEC.md](SPEC.md): the format and its canonical form
- [PRIMER.md](PRIMER.md): a short prompt snippet that helps models read it
- [Documentation site](https://cogitate.iwonderdesigns.com/): a quick start and
  detailed header reference ([site source and deployment guide](docs/README.md))
- [examples/](examples/): sample documents, including
  [a ticket](examples/sources/ticket.md) and
  [its conversion](examples/converted/pay-318.cog.md), plus an
  [informational reference](examples/sources/cache-reference.md) and
  [its fact relationships and inconsistencies](examples/converted/cache-reference.cog.md)

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/kshehadeh/cogitate/main/install.sh | sh
```

The script installs the latest release for your platform (macOS or Linux, x64
or arm64, glibc or musl) into `~/.local/bin`. It checks the download against
the release's `SHA256SUMS.txt`. To choose the version or the install directory:

```sh
curl -fsSL https://raw.githubusercontent.com/kshehadeh/cogitate/main/install.sh | sh -s -- --version v0.2.0 --dir /usr/local/bin
```

`COGITATE_VERSION` and `COGITATE_INSTALL_DIR` work too. On Windows, download
the `windows-x64` zip from the [releases page](https://github.com/kshehadeh/cogitate/releases).

## Updating

```sh
cogitate update --check   # report whether a newer stable GitHub release exists
cogitate update           # download, verify, and replace the installed binary
```

Self-update works for standalone macOS and Linux binaries, including musl
builds. It verifies `SHA256SUMS.txt` and the downloaded binary's version before
replacing the current executable in place. The install directory must be
writable. Equal or older releases do not change the installation.

Source checkouts can use `--check`, but should update with Git instead.
On Windows, use `--check` and install the latest zip from the
[releases page](https://github.com/kshehadeh/cogitate/releases) manually.
Older binaries without the update command can rerun the install script.

## Usage

```sh
bun install
bun src/cli.ts lint examples/*.cog.md        # diagnostics; exit 1 on errors
bun src/cli.ts parse examples/minimal.cog.md --pretty   # canonical JSON
bun src/cli.ts hash examples/minimal.cog.md  # canonical sha256
bun src/cli.ts seal my-context.cog.md        # write sha256 into "# check"
```

Command handling uses [Commander](https://github.com/tj/commander.js).
Use `cogitate --help` to list commands, or `cogitate <command> --help` for
command-specific options. Options work before or after the input; value
options also accept `--option=value`. Use `--` before filenames that start
with `-`. Unknown options and extra arguments are rejected with exit code 2.

Verification is optional. A document without a `# check` section, or one that
fails lint, is still valid input for a model. The hash covers the canonical form,
so rewrapping text or changing whitespace does not change it, while any change
to the content does.

## Generating context from tickets and documents

`cogitate context` turns a document or ticket into a `.cog.md` by driving an
agent over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP).
Cogitate never calls a model itself. The agent brings its own model, login, and
connectors.

```sh
bun src/cli.ts context ticket.md                 # -> ~/.cogitate/ticket-<hash>/context.cog.md
cat notes.txt | bun src/cli.ts context - -o notes.cog.md
bun src/cli.ts context PAY-318                   # agent fetches it (Jira, etc.)
bun src/cli.ts context https://example.com/spec  # agent fetches the URL
bun src/cli.ts context ticket.md -o ticket.cog.md  # write somewhere specific instead
bun src/cli.ts context ticket.md --update ticket.cog.md   # refresh that file, keeping ids
```

How a conversion works:

1. Cogitate starts the agent (by default `droid exec --output-format acp`) and
   first asks it to classify the source using context clues from the content.
   For a URL or ticket key, the agent fetches the source before classifying it.
   Task-oriented sources request work and keep `# goal`. Informational sources
   explain or report a subject and begin with `# summary`, `# facts`, and
   `# relationships`. Mixed sources use their primary purpose, not isolated
   keywords such as "must" or a ticket-shaped filename.
2. Cogitate sends the classification, format rules, conversion rules, and exact
   source to the agent. Informational facts get IDs; relationships reference
   the connected facts. Optional `# inconsistencies` identifies apparent
   conflicts between facts, preserving both claims and their qualifications.
   Inferred connections or conflicts use `<< inferred`. No unsupported goals,
   tasks, relationships, or inconsistencies should be invented.
3. The reply is checked with the same linter, using `grounding: required`. Every
   item must quote the source (`<< "..."`) or be marked `<< inferred`, and every
   quote must actually appear in the source. Informational section order and
   references to at least two facts per relationship or inconsistency are
   validated too. A source with no supported relationships retains the section
   with a short explanation rather than inventing a link.
4. Any errors go back to the agent in the same session, up to `--max-attempts`
   (default 3). Classification has the same separate retry limit and must
   succeed before conversion starts. If conversion still fails, cogitate writes
   the last attempt to `<context>.rejected` and exits 1. If classification fails,
   no document is produced.
5. On success, cogitate records `kind`, `source`, `source-file`, `source-sha256`,
   and `converted-by` in the front matter and seals the document. A source the agent
   fetched is saved next to it (see below).

`context --update` classifies the current source again, so a task document can
become informational (or vice versa) while preserving IDs that still apply.
Older documents without `kind` remain supported.

Afterwards, `cogitate lint <context>.cog.md` checks the anchors against `source-file`
again. If the source changes, `L013` and `L012` show that the conversion is out
of date.

### Where contexts are stored

Unless you pass `-o` or `--update <file>`, each input gets its own folder in
`~/.cogitate` (or `$COGITATE_HOME`). The folder name is a readable name for the
input plus a short hash of it, so similar inputs never collide:

```
~/.cogitate/
  PAY-318-3f9a2c1b/
    context.cog.md            # the sealed context
    source.md                 # exact copy of a fetched or piped source
    context.cog.md.rejected   # last attempt, if conversion failed
    input.json                # input, identity, kind, created/updated times
    runs/<timestamp>.json     # one record per cogitate run
  memory/                     # shared memory graph, after cogitate memory init
  engine/                     # unpacked graph engine used by memory
```

A ticket key or URL is keyed on the text you typed. A local file is keyed on
its real absolute path, so the same file converts into the same folder from
any directory. A local source is not copied: `source-file` holds its absolute
path, and `lint` reports the context as out of date when the file changes.

Converting the same input again refreshes the stored context in place, keeping
the IDs of items that still apply (like `--update`). Folders are never deleted
automatically.
**Agents.** Any ACP agent works: use `--agent "<command>"` or set
`COGITATE_AGENT`. Cogitate offers the agent no file or terminal access through
ACP. When the agent asks permission for a tool call, cogitate approves read,
search, fetch, and think, and rejects everything else unless you pass
`--allow-all`. The agent's own settings still decide which tools it runs without
asking.

**Limits.** Anchors show that every quote exists in the source. They can't show
that an item's wording, or its `!`, `~`, or `?` marker, is faithful to the
quote. For sources the agent fetched, they also can't show that the saved copy
matches the original. Review converted documents the way you would review any
summary. Source classification, relationship interpretation, and apparent
inconsistency detection are agent judgments, not deterministic semantic checks.

**Progress.** Conversion milestones, tool activity and completion/failure, and
active agent plan steps appear on stderr. Repeated tool statuses and plan steps
are suppressed. During quiet turns, an elapsed-time update appears every 10
seconds. This indicates activity, not a percentage complete or ETA. Generated
text, reasoning, and tool inputs/results stay hidden. `--verbose` additionally
logs initial tool calls and permission decisions. Tool and plan updates depend
on what the agent emits.

## Running tasks end to end

`cogitate run` prepares the context and then completes its task, all in one
agent session, without routine "continue?" prompts.

```sh
bun src/cli.ts run ticket.md          # generate context from ticket.md, then do the work
bun src/cli.ts run PAY-318            # fetch, generate context, then do the work
bun src/cli.ts run ~/.cogitate/ticket-<hash>/context.cog.md   # use a context as is
```

1. **Context.** A `.cog.md` input is linted against its `source-file` and used
   as is; errors stop the run. Any other input is converted exactly as
   `cogitate context` does (same options, stored in the same `~/.cogitate` folder).
2. **Informational contexts stop here.** There is nothing to execute.
3. **Assessment.** For a task-oriented context, the agent first inspects the
   workspace read-only and decides whether the task is small or large. A small
   task starts immediately. A large task is split into ordered subtasks, which
   are printed and then executed one at a time without asking for approval.
4. **Execution.** The agent completes each step and reports it done or blocked.
   A blocked step stops the run. The agent may ask questions only when it
   cannot continue without your answer; cogitate shows them on the terminal and
   sends your answers back. An empty answer tells the agent to use its best
   judgment. Ctrl-D aborts the run.
5. **Verification.** A final turn checks the goal and `!` constraints against
   the actual state, fixing what it can. The run exits 0 only if this passes.

Each run writes `runs/<timestamp>.json` in the input's folder (for a stored
context, its own folder) and updates it after every step: the plan, each
step's result, your answers, the verification result, and a final status of
`completed`, `blocked`, `failed`, or `aborted`.

When a run ends, for any outcome, cogitate prints a short summary: the outcome,
the task and its size, what was done, anything blocked or not reached, how many
questions you answered, the verification result, the elapsed time, and the
paths of the context and the run record.

### Project memory

Memory lets a run see what other contexts already established, in this project
and in your other projects. It is off until you enable it once:

```sh
cogitate memory init                    # enable memory for all projects
cogitate memory explain task.cog.md     # show what run would recall for it
cogitate memory graph                   # write an interactive HTML view of the graph
cogitate run task.cog.md --no-memory    # skip memory for one invocation
```

Once enabled, `context` and `run` index every validated context, including
informational ones that never execute, along with the project it belongs to
(the Git root, or the current directory outside Git). Rejected conversions,
run transcripts, and your answers are never indexed. Re-indexing an updated
context replaces its previous revision, so superseded items are no longer
recalled.

Before a run plans, cogitate looks for items in *other* contexts that share a
distinctive identifier with the task (a snake_case or camelCase name, a file
path, a ticket key, or anything in backticks), then follows their `[id]`
references in both directions. A fact that mentions `user_name` therefore
also brings the decision that cites it. Items from this project rank first;
items from other projects fill the remaining slots and are labeled with their
project. Each item is cited with its document, revision hash, capture date,
section, line, and why it matched. With no shared identifier, nothing is
recalled.

After a successful `context` conversion, and when a `run` stops at an
informational context, cogitate prints the same brief to the terminal. For a
task run, the agent receives this brief as a separately labeled section of
the assessment prompt, never inside the context document or the conversion
prompt, so the document's hash is unchanged. The brief says the items are
historical, may be outdated, and authorize nothing; tool permissions are the
same with or without memory. The run log and the run record list the
revisions and items that were supplied, including their projects. If memory
can't be opened (for example while another cogitate process is still using it
after five seconds), cogitate warns and continues without it.

Memory is one graph for every project, stored in
`~/.cogitate/memory/graph.lbug`, an embedded
[LadybugDB](https://ladybugdb.com) graph database. Its engine ships inside the
binary and is unpacked once to `~/.cogitate/engine/`.

`cogitate memory graph` writes a self-contained HTML page (by default
`~/.cogitate/memory/graph.html`; `-o -` prints it) that needs no network or
other tools: projects and their indexed context revisions, linked where they
share identifiers, with pan, zoom, and hover details. Small graphs (up to 150
items) also draw every item by default, colored by section. `--collapse`
forces the overview, `--items` forces item detail on a large graph, and
`--terms` adds the shared identifiers themselves.
### Local memory server

```sh
cogitate server run                  # background server at http://127.0.0.1:4837
cogitate server status               # show its URL and PID
cogitate server stop
```

Open the URL printed by `server run` to see recent contexts and the collapsed
memory graph. Click a revision to expand its items, select a project to scope
the view, or search the text of indexed items. Double-click a revision or item
to read its Markdown in a dialog. With the node focused, Enter opens the preview
and Space expands or collapses a revision. Click a search result to focus
that item in the graph. Refresh to pick up newly indexed contexts.

Use `--port 0` to choose a free port or `--foreground` to keep the server
attached to the terminal. Background output goes to `server.log` under
`$COGITATE_HOME` (defaults to `~/.cogitate`). The server listens on loopback.
Enable memory with `cogitate memory init` to use the graph and recall endpoints.

The local read API returns JSON:

| GET endpoint | Result |
| --- | --- |
| `/api/health` | Server version and whether memory is enabled |
| `/api/contexts` | Recent stored contexts and their indexed revision IDs |
| `/api/graph` | Nodes and edges, with optional `project` (absolute project root) and `detail` (`collapsed`, `items`, or `terms`) |
| `/api/revision/<id>/items` | Items and edges for a URL-encoded revision ID, with optional `terms=true` |
| `/api/preview?kind=...&id=...` | Rendered Markdown for an indexed revision or item |
| `/api/search?q=...` | Up to 50 matching items, with optional `project` |
| `/api/recall?path=...` | Related evidence for a local `.cog.md` file. Use an absolute path. Optional `cwd` chooses the project for recall ranking. |

### Recent cogitations

```sh
cogitate recent             # the 10 most recently active, newest first
cogitate recent --limit 25
cogitate recent --json      # machine-readable
```

Each entry shows when it was last active, its status (the latest run's status,
or `converted`/`rejected` if the context changed after that run), the input,
the planned task if it has been run, and its folder.

`run` requires an interactive terminal (stdin cannot be the source) and exits
2 without one. While preparing the context and assessing the task, only read,
search, fetch, and think tool calls are approved (`--allow-all` approves
everything). During execution all tool calls are approved; pass `--read-only`
to keep the restriction. The default agent for `run` is
`droid exec --output-format acp --auto medium`, because `droid exec` is
read-only without `--auto`. The agent's own settings still decide what it may
do.
## Library

```ts
import { parse, verify, canonicalize, hashDocument, seal, connectAgent, convert } from "./src/index";

const { ok, diagnostics, document } = verify(source, { source: originalText });
```

`runTask({ session, context, ask })` runs the assessment, execution, and
verification turns on an open session. `ask(questions)` returns the answers in
order, or `null` to abort (`RunAbortedError`). `session.setPolicy()` changes
how later permission requests are answered; `run` calls it from
`beforeExecute`.

`connectAgent({ command, onProgress })` accepts a synchronous progress callback.
Its exported `AgentProgress` union includes `turn_started`, `turn_finished`,
`tool` (ID, title, kind, merged status), and `plan` (content/status entries).
Tool updates retain earlier fields when omitted and suppress unchanged
metadata. Turn completion is reported even when the prompt fails or times out;
it does not imply success. The callback receives no message text, reasoning,
or raw tool payloads. Keep it fast and do not throw.

## Development

```sh
bun test
bun run typecheck
bun run check   # typecheck + tests + lint the examples
bun run build   # standalone binary at dist/cogitate (no Bun needed to run it)
bun run build:release   # every platform, archived in dist/release with SHA256SUMS.txt
bun scripts/build.ts --target linux-x64,darwin-arm64    # just some platforms
```

## Releasing

Releases come from version changes on `main`:

```sh
bun run release            # asks which increment to use
bun run release minor      # or: patch, major, 1.4.0, ...
bun run release minor --dry-run   # show what would happen
```

The release script ([release-it](https://github.com/release-it/release-it),
configured in [.release-it.json](.release-it.json)) runs `bun run check`,
bumps `version` in `package.json`, commits `Release vX.Y.Z`, and pushes. It
requires a clean working tree on an up-to-date `main`, and it doesn't tag or
build anything locally.

The push starts [.github/workflows/release.yml](.github/workflows/release.yml).
When `package.json` changes and no `vX.Y.Z` release exists yet, the workflow:

1. runs the checks and builds every target (linux-x64, linux-arm64,
   linux-x64-musl, linux-arm64-musl, darwin-x64, darwin-arm64, windows-x64),
2. smoke-tests the binaries on Linux (x64 and arm64), macOS (arm64 and x64),
   Windows, and Alpine (musl, x64 and arm64), including a project memory
   round trip across processes ([scripts/smoke-memory.sh](scripts/smoke-memory.sh)),
3. creates the `vX.Y.Z` tag and release, with generated notes, and attaches
   the archives and `SHA256SUMS.txt`.

If any step fails, no release is created. Fix the problem and push again, or
run the workflow manually ("Run workflow"). A manual run rebuilds the current
version and creates the release, or re-uploads its assets if it already exists.
The Bun version is pinned in `.bun-version`.
