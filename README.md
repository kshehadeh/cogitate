# cogitate

Cogitate is a context format that people can write quickly and an AI can read
consistently. It is Markdown with a few conventions: typed sections, strength
markers (`!` must, `~` prefer, `?` uncertain), `[id]` cross-references, and
optional `<< "quote"` anchors that tie items to a source document. Optional
deterministic checks catch broken references, missing sections, quotes that
aren't in the source, and edited or truncated content.

- [SPEC.md](SPEC.md): the format and its canonical form
- [PRIMER.md](PRIMER.md): a short prompt snippet that helps models read it
- [Documentation site](https://kshehadeh.github.io/cogitate/): a quick start and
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

Verification is optional. A document without a `# check` section, or one that
fails lint, is still valid input for a model. The hash covers the canonical form,
so rewrapping text or changing whitespace does not change it, while any change
to the content does.

## Converting tickets and documents

`cogitate convert` turns a document or ticket into a `.cog.md` by driving an
agent over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP).
Cogitate never calls a model itself. The agent brings its own model, login, and
connectors.

```sh
bun src/cli.ts convert ticket.md                 # local file -> ticket.cog.md
cat notes.txt | bun src/cli.ts convert - -o notes.cog.md
bun src/cli.ts convert PAY-318                   # agent fetches it (Jira, etc.)
bun src/cli.ts convert https://example.com/spec  # agent fetches the URL
bun src/cli.ts convert ticket.md --update ticket.cog.md   # refresh, keeping ids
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
   the last attempt to `<out>.rejected` and exits 1. If classification fails,
   no document is produced.
5. On success, cogitate records `kind`, `source`, `source-file`, `source-sha256`,
   and `converted-by` in the front matter and seals the document. A source the agent
   fetched is saved as `<name>.source.md` next to the output.

`convert --update` classifies the current source again, so a task document can
become informational (or vice versa) while preserving IDs that still apply.
Older documents without `kind` remain supported.

Afterwards, `cogitate lint out.cog.md` checks the anchors against `source-file`
again. If the source changes, `L013` and `L012` show that the conversion is out
of date.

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

## Library

```ts
import { parse, verify, canonicalize, hashDocument, seal, connectAgent, convert } from "./src/index";

const { ok, diagnostics, document } = verify(source, { source: originalText });
```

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
2. smoke-tests the binaries on Linux (x64 and arm64), macOS arm64, Windows, and
   Alpine (musl),
3. creates the `vX.Y.Z` tag and release, with generated notes, and attaches
   the archives and `SHA256SUMS.txt`.

If any step fails, no release is created. Fix the problem and push again, or
run the workflow manually ("Run workflow"). A manual run rebuilds the current
version and creates the release, or re-uploads its assets if it already exists.
The Bun version is pinned in `.bun-version`.
