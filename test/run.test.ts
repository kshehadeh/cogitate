import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connectAgent, parsePlan, RunAbortedError, runTask, type RunPhase, type TaskType } from "../src/index";
import { ago, runSummary, type RunRecord } from "../src/run/summary";

const ROOT = new URL("..", import.meta.url).pathname;
const FAKE = join(ROOT, "test/fixtures/fake-agent.ts");
const CLI = join(ROOT, "src/cli.ts");
const tmp = mkdtempSync(join(tmpdir(), "cogitate-run-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CONTEXT = `---
cogitate: 0.2
kind: task-oriented
scope: rename
---
# goal
Rename the config loader.
# constraints
- ! Keep the public API stable. << inferred
`;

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
const classification = (type: string) => ({ reply: `<cogitate-task-type>${type}</cogitate-task-type>` });
const plan = (p: unknown, implementation = true) => ({
  reply: `<cogitate-plan>${JSON.stringify(p)}</cogitate-plan>` +
    (implementation ? "<cogitate-implementation-plan>## Scope & Edge Cases\nKeep the API stable.</cogitate-implementation-plan>" : ""),
});
const done = (summary: string) => ({ reply: `<cogitate-status>done</cogitate-status><cogitate-summary>${summary}</cogitate-summary>` });
const delivered = (markdown: string) => ({ reply: `${done("verified").reply}<cogitate-deliverable>${markdown}</cogitate-deliverable>` });
const SMALL = { size: "small", summary: "Rename the loader", subtasks: [] };
const LARGE = { size: "large", summary: "Split the service", subtasks: [{ title: "Extract module", detail: "tests pass" }, { title: "Wire it up" }] };
const noQuestions = async () => { throw new Error("unexpected question"); };

async function withSession<T>(
  turns: unknown[], fn: (s: Awaited<ReturnType<typeof connectAgent>>, events: () => Promise<any[]>) => Promise<T>,
  type: TaskType | null = "Implementation",
) {
  const fake = fakeAgent(type ? [classification(type), ...turns] : turns);
  const session = await connectAgent({ command: fake.command, env: fake.env });
  try {
    return await fn(session, fake.events);
  } finally {
    await session.close();
  }
}
const prompts = async (events: () => Promise<any[]>) => (await events()).filter((e) => e.type === "prompt").map((e) => e.text as string);

describe("parsePlan", () => {
  test("validates size, summary, and subtasks", () => {
    expect(parsePlan(`<cogitate-plan>${JSON.stringify(SMALL)}</cogitate-plan>`)).toEqual(SMALL as any);
    expect(parsePlan(`<cogitate-plan>${JSON.stringify(LARGE)}</cogitate-plan>`)).toEqual({
      size: "large", summary: "Split the service", subtasks: [{ title: "Extract module", detail: "tests pass" }, { title: "Wire it up" }],
    });
    expect(parsePlan("no plan")).toContain("did not contain");
    expect(parsePlan("<cogitate-plan>{nope</cogitate-plan>")).toContain("not valid JSON");
    expect(parsePlan(`<cogitate-plan>{"size":"huge","summary":"x"}</cogitate-plan>`)).toContain('"size"');
    expect(parsePlan(`<cogitate-plan>{"size":"large","summary":"x","subtasks":[{"title":"one"}]}</cogitate-plan>`)).toContain("at least two");
    expect(parsePlan(`<cogitate-plan>{"size":"small","summary":"x","subtasks":[{"title":"ignored"}]}</cogitate-plan>`)).toMatchObject({ subtasks: [] });
  });
});

describe("runTask", () => {
  test("a small task starts immediately after assessment, then verifies, switching policy before execution", async () => {
    const turns = [
      { ...plan(SMALL), permission: { kind: "execute", title: "touch during assessment" } },
      { ...done("renamed"), permission: { kind: "execute", title: "rename files" } },
      done("verified"),
    ];
    await withSession(turns, async (session, events) => {
      const phases: RunPhase["phase"][] = [];
      const result = await runTask({
        session, context: CONTEXT, ask: noQuestions,
        beforeExecute: () => session.setPolicy("allow-all"),
        onPhase: (e) => phases.push(e.phase),
      });
      expect(result).toMatchObject({ ok: true, taskType: "Implementation", problem: null, steps: [{ title: "Rename the loader", status: "done", summary: "renamed" }] });
      expect(result.plan?.implementationPlan).toContain("Keep the API stable.");
      expect(result.verification?.summary).toBe("verified");
      expect(phases).toEqual(["assess", "classified", "planned", "execute", "step", "verify", "step"]);
      const p = await prompts(events);
      expect(p).toHaveLength(4);
      expect(p[0]).toContain("Classify the primary deliverable");
      expect(p[0]).toContain("Rename the config loader.");
      expect(p[1]).toContain("AC-to-Test Mapping");
      expect(p[2]).toContain("Complete the whole task now");
      expect(p[3]).toContain("Final verification (Implementation)");
      const perms = (await events()).filter((e) => e.type === "permission").map((e) => e.outcome.optionId);
      expect(perms).toEqual(["reject", "allow"]);
    });
  });

  test("a large task runs subtasks in order and forwards answers to blocking questions", async () => {
    const turns = [
      plan(LARGE),
      { reply: "<cogitate-question>Which module name?</cogitate-question><cogitate-question>Keep old path?</cogitate-question>" },
      done("extracted"),
      done("wired"),
      done("all good"),
    ];
    await withSession(turns, async (session, events) => {
      const asked: string[][] = [];
      const titles: string[] = [];
      const result = await runTask({
        session, context: CONTEXT,
        ask: async (q) => { asked.push(q); return ["billing", ""]; },
        onPhase: (e) => { if (e.phase === "execute") titles.push(`${e.index}/${e.total} ${e.title}`); },
      });
      expect(result.ok).toBe(true);
      expect(result.steps.map((s) => [s.title, s.summary])).toEqual([["Extract module", "extracted"], ["Wire it up", "wired"]]);
      expect(asked).toEqual([["Which module name?", "Keep old path?"]]);
      expect(titles).toEqual(["0/2 Extract module", "1/2 Wire it up"]);
      const p = await prompts(events);
      expect(p[2]).toContain("Subtask 1 of 2\nExtract module\ntests pass");
      expect(p[3]).toContain("Answer: billing");
      expect(p[3]).toContain("Answer: (no answer; use your best judgment");
      expect(p[4]).toContain("Subtask 2 of 2\nWire it up");
      expect(p[5]).toContain("Final verification");
    });
  });

  test("a blocked subtask stops the run before later subtasks and verification", async () => {
    const turns = [plan(LARGE), { reply: "<cogitate-status>blocked</cogitate-status><cogitate-summary>no access</cogitate-summary>" }];
    await withSession(turns, async (session, events) => {
      const result = await runTask({ session, context: CONTEXT, ask: noQuestions });
      expect(result.ok).toBe(false);
      expect(result.problem).toBe(`blocked on "Extract module": no access`);
      expect(result.verification).toBeNull();
      expect(await prompts(events)).toHaveLength(3);
    });
  });

  test("failed verification is reported", async () => {
    const turns = [plan(SMALL), done("renamed"), { reply: "<cogitate-status>blocked</cogitate-status><cogitate-summary>tests fail</cogitate-summary>" }];
    await withSession(turns, async (session) => {
      const result = await runTask({ session, context: CONTEXT, ask: noQuestions });
      expect([result.ok, result.problem]).toEqual([false, "verification found unfinished work: tests fail"]);
    });
  });

  test("malformed replies are sent back, and give up after max attempts", async () => {
    await withSession([{ reply: "sure" }, plan(SMALL), { reply: "finished!" }, done("ok"), done("ok")], async (session, events) => {
      const result = await runTask({ session, context: CONTEXT, ask: noQuestions });
      expect(result.ok).toBe(true);
      const p = await prompts(events);
      expect(p[2]).toContain("did not contain a <cogitate-plan> block");
      expect(p[4]).toContain("<cogitate-status>done</cogitate-status>");
    });
    await withSession([{ reply: "sure" }], async (session) => {
      const result = await runTask({ session, context: CONTEXT, ask: noQuestions, maxAttempts: 2 });
      expect(result.ok).toBe(false);
      expect(result.plan).toBeNull();
      expect(result.problem).toContain("after 2 attempt(s)");
    });
  });

  test("rejects an unsupported task type and stops before planning", async () => {
    await withSession([classification("Documentation")], async (session, events) => {
      const result = await runTask({ session, context: CONTEXT, ask: noQuestions, maxAttempts: 2 });
      expect(result).toMatchObject({ ok: false, taskType: null, plan: null, deliverable: null });
      expect(await prompts(events)).toEqual([expect.stringContaining("Classify the primary deliverable"), expect.stringContaining("exactly one of Research, Implementation, or Design")]);
    }, null);
  });

  test.each([
    ["Research", "Core Research Questions", "Option & Capability Matrix", "Design Handoff Brief"],
    ["Design", "System Facts", "Options & Trade-offs", "Implementation Ticket Draft"],
  ] as const)("%s checks inputs and verifies a full deliverable with its own rubric", async (type, input, section, handoff) => {
    const markdown = `# ${type} deliverable\n\n## ${handoff}`;
    await withSession([
      { reply: "<cogitate-question>What is the required stack?</cogitate-question>" },
      { reply: "<cogitate-question>Which stack should be evaluated?</cogitate-question>" },
      plan(SMALL, false), done("work completed"), done("summary only"), delivered(markdown),
    ], async (session, events) => {
      const answers = ["", "TypeScript"];
      const result = await runTask({
        session, context: CONTEXT, ask: async () => [answers.shift()!],
        beforeExecute: (_plan, detected) => expect(detected).toBe(type),
      });
      expect(result).toMatchObject({ ok: true, taskType: type, deliverable: markdown });
      const p = await prompts(events);
      expect(p[1]).toContain(input);
      expect(p[1]).toContain(section);
      expect(p[1]).toContain("ask concise, targeted questions before returning a plan");
      expect(p[1]).not.toContain("AC-to-Test Mapping");
      expect(p[2]).toContain("unanswered; ask again if this input is required");
      expect(p[3]).toContain("Answer: TypeScript");
      expect(p[4]).toContain("leave the workspace unchanged");
      expect(p[5]).toContain(handoff);
      expect(p[6]).toContain(`include the full Markdown ${type.toLowerCase()} deliverable`);
    }, type);
  });

  test("declining to answer aborts the run", async () => {
    await withSession([{ reply: "<cogitate-question>Which database?</cogitate-question>" }], async (session) => {
      await expect(runTask({ session, context: CONTEXT, ask: async () => null })).rejects.toBeInstanceOf(RunAbortedError);
    });
  });
});

describe("run CLI", () => {
  async function cli(args: string[], cwd = tmp, env: Record<string, string> = {}, tty = false) {
    const cmd = ["bun", CLI, ...args];
    const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const argv = !tty ? cmd : process.platform === "darwin" ? ["script", "-q", "/dev/null", ...cmd] : ["script", "-qec", cmd.map(quote).join(" "), "/dev/null"];
    const proc = Bun.spawn(argv, { cwd, env: { ...process.env, COGITATE_HOME: join(cwd, ".home"), ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  }

  test("requires an interactive terminal for task contexts", async () => {
    const dir = mkdtempSync(join(tmp, "cli-"));
    await Bun.write(join(dir, "task.cog.md"), CONTEXT);
    const r = await cli(["run", "task.cog.md"], dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("needs an interactive terminal");
  });

  test("saves a verified Design document and keeps execution read-only", async () => {
    const dir = mkdtempSync(join(tmp, "design-"));
    await Bun.write(join(dir, "task.cog.md"), CONTEXT.replace("Rename the config loader.", "Design the next version of the config loader."));
    const markdown = "# Config Loader Design\n\nImplementation ticket and acceptance criteria.";
    const fake = fakeAgent([
      classification("Design"), plan(SMALL, false),
      { ...done("drafted"), permission: { kind: "edit", title: "Modify the loader" } },
      delivered(markdown),
    ]);
    const r = await cli(["run", "task.cog.md", "--agent", fake.command.map((part) => `"${part}"`).join(" ")], dir, fake.env, true);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Type: Design");
    const artifact = resolve(dir, r.stdout.match(/Deliverable: ([^\r\n]+)/)![1]!);
    expect(await Bun.file(artifact).text()).toBe(markdown + "\n");
    const record = await Bun.file(artifact.replace(/\.md$/, ".json")).json();
    expect(record).toMatchObject({ taskType: "Design", status: "completed" });
    expect(await Bun.file(record.deliverablePath).text()).toBe(markdown + "\n");
    expect((await fake.events()).find((event) => event.type === "permission")?.outcome.optionId).toBe("reject");
  });

  test("informational contexts stop without an agent or terminal", async () => {
    const r = await cli(["run", join(ROOT, "examples/converted/cache-reference.cog.md")]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("informational context; nothing to execute");
  });

  test("invalid contexts are rejected before starting the agent", async () => {
    const dir = mkdtempSync(join(tmp, "bad-"));
    await Bun.write(join(dir, "bad.cog.md"), CONTEXT.replace("# goal\nRename the config loader.", "# goal\nSee [missing]."));
    const r = await cli(["run", "bad.cog.md", "--agent", "definitely-not-a-command-xyz"], dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("L002");
  });

  test("stdin input is refused", async () => {
    const r = await cli(["run", "-"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("pass a file instead of -");
  });
});

describe("run summary", () => {
  const base: RunRecord = {
    input: "PAY-318",
    context: "/tmp/x/context.cog.md",
    agent: "fake",
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:12.000Z",
    status: "completed",
    plan: { size: "large", summary: "Extract invoices", subtasks: [{ title: "Create service" }, { title: "Remove cron" }, { title: "Update docs" }] },
    steps: [{ title: "Create service", status: "done", summary: "Service created.\nTests pass." }, { title: "Remove cron", status: "done", summary: "" }],
    verification: { title: "final verification", status: "done", summary: "Goal met." },
    questions: [{ step: "Create service", question: "Language?", answer: "Go" }],
    problem: null,
  };

  test("lists done work, answers, verification, time, and paths", () => {
    const text = runSummary({ ...base, steps: [...base.steps, { title: "Update docs", status: "done", summary: "Docs updated." }] }, "/tmp/x/runs/r.json");
    expect(text).toBe(`
Summary: completed and verified
  Task: Extract invoices (large task, 3 subtasks)
  Done:
    - Create service: Service created.
      Tests pass.
    - Remove cron
    - Update docs: Docs updated.
  Questions answered: 1
  Verification: passed: Goal met.
  Time: 1m 12s
  Context: /tmp/x/context.cog.md
  Record: /tmp/x/runs/r.json
`);
  });

  test("shows blocked and unfinished work without repeating the problem", () => {
    const text = runSummary({
      ...base, status: "blocked", verification: null, questions: [],
      steps: [base.steps[0]!, { title: "Remove cron", status: "blocked", summary: "No access to the scheduler." }],
      problem: `blocked on "Remove cron": No access to the scheduler.`,
    }, "/tmp/r.json");
    expect(text).toContain("Summary: blocked\n");
    expect(text).toContain("  Blocked:\n    - Remove cron: No access to the scheduler.\n");
    expect(text).toContain("  Not done:\n    - Update docs\n");
    expect(text).not.toContain("Problem:");
    expect(text).not.toContain("Questions answered");
  });

  test("aborted and failed runs report the problem", () => {
    const aborted = runSummary({ ...base, status: "aborted", plan: { size: "small", summary: "Tweak", subtasks: [] }, steps: [], verification: null, problem: "run aborted while answering agent questions" }, "/tmp/r.json");
    expect(aborted).toContain("Summary: aborted\n  Task: Tweak (small task)\n  Not done:\n    - Tweak\n");
    expect(aborted).toContain("  Problem: run aborted while answering agent questions\n");
    const failed = runSummary({ ...base, status: "failed", plan: null, steps: [], verification: null, questions: [], problem: "agent exited with code 3" }, "/tmp/r.json");
    expect(failed).toContain("Summary: failed\n  Problem: agent exited with code 3\n");
  });

  test("ago uses coarse units and falls back to the date", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(ago("2026-01-10T11:59:30Z", now)).toBe("just now");
    expect(ago("2026-01-10T11:15:00Z", now)).toBe("45m ago");
    expect(ago("2026-01-10T07:00:00Z", now)).toBe("5h ago");
    expect(ago("2026-01-08T12:00:00Z", now)).toBe("2d ago");
    expect(ago("2025-12-01T00:00:00Z", now)).toBe("2025-12-01");
  });
});

describe("recent CLI", () => {
  async function recent(home: string, ...args: string[]) {
    // Outside the store, so folders print as absolute paths on every platform.
    const cwd = mkdtempSync(join(tmp, "cwd-"));
    const proc = Bun.spawn(["bun", CLI, "recent", ...args], { cwd, env: { ...process.env, COGITATE_HOME: home }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  }
  async function folder(home: string, name: string, meta: object | null, run?: object, context = true) {
    const dir = join(home, name);
    if (meta) await Bun.write(join(dir, "input.json"), JSON.stringify(meta));
    if (context) await Bun.write(join(dir, "context.cog.md"), CONTEXT);
    if (run) await Bun.write(join(dir, "runs", "2026-01-01T00-00-00-000Z.json"), JSON.stringify(run));
    return dir;
  }

  test("lists cogitations newest first with their latest status", async () => {
    const home = mkdtempSync(join(tmp, "home-"));
    const now = Date.now();
    const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
    await folder(home, "PAY-318-aaaaaaaa", { input: "PAY-318", identity: "PAY-318", kind: "task-oriented", updatedAt: iso(120) },
      { input: "PAY-318", status: "completed", updatedAt: iso(5), plan: { summary: "Extract invoices" } });
    await folder(home, "notes-bbbbbbbb", { input: "notes.md", identity: "/work/notes.md", kind: "informational", updatedAt: iso(30) });
    await folder(home, "BILL-1-cccccccc", { input: "BILL-1", identity: "BILL-1", updatedAt: iso(3) },
      { input: "BILL-1", status: "blocked", updatedAt: iso(60), plan: { summary: "Old plan" } });
    await folder(home, "bad-dddddddd", { input: "bad.md", identity: "/work/bad.md", updatedAt: iso(600) }, undefined, false);
    await Bun.write(join(home, "bad-dddddddd", "context.cog.md.rejected"), "x");
    await Bun.write(join(home, "stray.txt"), "not a folder");
    mkdirSync(join(home, "empty-eeeeeeee"));

    const r = await recent(home);
    expect(r.code).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines.filter((_, i) => i % 2 === 0)).toEqual([
      `${"3m ago".padEnd(10)} ${"converted".padEnd(10)} BILL-1: Old plan`,
      `${"5m ago".padEnd(10)} ${"completed".padEnd(10)} PAY-318: Extract invoices`,
      `${"30m ago".padEnd(10)} ${"converted".padEnd(10)} /work/notes.md`,
      `${"10h ago".padEnd(10)} ${"rejected".padEnd(10)} /work/bad.md`,
    ]);
    expect(lines[1]!.trim()).toBe(join(home, "BILL-1-cccccccc"));

    const limited = await recent(home, "--limit", "1", "--json");
    const json = JSON.parse(limited.stdout);
    expect(json).toHaveLength(1);
    expect(json[0]).toMatchObject({ input: "BILL-1", status: "converted", kind: null, task: "Old plan", dir: join(home, "BILL-1-cccccccc") });
  });

  test("an empty or missing store says so, and bad arguments are usage errors", async () => {
    const missing = join(tmp, "no-such-home");
    expect((await recent(missing)).stdout).toBe(`no cogitations yet in ${missing}\n`);
    expect((await recent(missing, "--limit", "0")).code).toBe(2);
    expect((await recent(missing, "extra")).code).toBe(2);
  });
});
