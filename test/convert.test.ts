import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentError,
  AgentTimeoutError,
  applyProvenance,
  canonicalize,
  connectAgent,
  convert,
  decidePermission,
  extractTag,
  hashDocument,
  hashSource,
  jcs,
  parse,
  splitAnchors,
  splitCommand,
  verify,
} from "../src/index";
import type { ItemBlock } from "../src/types";

const ROOT = new URL("..", import.meta.url).pathname;
const FAKE = join(ROOT, "test/fixtures/fake-agent.ts");
const CLI = join(ROOT, "src/cli.ts");
const tmp = mkdtempSync(join(tmpdir(), "cogitate-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SOURCE = `# BILL-42: Move invoice generation out of the monolith
Invoices are generated nightly by cron/invoice.rb.
We **must not** change the invoices schema before Q2.
The team would prefer Go for the new service.
Finance might depend on the CSV export format.
`;

const GOOD = `---
cogitate: 0.2
scope: invoice service extraction
---

# goal
Move invoice generation out of the monolith.

# facts
- [f1] Invoices are generated nightly by \`cron/invoice.rb\`. << "Invoices are generated nightly"
- ? [f2] Finance may depend on the CSV export. << "Finance might depend on the CSV export format"

# constraints
- ! [c1] No schema changes before Q2. << "must not change the invoices schema before Q2"
- ~ [c2] Prefer Go. << "would prefer Go"

# open
- [q1] Who owns the CSV consumer? Affects [f2]. << inferred
`;

const BAD = GOOD.replace(`No schema changes before Q2. << "must not change the invoices schema before Q2"`, "No schema changes before [c9].");
const INVENTED = GOOD.replace(`<< "would prefer Go"`, `<< "must ship by Friday"`);
const wrap = (doc: string) => `Here you go.\n<cogitate-document>\n${doc}\n</cogitate-document>`;

let n = 0;
function fakeAgent(turns: unknown[]) {
  const id = ++n;
  const scriptPath = join(tmp, `script-${id}.json`);
  const logPath = join(tmp, `log-${id}.json`);
  Bun.write(scriptPath, JSON.stringify({ turns }));
  return {
    command: ["bun", FAKE],
    env: { FAKE_SCRIPT: scriptPath, FAKE_LOG: logPath },
    events: async () => JSON.parse(await Bun.file(logPath).text()) as any[],
  };
}
const items = (src: string, i = 0) => parse(src).document.sections[i]!.blocks as ItemBlock[];
const codes = (src: string, source?: string) => verify(src, { source }).diagnostics.map((d) => d.code);

describe("anchors", () => {
  test("split trailing quote and inferred anchors", () => {
    expect(splitAnchors(`text [f1] << "a b" << \u201Cc\u201D << "say \\"hi\\""`)).toEqual({
      text: "text [f1]",
      anchors: ["a b", "c", 'say "hi"'],
      inferred: false,
    });
    expect(splitAnchors("guess << inferred")).toEqual({ text: "guess", anchors: [], inferred: true });
    expect(splitAnchors("a << b is not an anchor")).toEqual({ text: "a << b is not an anchor", anchors: [], inferred: false });
  });

  test("anchors are removed from text and do not produce references", () => {
    const [a] = items(`# facts\n- [f1] see [f2] << "quote with [x1] inside"\n`);
    expect([a!.text, a!.refs, a!.anchors]).toEqual(["see [f2]", ["f2"], ["quote with [x1] inside"]]);
  });

  test("anchors are part of the canonical form and the hash", () => {
    const a = parse(`# facts\n- one << "x"\n`).document;
    const b = parse(`# facts\n- one << "y"\n`).document;
    expect(jcs(canonicalize(a))).toContain('"anchors":["x"]');
    expect(hashDocument(a)).not.toBe(hashDocument(b));
  });
});

describe("grounding lint", () => {
  const header = "---\ncogitate: 0.2\n---\n";
  test("L014 only applies with grounding: required, to grounded sections, and accepts inferred", () => {
    const doc = `${header}# goal\n- unanchored goal\n# facts\n- [f1] a\n- [f2] b << inferred\n`;
    expect(codes(doc)).toEqual([]);
    expect(codes(doc + "# check\ngrounding: required\n")).toEqual(["L014"]);
  });

  test("L012 matches with case, whitespace, emphasis and typographic quote normalization", () => {
    const src = "We **MUST**  not\nbreak the \u201Cv1\u201D API\u2019s clients.";
    expect(codes(`${header}# facts\n- a << "must not break the \\"v1\\" API's clients"\n`, src)).toEqual([]);
    expect(codes(`${header}# facts\n- a << "must break"\n`, src)).toEqual(["L012"]);
    expect(codes(`${header}# facts\n- a << ""\n`, src)).toEqual(["L012"]);
  });

  test("L013 on source hash mismatch, L015 without a source", () => {
    const doc = `---\ncogitate: 0.2\nsource-sha256: ${hashSource(SOURCE)}\n---\n# facts\n- a << "prefer Go"\n`;
    expect(codes(doc, SOURCE)).toEqual([]);
    expect(codes(doc, SOURCE + "changed")).toEqual(["L013"]);
    expect(codes(doc)).toEqual(["L015"]);
  });

  test("source hash ignores line endings and BOM", () => {
    expect(hashSource("\uFEFFa\r\nb")).toBe(hashSource("a\nb"));
  });
});

describe("conversion helpers", () => {
  test("extractTag takes the last block and unwraps a code fence", () => {
    expect(extractTag("<t>one</t> then <t>\n```markdown\ntwo\n```\n</t>", "t")).toBe("two");
    expect(extractTag("no tags", "t")).toBeNull();
  });

  test("applyProvenance owns version, provenance and the check section", () => {
    const out = applyProvenance(`---\ncogitate: 0.1\nscope: s\nsource: wrong\n---\n# goal\nx\n# check\nsha256: abc\n`, {
      source: "ticket.md",
      sourceFile: "ticket.md",
      sourceSha256: "f".repeat(64),
      convertedBy: "agent 1.0",
    });
    const { document } = parse(out);
    expect(document.meta).toEqual({
      cogitate: "0.2",
      scope: "s",
      source: "ticket.md",
      "source-file": "ticket.md",
      "source-sha256": "f".repeat(64),
      "converted-by": "agent 1.0",
    });
    expect(document.check!.entries.map((e) => `${e.key}: ${e.value}`)).toEqual(["require: goal", "grounding: required"]);
  });

  test("splitCommand honors quotes", () => {
    expect(splitCommand(`droid exec --output-format acp`)).toEqual(["droid", "exec", "--output-format", "acp"]);
    expect(splitCommand(`run "a b" 'c d' ""`)).toEqual(["run", "a b", "c d", ""]);
    expect(() => splitCommand(`bad "quote`)).toThrow();
  });

  test("decidePermission allows read-like tools and rejects the rest", () => {
    const req = (kind: any) => ({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind },
      options: [
        { optionId: "yes", name: "Yes", kind: "allow_once" as const },
        { optionId: "no", name: "No", kind: "reject_once" as const },
      ],
    });
    expect(decidePermission(req("fetch"), "read-only").response.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    expect(decidePermission(req("execute"), "read-only").response.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(decidePermission(req("execute"), "allow-all").allowed).toBe(true);
  });
});

describe("ACP client with a fake agent", () => {
  test("permission requests follow the policy", async () => {
    const fake = fakeAgent([
      { permission: { kind: "read", title: "Read ticket" }, reply: "one" },
      { permission: { kind: "execute", title: "rm -rf" }, reply: "two" },
    ]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    expect(session.agentName).toBe("fake-agent 1.0.0");
    expect(await session.prompt("a")).toBe("one");
    expect(await session.prompt("b")).toBe("two");
    await session.close();
    const perms = (await fake.events()).filter((e) => e.type === "permission");
    expect(perms.map((p) => [p.kind, p.outcome.optionId])).toEqual([["read", "allow"], ["execute", "reject"]]);
  });

  test("a turn that exceeds the timeout is cancelled", async () => {
    const fake = fakeAgent([{ hang: true }]);
    const session = await connectAgent({ command: fake.command, env: fake.env, timeoutMs: 300 });
    await expect(session.prompt("x")).rejects.toBeInstanceOf(AgentTimeoutError);
    await session.close();
    expect((await fake.events()).some((e) => e.type === "cancel")).toBe(true);
  });

  test("an agent that exits is reported with its exit code", async () => {
    await expect(connectAgent({ command: ["bun", "-e", "process.exit(3)"] })).rejects.toThrow(/exited with code 3/);
    await expect(connectAgent({ command: ["definitely-not-a-command-xyz"] })).rejects.toBeInstanceOf(AgentError);
  });
});

describe("convert", () => {
  const provenance = { source: "ticket.md", sourceFile: "ticket.md" };

  test("repairs a failing document after feedback", async () => {
    const fake = fakeAgent([{ reply: wrap(BAD) }, { reply: wrap(GOOD) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ticket.md", text: SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
    expect(verify(result.document!, { source: SOURCE }).diagnostics).toEqual([]);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt").map((e) => e.text as string);
    expect(prompts[0]).toContain("Invoices are generated nightly");
    expect(prompts[1]).toContain("L002: unresolved reference [c9]");
    expect(prompts[1]).toContain("L014");
    expect(parse(result.document!).document.meta["converted-by"]).toBe("fake-agent 1.0.0");
  });

  test("gives up after max attempts when an anchor is invented", async () => {
    const fake = fakeAgent([{ reply: wrap(INVENTED) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance, maxAttempts: 2 });
    await session.close();
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["L012"]);
    expect(result.document).toContain("must ship by Friday");
  });

  test("a reply without the document tag is reported back", async () => {
    const fake = fakeAgent([{ reply: "I could not do it." }, { reply: wrap(GOOD) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("did not contain a <cogitate-document> block");
  });

  test("update mode reports id changes", async () => {
    const updated = GOOD.replace(/- ~ \[c2\].*\n/, "");
    const fake = fakeAgent([{ reply: wrap(updated) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance, existing: GOOD });
    await session.close();
    expect(result.idChanges).toEqual({ added: [], removed: ["c2"] });
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[0].text).toContain("<existing-document>");
  });
});

describe("convert CLI", () => {
  async function cli(args: string[], env: Record<string, string>, cwd = tmp) {
    const proc = Bun.spawn(["bun", CLI, ...args], { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  }

  test("converts a local file and the output lints clean against it", async () => {
    const dir = mkdtempSync(join(tmp, "local-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeAgent([{ reply: wrap(GOOD) }]);
    const r = await cli(["convert", "ticket.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("ticket.cog.md: converted in 1 attempt(s)");
    const lint = await cli(["lint", "ticket.cog.md"], {}, dir);
    expect([lint.code, lint.stdout.trim()]).toEqual([0, "ticket.cog.md: ok"]);
    await Bun.write(join(dir, "ticket.md"), SOURCE.replace("would prefer Go", "would prefer Rust"));
    const stale = await cli(["lint", "ticket.cog.md"], {}, dir);
    expect(stale.code).toBe(1);
    expect(stale.stdout).toContain("L012");
    expect(stale.stdout).toContain("L013");
  });

  test("agent-fetched sources are saved as a snapshot", async () => {
    const dir = mkdtempSync(join(tmp, "fetch-"));
    const fake = fakeAgent([{ reply: `<cogitate-source>\n${SOURCE}</cogitate-source>\n${wrap(GOOD)}` }]);
    const r = await cli(["convert", "BILL-42", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    const doc = await Bun.file(join(dir, "BILL-42.cog.md")).text();
    expect(parse(doc).document.meta).toMatchObject({ source: "BILL-42", "source-file": "BILL-42.source.md" });
    expect(await Bun.file(join(dir, "BILL-42.source.md")).text()).toBe(SOURCE.trimEnd());
    const lint = await cli(["lint", "BILL-42.cog.md"], {}, dir);
    expect(lint.code).toBe(0);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[0].text).toContain(`retrieve "BILL-42"`);
  });

  test("snapshot names keep dots in derived output names", async () => {
    const dir = mkdtempSync(join(tmp, "url-"));
    const fake = fakeAgent([{ reply: `<cogitate-source>\n${SOURCE}</cogitate-source>\n${wrap(GOOD)}` }]);
    const r = await cli(["convert", "https://example.com/t.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(await Bun.file(join(dir, "example.com-t.md.cog.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "example.com-t.md.source.md")).exists()).toBe(true);
  });

  test("failed conversions exit 1 and keep the last attempt", async () => {
    const dir = mkdtempSync(join(tmp, "fail-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeAgent([{ reply: wrap(INVENTED) }]);
    const r = await cli(["convert", "ticket.md", "--max-attempts", "2", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("conversion failed after 2 attempt(s)");
    expect(r.stderr).toContain("ticket.cog.md.rejected:");
    expect(await Bun.file(join(dir, "ticket.cog.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, "ticket.cog.md.rejected")).exists()).toBe(true);
  });

  test("usage errors exit 2", async () => {
    const r = await cli(["convert", "missing-file.md"], {});
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("file not found");
  });
});
