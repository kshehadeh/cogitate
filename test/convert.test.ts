import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentError,
  AgentTimeoutError,
  applyProvenance,
  canonicalize,
  classificationPrompt,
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
  type AgentProgress,
} from "../src/index";
import type { ItemBlock } from "../src/types";
import type { SourceKind } from "../src/types";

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
const INFO_SOURCE = `# Cache behavior reference
The cache stores responses for 60 seconds.
Requests within 60 seconds reuse the cached response.
The overview says the cache stores responses for 120 seconds.
This document describes existing behavior, not a request to change it.
`;
const INFO = `---
cogitate: 0.2
kind: informational
scope: cache behavior
---
# summary
The reference describes response caching, with conflicting lifetime claims.
# facts
- [f1] Responses are cached for 60 seconds. << "cache stores responses for 60 seconds"
- [f2] Requests within 60 seconds reuse the cached response. << "Requests within 60 seconds reuse the cached response"
- [f3] The overview reports a 120-second lifetime. << "overview says the cache stores responses for 120 seconds"
# relationships
- [r1] [f1] explains the reuse window in [f2]. << inferred
# inconsistencies
- ? [i1] [f1] and [f3] report different cache lifetimes; the source does not resolve this. << inferred
`;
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
function fakeConverter(turns: unknown[], kind: SourceKind = "task-oriented", source = SOURCE) {
  return fakeAgent([{ reply: `<cogitate-kind>${kind}</cogitate-kind>\n<cogitate-source>\n${source}</cogitate-source>` }, ...turns]);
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

  test("informational sections are known and preserve fact references", () => {
    expect(verify(INFO, { source: INFO_SOURCE }).diagnostics).toEqual([]);
    const doc = parse(INFO).document;
    expect(doc.sections.map((s) => s.name)).toEqual(["summary", "facts", "relationships", "inconsistencies"]);
    expect((doc.sections[3]!.blocks[0] as ItemBlock).refs).toEqual(["f1", "f3"]);
    expect((doc.sections[3]!.blocks[0] as ItemBlock).marker).toBe("uncertain");
  });

  test("relationship and inconsistency items require grounding and two actual facts", () => {
    const check = "\n# check\ngrounding: required\n";
    const ungrounded = INFO.replace(/\s*<< inferred/g, "");
    expect(codes(ungrounded + check, INFO_SOURCE)).toEqual(["L014", "L014"]);
    expect(codes(INFO.replace("[f1] explains", "[r1] explains"), INFO_SOURCE)).toContain("L018");
    expect(codes(INFO.replace("[f1] and [f3]", "[f1] and [r1]"), INFO_SOURCE)).toContain("L018");
    expect(codes(INFO.replace("[f1] and [f3]", "[f1] and [f1]"), INFO_SOURCE)).toContain("L018");
    expect(codes(INFO.replace("- [f1] Responses", "- Responses"), INFO_SOURCE)).toContain("L019");
  });

  test("informational kind validates the ordered structure and rejects invented tasks or goals", () => {
    expect(codes(INFO.replace("# summary", "# goal"), INFO_SOURCE)).toContain("L017");
    expect(codes(INFO.replace("# summary", "# relationships").replace("# relationships\n- [r1]", "# summary\n- [r1]"), INFO_SOURCE)).toContain("L017");
    expect(codes(INFO + "\n# tasks\n- [ ] Change the cache. << inferred\n", INFO_SOURCE)).toContain("L017");
    expect(codes(INFO.replace("kind: informational", "kind: other"), INFO_SOURCE)).toContain("L016");
  });

  test("summary items are grounded and apparent conflicts do not affect older documents", () => {
    const summaryItem = INFO.replace("The reference describes response caching, with conflicting lifetime claims.", "- Cache behavior reference.");
    expect(codes(summaryItem + "\n# check\ngrounding: required\n", INFO_SOURCE)).toContain("L014");
    expect(verify(GOOD, { source: SOURCE }).diagnostics).toEqual([]);
  });
});

describe("conversion helpers", () => {
  test("classification uses whole-source intent before conversion, including fetched content", () => {
    const prompt = classificationPrompt({ mode: "text", label: "BILL-42", text: INFO_SOURCE });
    expect(prompt).toContain("before converting or summarizing");
    expect(prompt).toContain("not its filename, URL, ticket key, or isolated words");
    expect(prompt).toContain('reference manual saying "must"');
    expect(prompt).toContain("For mixed sources");
    expect(prompt).toContain(INFO_SOURCE.trim());
    const fetched = classificationPrompt({ mode: "fetch", reference: "https://example.com" });
    expect(fetched).toContain("Classify the actual retrieved content");
    expect(fetched).toContain("<cogitate-source>");
  });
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
      kind: "task-oriented",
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
  test("streams selected progress, merges partial tools, and excludes payloads", async () => {
    const fake = fakeAgent([{ updates: [
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hidden thought" } },
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hidden user" } },
      { sessionUpdate: "tool_call", toolCallId: "a", title: "Fetch source", kind: "fetch", rawInput: "hidden input" },
      { sessionUpdate: "tool_call", toolCallId: "b", title: "Search source", kind: "search", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "a", title: null, kind: null, status: null, rawOutput: "hidden result" },
      { sessionUpdate: "tool_call_update", toolCallId: "b", status: "failed" },
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
      { sessionUpdate: "tool_call_update", toolCallId: "c", status: "completed" },
      { sessionUpdate: "plan", entries: [{ content: "Convert source", priority: "high", status: "in_progress", _meta: { secret: "hidden metadata" } }] },
    ], delayMs: 150, reply: "document text" }, { reply: "next turn", updates: [
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" },
    ] }]);
    const progress: AgentProgress[] = [];
    let firstTool: () => void = () => {};
    const seenTool = new Promise<void>((resolve) => { firstTool = resolve; });
    const session = await connectAgent({ ...fake, onProgress: (event) => {
      progress.push(event);
      if (event.type === "tool") firstTool();
    } });
    try {
      let finished = false;
      const reply = session.prompt("x").then((text) => { finished = true; return text; });
      await seenTool;
      expect(finished).toBe(false);
      expect(await reply).toBe("document text");
      expect(progress).toEqual([
        { type: "turn_started" },
        { type: "tool", toolCallId: "a", title: "Fetch source", kind: "fetch", status: "pending" },
        { type: "tool", toolCallId: "b", title: "Search source", kind: "search", status: "in_progress" },
        { type: "tool", toolCallId: "a", title: "Fetch source", kind: "fetch", status: "in_progress" },
        { type: "tool", toolCallId: "b", title: "Search source", kind: "search", status: "failed" },
        { type: "tool", toolCallId: "a", title: "Fetch source", kind: "fetch", status: "completed" },
        { type: "tool", toolCallId: "c", title: "Agent tool", kind: "other", status: "completed" },
        { type: "plan", entries: [{ content: "Convert source", status: "in_progress" }] },
        { type: "turn_finished" },
      ]);
      expect(await session.prompt("y")).toBe("next turn");
      expect(progress.slice(-3)).toEqual([
        { type: "turn_started" },
        { type: "tool", toolCallId: "a", title: "Agent tool", kind: "other", status: "in_progress" },
        { type: "turn_finished" },
      ]);
    } finally {
      await session.close();
    }
  });

  test("reports turn finished on refusal and process failure", async () => {
    for (const turn of [{ stopReason: "refusal" }, { exitCode: 4 }]) {
      const fake = fakeAgent([turn]);
      const progress: AgentProgress[] = [];
      const session = await connectAgent({ ...fake, onProgress: (event) => progress.push(event) });
      try {
        await expect(session.prompt("x")).rejects.toBeInstanceOf(AgentError);
        expect(progress).toEqual([{ type: "turn_started" }, { type: "turn_finished" }]);
      } finally {
        await session.close();
      }
    }
  });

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
    const progress: AgentProgress[] = [];
    const session = await connectAgent({ command: fake.command, env: fake.env, timeoutMs: 300, onProgress: (event) => progress.push(event) });
    await expect(session.prompt("x")).rejects.toBeInstanceOf(AgentTimeoutError);
    await session.close();
    expect((await fake.events()).some((e) => e.type === "cancel")).toBe(true);
    expect(progress).toEqual([{ type: "turn_started" }, { type: "turn_finished" }]);
  });

  test.each([
    ["initialize", "initializing ACP"],
    ["session/new", "opening the ACP session"],
  ])("a stalled %s request times out before the first prompt", async (stage, message) => {
    const fake = fakeAgent([]);
    const error = await connectAgent({
      command: fake.command, env: { ...fake.env, FAKE_SETUP_HANG: stage }, timeoutMs: 500,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentTimeoutError);
    expect((error as Error).message).toContain(message);
  });

  test("an agent that exits is reported with its exit code", async () => {
    await expect(connectAgent({ command: ["bun", "-e", "process.exit(3)"] })).rejects.toThrow(/exited with code 3/);
    await expect(connectAgent({ command: ["definitely-not-a-command-xyz"] })).rejects.toBeInstanceOf(AgentError);
  });
});

describe("convert", () => {
  const provenance = { source: "ticket.md", sourceFile: "ticket.md" };

  test("repairs a failing document after feedback", async () => {
    const fake = fakeConverter([{ reply: wrap(BAD) }, { reply: wrap(GOOD) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ticket.md", text: SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
    expect(verify(result.document!, { source: SOURCE }).diagnostics).toEqual([]);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt").map((e) => e.text as string);
    expect(prompts[0]).toContain("Invoices are generated nightly");
    expect(prompts[1]).toContain("The source has been classified as task-oriented");
    expect(prompts[2]).toContain("L002: unresolved reference [c9]");
    expect(prompts[2]).toContain("L014");
    expect(parse(result.document!).document.meta["converted-by"]).toBe("fake-agent 1.0.0");
  });

  test("gives up after max attempts when an anchor is invented", async () => {
    const fake = fakeConverter([{ reply: wrap(INVENTED) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance, maxAttempts: 2 });
    await session.close();
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["L012"]);
    expect(result.document).toContain("must ship by Friday");
  });

  test("a reply without the document tag is reported back", async () => {
    const fake = fakeConverter([{ reply: "I could not do it." }, { reply: wrap(GOOD) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[2].text).toContain("did not contain a <cogitate-document> block");
  });

  test("update mode reports id changes", async () => {
    const updated = GOOD.replace(/- ~ \[c2\].*\n/, "");
    const fake = fakeConverter([{ reply: wrap(updated) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "t", text: SOURCE }, provenance, existing: GOOD });
    await session.close();
    expect(result.idChanges).toEqual({ added: [], removed: ["c2"] });
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("<existing-document>");
  });

  test("classifies before informational conversion and seals the matching requirements", async () => {
    const fake = fakeConverter([{ reply: wrap(INFO) }], "informational", INFO_SOURCE);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "reference.md", text: INFO_SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    expect(verify(result.document!, { source: INFO_SOURCE }).diagnostics).toEqual([]);
    const doc = parse(result.document!).document;
    expect(doc.meta.kind).toBe("informational");
    expect(doc.check!.entries.find((e) => e.key === "require")!.value).toBe("summary, facts, relationships");
    expect(doc.sections.some((s) => s.name === "goal")).toBe(false);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[0].text).toContain("Do not produce a Cogitate document yet");
    expect(prompts[1].text).toContain("The source has been classified as informational");
    expect(prompts[1].text).toContain("Never manufacture inconsistencies");
  });

  test("missing informational sections are repaired without changing classification", async () => {
    const fake = fakeConverter([{ reply: wrap(INFO.replace(/# relationships\n.*\n/, "")) }, { reply: wrap(INFO) }], "informational", INFO_SOURCE);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: INFO_SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[2].text).toContain('required section "relationships" is missing');
    expect(parse(result.document!).document.meta.kind).toBe("informational");
  });

  test("a task-shaped reply cannot override an informational classification", async () => {
    const fake = fakeConverter([{ reply: wrap(GOOD) }], "informational", SOURCE);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: SOURCE }, provenance, maxAttempts: 1 });
    await session.close();
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("L017");
    expect(parse(result.document!).document.meta.kind).toBe("informational");
  });

  test("informational sources without supported relationships do not invent them or inconsistencies", async () => {
    const single = INFO_SOURCE.split("\n")[1]!;
    const doc = `---\ncogitate: 0.2\n---\n# summary\nThe cache stores responses.\n# facts\n- [f1] Responses are cached for 60 seconds. << "cache stores responses for 60 seconds"\n# relationships\nNo relationships supported by the source.\n`;
    const fake = fakeConverter([{ reply: wrap(doc) }], "informational", single);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: single }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(verify(result.document!, { source: single }).diagnostics).toEqual([]);
    expect(parse(result.document!).document.sections.map((s) => s.name)).toEqual(["summary", "facts", "relationships"]);
  });

  test("update reclassifies the current source and preserves still-valid fact ids", async () => {
    const existing = INFO.replace("kind: informational", "kind: task-oriented").replace("# summary", "# goal");
    const fake = fakeConverter([{ reply: wrap(INFO) }], "informational", INFO_SOURCE);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: INFO_SOURCE }, provenance, existing });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.idChanges).toEqual({ added: [], removed: [] });
    expect(parse(result.document!).document.meta.kind).toBe("informational");
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("classification takes precedence");
  });

  test("classification failures are retried before any conversion", async () => {
    const fake = fakeAgent([{ reply: "It is a reference." }, { reply: "<cogitate-kind>informational</cogitate-kind>" }, { reply: wrap(INFO) }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: INFO_SOURCE }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("Fix these problems");
    expect(prompts[1].text).toContain("Do not produce a Cogitate document yet");
    expect(prompts[2].text).toContain("The source has been classified as informational");
  });

  test("exhausted classification failures return no document", async () => {
    const fake = fakeAgent([{ reply: "<cogitate-kind>mixed</cogitate-kind>" }]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "text", label: "ref", text: INFO_SOURCE }, provenance, maxAttempts: 2 });
    await session.close();
    expect(result.ok).toBe(false);
    expect(result.document).toBeNull();
    expect(result.attempts).toBe(2);
    expect(result.problems[0]).toContain("<cogitate-kind>");
    expect((await fake.events()).filter((e) => e.type === "prompt")).toHaveLength(2);
  });

  test("fetched content must be present before classification can proceed", async () => {
    const fake = fakeAgent([
      { reply: "<cogitate-kind>informational</cogitate-kind>" },
      { reply: `<cogitate-kind>informational</cogitate-kind><cogitate-source>${INFO_SOURCE}</cogitate-source>` },
      { reply: `<cogitate-source>replacement source</cogitate-source>${wrap(INFO)}` },
    ]);
    const session = await connectAgent({ command: fake.command, env: fake.env });
    const result = await convert({ session, source: { mode: "fetch", reference: "https://example.com" }, provenance });
    await session.close();
    expect(result.ok).toBe(true);
    expect(result.sourceText).toBe(INFO_SOURCE.trimEnd());
    expect(verify(result.document!, { source: result.sourceText }).diagnostics).toEqual([]);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("before classifying it");
    expect(prompts[2].text).toContain(INFO_SOURCE.trim());
    expect(prompts[2].text).not.toContain("First retrieve");
  });
});

describe("context CLI", () => {
  async function cli(args: string[], env: Record<string, string>, cwd = tmp) {
    const proc = Bun.spawn(["bun", CLI, ...args], { cwd, env: { ...process.env, COGITATE_HOME: join(cwd, ".home"), ...env }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  }
  /** The single stored context folder for a test directory. */
  function stored(dir: string) {
    const names = readdirSync(join(dir, ".home")).filter((name) => name !== "logs");
    expect(names).toHaveLength(1);
    const d = join(dir, ".home", names[0]!);
    return { name: names[0]!, dir: d, context: join(d, "context.cog.md"), source: join(d, "source.md"), meta: join(d, "input.json") };
  }

  test("converts a local file into the store, linked to the original, and lints clean against it", async () => {
    const dir = mkdtempSync(join(tmp, "local-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    const r = await cli(["context", "ticket.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    const s = stored(dir);
    expect(s.name).toMatch(/^ticket-[0-9a-f]{8}$/);
    expect(r.stdout).toContain(`${s.name}/context.cog.md: converted in 1 attempt(s)`);
    expect(await Bun.file(join(dir, "ticket.cog.md")).exists()).toBe(false);
    expect(await Bun.file(s.source).exists()).toBe(false);
    expect(parse(await Bun.file(s.context).text()).document.meta["source-file"]).toBe(realpathSync(join(dir, "ticket.md")));
    const meta = await Bun.file(s.meta).json();
    expect(meta).toMatchObject({ input: "ticket.md", identity: realpathSync(join(dir, "ticket.md")), kind: "task-oriented" });
    const lint = await cli(["lint", s.context], {}, dir);
    expect([lint.code, lint.stdout.trim()]).toEqual([0, `${s.context}: ok`]);
    await Bun.write(join(dir, "ticket.md"), SOURCE.replace("would prefer Go", "would prefer Rust"));
    const stale = await cli(["lint", s.context], {}, dir);
    expect(stale.code).toBe(1);
    expect(stale.stdout).toContain("L012");
    expect(stale.stdout).toContain("L013");
  });

  test("the same input from another directory reuses its folder and refreshes it, keeping ids", async () => {
    const dir = mkdtempSync(join(tmp, "rerun-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const env = { COGITATE_HOME: join(dir, ".home") };
    const first = fakeConverter([{ reply: wrap(GOOD) }]);
    expect((await cli(["context", "ticket.md", "--agent", first.command.join(" ")], { ...first.env, ...env }, dir)).code).toBe(0);
    const s = stored(dir);
    const { createdAt } = await Bun.file(s.meta).json();
    const updated = GOOD.replace(/- ~ \[c2\].*\n/, "");
    const second = fakeConverter([{ reply: wrap(updated) }]);
    const sub = mkdtempSync(join(dir, "elsewhere-"));
    const r = await cli(["context", join(dir, "ticket.md"), "--agent", second.command.join(" ")], { ...second.env, ...env }, sub);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("updating stored context");
    expect(r.stdout).toContain("ids added: none; removed: c2");
    expect(stored(dir).name).toBe(s.name);
    const prompts = (await second.events()).filter((e) => e.type === "prompt");
    expect(prompts[1].text).toContain("<existing-document>");
    expect(prompts[1].text).toContain("would prefer Go");
    const meta = await Bun.file(s.meta).json();
    expect(meta.createdAt).toBe(createdAt);
    expect(meta.updatedAt >= createdAt).toBe(true);
  });

  test("-o still writes next to the chosen path without creating a stored context", async () => {
    const dir = mkdtempSync(join(tmp, "explicit-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    const r = await cli(["context", "ticket.md", "-o", "out/ticket.cog.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(parse(await Bun.file(join(dir, "out/ticket.cog.md")).text()).document.meta["source-file"]).toBe("../ticket.md");
    expect(readdirSync(join(dir, ".home"))).toEqual(["logs"]);
  });

  test("shows filtered tool and plan progress on stderr without verbose", async () => {
    const dir = mkdtempSync(join(tmp, "progress-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD), updates: [
      { sessionUpdate: "tool_call", toolCallId: "a", title: "Read source", kind: "read", status: "pending", rawInput: "hidden input" },
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", rawOutput: "hidden result" },
      { sessionUpdate: "plan", entries: [{ content: "Generate document", priority: "high", status: "in_progress" }] },
      { sessionUpdate: "plan", entries: [{ content: "Generate document", priority: "high", status: "in_progress" }] },
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hidden thought" } },
    ] }]);
    const r = await cli(["context", "ticket.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stderr.match(/Read source: working/g)).toHaveLength(1);
    expect(r.stderr).toContain("Read source: completed");
    expect(r.stderr.match(/agent plan: Generate document/g)).toHaveLength(1);
    expect(r.stderr).toContain("validating document");
    expect(r.stderr).not.toContain("hidden");
    expect(r.stderr).not.toContain("<cogitate-document>");
    expect(r.stderr).not.toContain("tool:");
    expect(r.stdout).not.toContain("Read source");
  });

  test("supports inline values, attached -o, and the agent environment default with CLI override", async () => {
    const dir = mkdtempSync(join(tmp, "options-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    const env = { ...fake.env, COGITATE_AGENT: fake.command.join(" ") };
    const r = await cli(["context", "--max-attempts=1", "--timeout=10", "-ofirst.cog.md", "ticket.md"], env, dir);
    expect(r.code).toBe(0);
    expect(await Bun.file(join(dir, "first.cog.md")).exists()).toBe(true);
    const override = await cli(["context", "ticket.md", "--output=second.cog.md", "--agent", fake.command.join(" ")],
      { ...fake.env, COGITATE_AGENT: "not-a-real-agent" }, dir);
    expect(override.code).toBe(0);
    expect(await Bun.file(join(dir, "second.cog.md")).exists()).toBe(true);
    expect(readdirSync(join(dir, ".home"))).toEqual(["logs"]);
  });

  test("quiet CLI turns show elapsed progress and stop after completion", async () => {
    const dir = mkdtempSync(join(tmp, "quiet-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD), delayMs: 10_200 }]);
    const r = await cli(["context", "ticket.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stderr.match(/agent working… \(10s elapsed\)/g)).toHaveLength(1);
    expect(r.stderr.trim().endsWith("document passed validation")).toBe(true);
    expect(r.stdout).not.toContain("elapsed");
  }, 15_000);

  test("verbose keeps permission logging alongside concise progress", async () => {
    const dir = mkdtempSync(join(tmp, "verbose-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD), permission: { kind: "read", title: "Read ticket" }, updates: [
      { sessionUpdate: "tool_call", toolCallId: "a", title: "Read ticket", kind: "read", status: "completed" },
    ] }]);
    const r = await cli(["context", "ticket.md", "--verbose", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("permission allowed: Read ticket (read)");
    expect(r.stderr).toContain("tool: Read ticket (read)");
    expect(r.stderr).toContain("Read ticket: completed");
  });

  test("agent-fetched sources are saved as a snapshot in the stored folder", async () => {
    const dir = mkdtempSync(join(tmp, "fetch-"));
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    const r = await cli(["context", "BILL-42", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    const s = stored(dir);
    expect(s.name).toMatch(/^BILL-42-[0-9a-f]{8}$/);
    const doc = await Bun.file(s.context).text();
    expect(parse(doc).document.meta).toMatchObject({ source: "BILL-42", "source-file": "source.md" });
    expect(await Bun.file(s.source).text()).toBe(SOURCE.trimEnd());
    expect(await Bun.file(s.meta).json()).toMatchObject({ input: "BILL-42", identity: "BILL-42" });
    const lint = await cli(["lint", s.context], {}, dir);
    expect(lint.code).toBe(0);
    const prompts = (await fake.events()).filter((e) => e.type === "prompt");
    expect(prompts[0].text).toContain(`retrieve "BILL-42"`);
  });

  test("informational file conversion uses summary, facts, relationships, and optional conflicts", async () => {
    const dir = mkdtempSync(join(tmp, "informational-"));
    await Bun.write(join(dir, "reference.md"), INFO_SOURCE);
    const fake = fakeConverter([{ reply: wrap(INFO) }], "informational", INFO_SOURCE);
    const r = await cli(["context", "reference.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("source kind: informational");
    const s = stored(dir);
    const doc = parse(await Bun.file(s.context).text()).document;
    expect(doc.meta.kind).toBe("informational");
    expect(doc.sections.map((sec) => sec.name)).toEqual(["summary", "facts", "relationships", "inconsistencies"]);
    expect((await Bun.file(s.meta).json()).kind).toBe("informational");
    const lint = await cli(["lint", s.context], {}, dir);
    expect([lint.code, lint.stdout.trim()]).toEqual([0, `${s.context}: ok`]);
  });

  test("informational URL conversion classifies fetched text and saves the classified snapshot", async () => {
    const dir = mkdtempSync(join(tmp, "info-fetch-"));
    const fake = fakeConverter([{ reply: wrap(INFO) }], "informational", INFO_SOURCE);
    const r = await cli(["context", "https://example.com/reference", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    const s = stored(dir);
    expect(s.name).toMatch(/^example\.com-reference-[0-9a-f]{8}$/);
    expect(await Bun.file(s.source).text()).toBe(INFO_SOURCE.trimEnd());
    expect(parse(await Bun.file(s.context).text()).document.meta.kind).toBe("informational");
    expect((await cli(["lint", s.context], {}, dir)).code).toBe(0);
  });

  test("store keys keep dots, and different inputs with the same name get different folders", async () => {
    const dir = mkdtempSync(join(tmp, "url-"));
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    expect((await cli(["context", "https://example.com/t.md", "--agent", fake.command.join(" ")], fake.env, dir)).code).toBe(0);
    expect((await cli(["context", "http://example.com/t.md", "--agent", fake.command.join(" ")], fake.env, dir)).code).toBe(0);
    const names = readdirSync(join(dir, ".home")).filter((name) => name !== "logs").sort();
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toMatch(/^example\.com-t\.md-[0-9a-f]{8}$/);
  });

  test("failed conversions exit 1 and keep the last attempt in the store", async () => {
    const dir = mkdtempSync(join(tmp, "fail-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(INVENTED) }]);
    const r = await cli(["context", "ticket.md", "--max-attempts", "2", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("conversion failed after 2 attempt(s)");
    expect(r.stderr).toContain("context.cog.md.rejected:");
    const s = stored(dir);
    expect(await Bun.file(s.context).exists()).toBe(false);
    expect(await Bun.file(`${s.context}.rejected`).exists()).toBe(true);
  });

  test("the old convert name still works with a notice", async () => {
    const dir = mkdtempSync(join(tmp, "alias-"));
    await Bun.write(join(dir, "ticket.md"), SOURCE);
    const fake = fakeConverter([{ reply: wrap(GOOD) }]);
    const r = await cli(["convert", "ticket.md", "--agent", fake.command.join(" ")], fake.env, dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('"convert" is now "context"');
    expect(await Bun.file(stored(dir).context).exists()).toBe(true);
  });

  test("usage errors exit 2", async () => {
    const r = await cli(["context", "missing-file.md"], {});
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("file not found");
  });
});
