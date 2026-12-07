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
  logs/cogitate.jsonl          # current diagnostic log; .1 is the previous file
```

Cogitate keeps the current diagnostic log and one previous generation, about
1 MiB each, under `$COGITATE_HOME/logs` (default `~/.cogitate/logs`). If a
command stalls, inspect the latest events:

```sh
tail -n 30 "${COGITATE_HOME:-$HOME/.cogitate}/logs/cogitate.jsonl"
```

Use the `invocation` field to group events from the same command. The log
records command names, build batches, ACP startup stages and turn timings,
validation failures (including the record, field, and evidence bounds when
applicable), timeouts, and exit codes. It omits command arguments,
environment values, prompts, and raw agent replies and stderr.

A ticket key or URL is keyed on the text you typed. A local file is keyed on
its real absolute path, so the same file converts into the same folder from
any directory. A local source is not copied: `source-file` holds its absolute
path, and `lint` reports the context as out of date when the file changes.

Converting the same input again refreshes the stored context in place, keeping
the IDs of items that still apply (like `--update`). Folders are never deleted
automatically.
**Agents.** Choose a default for `context`, `run`, `memory build`, and `memory ask`:

```sh
cogitate agent list                    # droid, gemini, claude, copilot, codex, opencode
cogitate agent set claude              # save the choice across terminal sessions
cogitate agent show                    # see the effective agent and launch command
cogitate agent list --registry         # discover more ACP agents and their IDs
cogitate agent set --command 'my-agent --acp'  # save any custom ACP launcher
```

Set a preset or registry ID to let Cogitate choose its ACP executable, flags,
and launch environment. It uses installed executables when available. Registry
packages may be downloaded on first launch through `npx` (or `bunx` when `npx`
is unavailable) or `uvx`; agents
distributed only as binaries need their executable on `PATH`. Authenticate
using the selected agent's own login or credential setup.

An explicit `--agent "<command>"` overrides `COGITATE_AGENT`, which overrides
the saved choice. Without a selection Cogitate uses Droid. Cogitate offers the
agent no file or terminal access through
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
3. **Classification and planning.** The agent identifies the primary deliverable:
   **Implementation**, **Design**, or **Research**. It uses that type's rubric
   to plan the work and splits large tasks into ordered subtasks.
   - **Implementation** prints a plan covering scope and edge cases, affected
     areas, ordered steps, acceptance criteria mapped to tests, and rollout and
     observability.
   - **Design** checks goals, constraints, system facts, and ideas before
     drafting a design with architecture and contracts, alternatives, failure
     modes, and an implementation ticket.
   - **Research** checks the questions, constraints and expectations, known
     facts, and starting leads before producing findings, an option matrix,
     a technical deep-dive, a spike plan, and a design handoff.
4. **Execution.** The agent completes each step and reports it done or blocked.
   A blocked step stops the run. Cogitate asks targeted questions when inputs
   are missing or unclear; an empty answer leaves required Design or Research
   inputs unanswered. Ctrl-D aborts the run.
5. **Verification.** A final turn checks the goal, `!` constraints, and
   the task's rubric. Implementation verifies changes against the mapped
   checks. Design and Research keep execution read-only and save the verified
   document as `runs/<timestamp>.md`. The run exits 0 only if verification passes.

Each run writes `runs/<timestamp>.json` in the input's folder (for a stored
context, its own folder) and updates it after every step: the task type, plan, each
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
cogitate memory build ./my-project      # build or refresh a folder map; enables memory
cogitate memory search "Where are failed payments retried?"  # from inside the project
cogitate memory ask "Why did we decide to retry failed payments?"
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

`memory build` detects software from source files and build manifests. It maps
entry points, components, key flows, configuration, and tests, using nearby
docs as supporting evidence. For folders without software, it maps topics
and relationships across documents. The graph groups findings by component
and shows typed relationships with source paths and line ranges. Search by
behavior, symbol, or path in the CLI or dashboard. Rerun `memory build` to
refresh the folder; unchanged folders skip analysis, and a failed refresh
keeps the previous map.

`memory ask` ranks both indexed contexts and folder map findings, then follows
their references and relationships for supporting evidence. It searches the
current project by default; `--all-projects` includes other projects. By
default, it sends the question and a bounded set of excerpts to the configured
ACP agent for a cited answer. Use `--evidence` to see the ranked matches and
source locations locally without starting an agent. Answers reflect what was
indexed and may be out of date.

Builds send bounded, numbered excerpts to the configured ACP agent. Cogitate
resolves finding citations from excerpt IDs and line ranges and asks for fewer
records if a reply is cut off. Builds respect
Git ignores for untracked files and `.gitignore`
rules outside Git. Common dependency, generated, and credential paths,
symlinks, and binary or oversized files are excluded. Credential-like text
is redacted heuristically; use ignore rules for sensitive files.
Build progress names the files being analyzed or the findings being connected.
In an interactive terminal, one status line shows the active batch, its elapsed
time, and whether the agent is starting or working; redirected stderr uses plain
lines. `--timeout <seconds>` limits startup and each individual turn.

Before a run plans, Cogitate ranks findings from the current project's
folder maps against the task's wording, then follows relevant relationships
to provide source citations. It also recalls evidence from other contexts:

Cogitate looks for items in *other* contexts that share a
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
### MCP memory tools

Run `cogitate memory init` once, then add Cogitate to your MCP client's stdio
server configuration. For clients that use an `mcpServers` object:

```json
{
  "mcpServers": {
    "cogitate": {
      "command": "/absolute/path/to/cogitate",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

`--project` selects the Git root containing that directory, or the directory
itself outside Git. If omitted, Cogitate uses the MCP process's working directory.
The server uses the same memory store as the CLI (`$COGITATE_HOME` or `~/.cogitate`).

| Tool | Inputs | Result |
| --- | --- | --- |
| `memory_add` | `text`, optional `format` (`text` or `cogitate`) | Saves a plain note or validates and stores a complete `.cog.md` document. Returns the stored path and revision hash. Resubmitting identical content to the same project is a no-op. |
| `memory_query` | `query` | Returns ranked excerpts and citations from the project's notes, indexed contexts, and folder maps. The MCP client can use the evidence to answer; Cogitate does not launch an ACP agent. |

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
everything). During Implementation execution all tool calls are approved;
pass `--read-only` to keep the restriction. Research and Design execution
keep the read-only approvals. With no saved selection or override, `run` uses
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
