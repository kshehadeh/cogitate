# cogitate

Cogitate is a context format that people can write quickly and an AI can read
consistently. It is Markdown with a few conventions: typed sections, strength
markers (`!` must, `~` prefer, `?` uncertain), `[id]` cross-references, and
optional `<< "quote"` anchors that tie items to a source document. Optional
deterministic checks catch broken references, missing sections, quotes that
aren't in the source, and edited or truncated content.

- [SPEC.md](SPEC.md): the format and its canonical form
- [PRIMER.md](PRIMER.md): a short prompt snippet that helps models read it
- [examples/](examples/): sample documents, including
  [a ticket](examples/sources/ticket.md) and
  [its conversion](examples/converted/pay-318.cog.md)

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
   sends the format rules, the conversion rules, and the source. For a URL or
   ticket key, the agent fetches the source and sends back the text it fetched.
2. The reply is checked with the same linter, using `grounding: required`. Every
   item must quote the source (`<< "..."`) or be marked `<< inferred`, and every
   quote must actually appear in the source.
3. Any errors go back to the agent in the same session, up to `--max-attempts`
   (default 3). If it still fails, cogitate writes the last attempt to
   `<out>.rejected` and exits 1.
4. On success, cogitate records `source`, `source-file`, `source-sha256`, and
   `converted-by` in the front matter and seals the document. A source the agent
   fetched is saved as `<name>.source.md` next to the output.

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
summary.

## Library

```ts
import { parse, verify, canonicalize, hashDocument, seal, connectAgent, convert } from "./src/index";

const { ok, diagnostics, document } = verify(source, { source: originalText });
```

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

Release binaries are built by [.github/workflows/release.yml](.github/workflows/release.yml)
for linux-x64, linux-arm64, linux-x64-musl, linux-arm64-musl, darwin-x64,
darwin-arm64, and windows-x64.

1. Bump `version` in `package.json` and commit.
2. Create and publish a GitHub release whose tag matches, for example `v0.2.0`.
3. The workflow runs the checks, builds every archive, smoke-tests the binaries
   on Linux (x64 and arm64), macOS arm64, Windows, and Alpine (musl), then
   uploads the archives and `SHA256SUMS.txt` to the release.

The build fails if the tag doesn't match `package.json`. To rebuild an
existing release, run the workflow manually ("Run workflow") with its tag.
The Bun version is pinned in `.bun-version`.

The tests drive a scripted ACP agent (`test/fixtures/fake-agent.ts`) through
fixes after validation errors, invented quotes, fetched sources, permission
requests, timeouts, and update mode.
