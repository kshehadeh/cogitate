import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashDocument, parse } from "../src/index";
import { filterToProject, renderGraphHtml, searchGraphItems, snapshotGraph, snapshotRevisionItems } from "../src/memory/graph-view";
import { distinctiveTerms, indexContext, memoryStore, openMemory, recall } from "../src/memory/memory";
import { MEMORY_HEADING } from "../src/run/instructions";

const ROOT = new URL("..", import.meta.url).pathname;
const FAKE = join(ROOT, "test/fixtures/fake-agent.ts");
const CLI = join(ROOT, "src/cli.ts");
let tmp: string;
let home: string;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "cogitate-memory-")));
  home = join(tmp, ".home");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const REF_SOURCE = `# USER-7: Username migration notes
The CSV export reads the user_name column every night.
Keep user_name readable for one release after the rename.
`;
const REF = `---
cogitate: 0.2
scope: username migration
---

# goal
Rename \`user_name\` to \`username\` without breaking existing readers.

# facts
- [f1] The CSV export reads \`user_name\`. << "The CSV export reads the user_name column"

# constraints
- ! [c1] Keep the old column readable for one release. << "Keep user_name readable for one release"

# decisions
- [d1] Migrate the CSV export before removing the old column. Because: [f1]. Respects: [c1]. << inferred
`;
const REJECTED = REF.replace("The CSV export reads `user_name`.", "A rejected claim says the billing job reads `user_name`.")
  .replace('<< "The CSV export reads the user_name column"', '<< "the billing job reads user_name"');
const TASK = `---
cogitate: 0.2
kind: task-oriented
---

# goal
Drop the \`user_name\` column from the users table.
`;
const UNRELATED_TASK = TASK.replace("Drop the `user_name` column from the users table.", "Improve the README wording.");
const informational = (claim: string) => `---
cogitate: 0.2
kind: informational
---

# summary
${claim}

# facts
- [f1] ${claim}

# relationships
No relationships supported by the source.
`;
const PLAN = `<cogitate-plan>{"size": "small", "summary": "Drop the column", "subtasks": []}</cogitate-plan>`;
const DONE = "<cogitate-status>done</cogitate-status><cogitate-summary>Dropped it and ran the tests.</cogitate-summary>";

let n = 0;
function fakeAgent(turns: unknown[]) {
  const id = ++n;
  const scriptPath = join(tmp, `script-${id}.json`);
  const logPath = join(tmp, `log-${id}.json`);
  Bun.write(scriptPath, JSON.stringify({ turns }));
  return {
    agent: `bun ${FAKE}`,
    env: { FAKE_SCRIPT: scriptPath, FAKE_LOG: logPath },
    events: async () => JSON.parse(await Bun.file(logPath).text()) as any[],
  };
}

async function cli(args: string[], cwd: string, env: Record<string, string> = {}, tty = false) {
  const cmd = [process.execPath, CLI, ...args];
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  // run asks blocking questions on a terminal, so it only executes tasks under a pseudo-terminal.
  const argv = !tty ? cmd : process.platform === "darwin" ? ["script", "-q", "/dev/null", ...cmd] : ["script", "-qec", cmd.map(quote).join(" "), "/dev/null"];
  const proc = Bun.spawn(argv, { cwd, env: { ...process.env, COGITATE_HOME: home, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code, all: stdout + stderr };
}

function runAgent() {
  return fakeAgent([{ reply: PLAN, permission: { kind: "edit", title: "Edit users.sql" } }, { reply: DONE }]);
}

describe("distinctive terms", () => {
  test("keep identifiers, paths, and ticket keys but not ordinary words", () => {
    expect(distinctiveTerms("Rename user_name in src/store.ts for BILL-42 via `CSV export` and getUser.")).toEqual(
      ["csv export", "user_name", "src/store.ts", "bill-42", "getuser"],
    );
    expect(distinctiveTerms("Keep the old column readable, e.g. and/or later. See https://example.com/a_b.")).toEqual([]);
  });
});

describe("memory graph", () => {
  const A = "/projects/a";
  const B = "/projects/b";
  const withGraph = async (name: string, fn: (graph: Awaited<ReturnType<typeof openMemory>>, dir: string) => Promise<void>) => {
    process.env.COGITATE_HOME = join(tmp, `.home-${name}`);
    const dir = join(tmp, name);
    mkdirSync(dir, { recursive: true });
    const graph = await openMemory(memoryStore());
    try {
      await fn(graph, dir);
    } finally {
      graph.close();
      process.env.COGITATE_HOME = home;
    }
  };

  test("updates replace the active revision, repeats add nothing, and the current document is skipped", () =>
    withGraph("unit", async (graph, dir) => {
      const ref = join(dir, "ref.cog.md");
      const task = join(dir, "task.cog.md");
      await Bun.write(ref, REF);
      await Bun.write(task, TASK);
      expect(indexContext(graph, A, ref, REF)).toBe("indexed");
      expect(indexContext(graph, A, ref, REF)).toBe("unchanged");
      const count = () => Number(graph.query("MATCH (i:Item) RETURN count(*) AS n")[0]!.n);
      expect(count()).toBe(4);

      const found = recall(graph, A, task, TASK).items;
      expect(found.map((i) => [i.ref, i.link?.relation ?? null, i.local])).toEqual([["f1", null, true], [null, null, true], ["d1", "cites", true], ["c1", "cited by", true]]);
      expect(found[0]!.matched).toEqual(["user_name"]);
      expect(found[0]!.quote).toBe("The CSV export reads the user_name column");
      expect(recall(graph, A, ref, REF).items).toEqual([]);

      const updated = REF.replace("The CSV export reads `user_name`.", "The CSV export now reads `username`.");
      expect(indexContext(graph, A, ref, updated)).toBe("indexed");
      expect(Number(graph.query("MATCH (r:Revision) RETURN count(*) AS n")[0]!.n)).toBe(1);
      const after = recall(graph, A, task, TASK).items;
      expect(after.map((i) => i.text)).toEqual(["Rename `user_name` to `username` without breaking existing readers."]);
      expect(recall(graph, A, task, UNRELATED_TASK).items).toEqual([]);
    }));

  test("this project's matches come first, other projects fill remaining slots, and shared files are not repeated", () =>
    withGraph("ranking", async (graph, dir) => {
      const task = join(dir, "task.cog.md");
      await Bun.write(task, TASK);
      const many = join(dir, "many.cog.md");
      const manyText = informational("Readers of `user_name`.").replace(
        "- [f1] Readers of `user_name`.",
        [1, 2, 3, 4, 5, 6].map((i) => `- [f${i}] Reader ${i} reads \`user_name\`.`).join("\n"),
      );
      await Bun.write(many, manyText);
      const elsewhere = join(dir, "elsewhere.cog.md");
      await Bun.write(elsewhere, informational("The mailer in project B reads `user_name`."));
      const shared = join(dir, "shared.cog.md");
      await Bun.write(shared, informational("A shared runbook says the backup job reads `user_name`."));

      indexContext(graph, B, elsewhere, await Bun.file(elsewhere).text());
      // Project B's copy is only recalled from another project when no local match competes.
      const fromC = recall(graph, "/projects/c", task, TASK).items;
      expect(fromC.every((i) => !i.local && i.revision.project === B)).toBe(true);
      expect(fromC.length).toBeGreaterThan(0);

      indexContext(graph, A, many, manyText);
      const crowded = recall(graph, A, task, TASK).items;
      expect(crowded.every((i) => i.local)).toBe(true);
      expect(crowded.filter((i) => i.matched.length)).toHaveLength(6);

      for (const project of [A, B]) indexContext(graph, project, shared, await Bun.file(shared).text());
      const fromB = recall(graph, B, task, TASK).items;
      expect(fromB.slice(0, 4).every((i) => i.local)).toBe(true);
      expect(fromB.slice(4).every((i) => !i.local && i.revision.project === A)).toBe(true);
      const backup = fromB.filter((i) => i.text.includes("backup job"));
      expect(backup.length).toBeGreaterThan(0);
      expect(backup.every((i) => i.revision.project === B)).toBe(true);
    }));
  test("snapshot links revisions that share identifiers, with items and terms on demand", () =>
    withGraph("view", async (graph, dir) => {
      const ref = join(dir, "ref.cog.md");
      const task = join(dir, "task.cog.md");
      await Bun.write(ref, REF);
      await Bun.write(task, TASK);
      indexContext(graph, A, ref, REF);
      indexContext(graph, A, task, TASK);

      const collapsed = snapshotGraph(graph, { items: false, terms: false });
      expect(collapsed.nodes.map((n) => n.kind)).toEqual(["project", "revision", "revision"]);
      expect(collapsed.edges.filter((e) => e.kind === "indexed")).toHaveLength(2);
      const related = collapsed.edges.filter((e) => e.kind === "related");
      expect(related).toHaveLength(1);
      expect(related[0]!.label).toBe("user_name");

      const full = snapshotGraph(graph, { items: true, terms: true });
      expect(full.nodes.filter((n) => n.kind === "item")).toHaveLength(5);
      expect(full.nodes.filter((n) => n.kind === "term").map((n) => n.label)).toEqual(["user_name", "username"]);
      expect(full.edges.filter((e) => e.kind === "refers")).toHaveLength(2);
      expect(full.edges.filter((e) => e.kind === "mentions")).toHaveLength(4);

      indexContext(graph, B, ref, REF);
      const filtered = filterToProject(snapshotGraph(graph, { items: true, terms: true }), B);
      expect(filtered.nodes.filter((n) => n.kind === "revision").map((n) => n.label)).toEqual(["ref.cog.md"]);
      expect(filtered.nodes.filter((n) => n.kind === "term").map((n) => n.label)).toEqual(["user_name", "username"]);
      const matches = searchGraphItems(graph, "CSV EXPORT READS", B);
      expect(matches).toHaveLength(1);
      expect(matches[0]!.item.id.startsWith(B)).toBe(true);
      const expanded = snapshotRevisionItems(graph, matches[0]!.revision, true);
      expect(expanded.nodes).toContainEqual(matches[0]!.item);
      expect(expanded.edges.filter((e) => e.kind === "refers")).toHaveLength(2);
      expect(expanded.edges.filter((e) => e.kind === "mentions")).toHaveLength(3);

      const html = renderGraphHtml(full);
      expect(html).not.toContain("__GRAPH_DATA__");
      expect(html).toContain("The CSV export reads");
      expect(html).toContain("user_name");
    }));});

describe("memory CLI across runs", () => {
  test("a run receives this project's evidence first, then other projects', all labeled", async () => {
    const projectA = join(tmp, "project-a");
    const projectB = join(tmp, "project-b");
    mkdirSync(projectA, { recursive: true });
    mkdirSync(projectB, { recursive: true });

    await Bun.write(join(projectA, "task.cog.md"), TASK);
    const disabled = await cli(["memory", "explain", "task.cog.md"], projectA);
    expect(disabled.code).toBe(1);
    expect(disabled.stderr).toContain("memory is not enabled; run cogitate memory init");

    const init = await cli(["memory", "init"], projectA);
    expect(init.code).toBe(0);
    expect(init.stdout).toContain("memory enabled for all projects");
    expect((await cli(["memory", "init"], projectB)).stdout).toContain("memory already enabled for all projects");

    // Accepted conversion in project A.
    await Bun.write(join(projectA, "notes.md"), REF_SOURCE);
    const converter = fakeAgent([{ reply: `<cogitate-kind>task-oriented</cogitate-kind>\n<cogitate-source>\n${REF_SOURCE}</cogitate-source>` }, { reply: `<cogitate-document>\n${REF}\n</cogitate-document>` }]);
    const converted = await cli(["context", "notes.md", "--agent", converter.agent], projectA, converter.env);
    expect([converted.code, converted.stderr]).toEqual([0, expect.stringContaining("memory: indexed")]);
    expect(converted.stderr).toContain("memory: no related evidence from other contexts");
    expect(converted.stdout).not.toContain("Memory from other contexts");
    expect((await converter.events()).filter((e) => e.type === "prompt").every((e) => !e.text.includes(MEMORY_HEADING))).toBe(true);

    // A rejected conversion in A, an opted-out context in A, and a context in project B, which never ran init.
    await Bun.write(join(projectA, "bad.md"), REF_SOURCE);
    const rejecting = fakeAgent([{ reply: `<cogitate-kind>task-oriented</cogitate-kind>\n<cogitate-source>\n${REF_SOURCE}</cogitate-source>` }, { reply: `<cogitate-document>\n${REJECTED}\n</cogitate-document>` }]);
    expect((await cli(["context", "bad.md", "--max-attempts", "1", "--agent", rejecting.agent], projectA, rejecting.env)).code).toBe(1);
    await Bun.write(join(projectA, "optout.cog.md"), informational("An opted-out note says the ledger reads `user_name`."));
    const optedOut = await cli(["run", "optout.cog.md", "--no-memory"], projectA);
    expect([optedOut.code, optedOut.stderr]).toEqual([0, ""]);
    await Bun.write(join(projectB, "other.cog.md"), informational("Project B says its mailer reads `user_name`."));
    const other = await cli(["run", "other.cog.md"], projectB);
    expect(other.code).toBe(0);
    expect(other.stderr).toContain("memory: indexed");
    // An informational run prints the recalled evidence to the terminal instead of giving it to an agent.
    expect(other.stdout).toContain("Memory from other contexts (historical, may be outdated):");
    expect(other.stdout).toContain("[f1] The CSV export reads `user_name`.");


    const explain = await cli(["memory", "explain", "task.cog.md"], projectA);
    expect(explain.code).toBe(0);
    expect(explain.stdout).toMatch(/context\.cog\.md \(this project; revision sha256:/);
    expect(explain.stdout).toMatch(/\[f1\] The CSV export reads `user_name`\. \(facts, line \d+; shares `user_name`/);
    expect(explain.stdout).toContain(`other.cog.md (another project: ${projectB}; revision sha256:`);
    expect(explain.stdout.indexOf("CSV export reads")).toBeLessThan(explain.stdout.indexOf("mailer"));
    for (const absent of ["billing job", "ledger", "Drop the"]) expect(explain.stdout).not.toContain(absent);

    // The run itself: memory reaches the assessment prompt, outside the document, with citations.
    const hash = hashDocument(parse(TASK).document);
    const agent = runAgent();
    const ran = await cli(["run", "task.cog.md", "--agent", agent.agent], projectA, agent.env, true);
    expect(ran.code).toBe(0);
    expect(ran.all).toContain("memory: supplying 6 item(s) from 2 other context(s)");
    expect(ran.all).toMatch(/context\.cog\.md sha256:[0-9a-f]{12}: f1, line \d+, d1, c1/);
    expect(ran.all).toMatch(new RegExp(`other\\.cog\\.md \\(from ${projectB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) sha256:`));
    const events = await agent.events();
    const assess = events.find((e) => e.type === "prompt")!.text as string;
    const [doc, memory] = assess.split(MEMORY_HEADING);
    expect(doc).toContain("Drop the `user_name` column");
    expect(memory).toContain("Each group says whether it comes from this project or another one");
    expect(memory).toMatch(/\[d1\] Migrate the CSV export before removing the old column\. Because: \[f1\]\. Respects: \[c1\]\. \(decisions, line \d+; cites f1; inferred\)/);
    expect(memory).toContain('quoted: "The CSV export reads the user_name column"');
    expect(memory).toContain("another project:");
    expect(memory!.indexOf("[c1]")).toBeLessThan(memory!.indexOf("mailer"));
    for (const absent of ["billing job", "ledger", "Drop the"]) expect(memory).not.toContain(absent);
    expect(events.find((e) => e.type === "permission")).toMatchObject({ kind: "edit", outcome: { optionId: "reject" } });
    expect(await Bun.file(join(projectA, "task.cog.md")).text()).toBe(TASK);
    expect(hashDocument(parse(await Bun.file(join(projectA, "task.cog.md")).text()).document)).toBe(hash);

    // --no-memory and an unrelated task get no memory section; policy is unchanged.
    const optOutAgent = runAgent();
    const plain = await cli(["run", "task.cog.md", "--no-memory", "--agent", optOutAgent.agent], projectA, optOutAgent.env, true);
    expect(plain.code).toBe(0);
    expect(plain.all).not.toContain("memory:");
    const plainEvents = await optOutAgent.events();
    expect(plainEvents.find((e) => e.type === "prompt")!.text).not.toContain(MEMORY_HEADING);
    expect(plainEvents.find((e) => e.type === "permission")).toMatchObject({ kind: "edit", outcome: { optionId: "reject" } });

    await Bun.write(join(projectA, "readme-task.cog.md"), UNRELATED_TASK);
    const unrelatedAgent = runAgent();
    const unrelated = await cli(["run", "readme-task.cog.md", "--agent", unrelatedAgent.agent], projectA, unrelatedAgent.env, true);
    expect(unrelated.code).toBe(0);
    expect(unrelated.all).toContain("memory: no related evidence from other contexts");
    expect((await unrelatedAgent.events()).find((e) => e.type === "prompt")!.text).not.toContain(MEMORY_HEADING);

    // A later conversion in project A also prints recalled evidence, this project's first.
    await Bun.write(join(projectA, "notes2.md"), REF_SOURCE);
    const converter2 = fakeAgent([{ reply: `<cogitate-kind>task-oriented</cogitate-kind>\n<cogitate-source>\n${REF_SOURCE}</cogitate-source>` }, { reply: `<cogitate-document>\n${REF}\n</cogitate-document>` }]);
    const converted2 = await cli(["context", "notes2.md", "--agent", converter2.agent], projectA, converter2.env);
    expect(converted2.code).toBe(0);
    expect(converted2.stdout).toContain("Memory from other contexts (historical, may be outdated):");
    expect(converted2.stdout).toContain("[f1] The CSV export reads `user_name`.");
    expect(converted2.stdout).toContain("another project:");
    expect(converted2.stdout.indexOf("CSV export reads")).toBeLessThan(converted2.stdout.indexOf("mailer"));
    expect((await converter2.events()).filter((e) => e.type === "prompt").every((e) => !e.text.includes(MEMORY_HEADING))).toBe(true);
    // An unreadable graph warns and the command still succeeds.
    await Bun.write(join(home, "memory", "graph.lbug"), "not a graph database");
    const broken = await cli(["run", "other.cog.md"], projectB);
    expect(broken.code).toBe(0);
    expect(broken.stderr).toContain("memory unavailable (");
    expect(broken.stdout).toContain("informational context; nothing to execute");
  }, 60_000);
});

describe("memory graph view", () => {
  test("writes a self-contained HTML page at three detail levels", async () => {
    const project = join(tmp, "project-view");
    mkdirSync(project, { recursive: true });
    const env = { COGITATE_HOME: join(tmp, ".home-view") };

    const disabled = await cli(["memory", "graph"], project, env);
    expect(disabled.code).toBe(1);
    expect(disabled.stderr).toContain("memory is not enabled; run cogitate memory init");

    expect((await cli(["memory", "init"], project, env)).code).toBe(0);
    await Bun.write(join(project, "notes.md"), REF_SOURCE);
    const converter = fakeAgent([{ reply: `<cogitate-kind>task-oriented</cogitate-kind>\n<cogitate-source>\n${REF_SOURCE}</cogitate-source>` }, { reply: `<cogitate-document>\n${REF}\n</cogitate-document>` }]);
    expect((await cli(["context", "notes.md", "--agent", converter.agent], project, { ...converter.env, ...env })).code).toBe(0);

    // Small graphs draw every item by default, written next to the graph.
    const detailed = await cli(["memory", "graph"], project, env);
    expect(detailed.code).toBe(0);
    expect(detailed.stdout).toMatch(/graph view: .*graph\.html \(\d+ nodes, \d+ edges\)/);
    const page = join(env.COGITATE_HOME, "memory", "graph.html");
    const html = await Bun.file(page).text();
    expect(html).not.toContain("__GRAPH_DATA__");
    expect(html).toMatch(/notes-[0-9a-f]{8}/);
    expect(html).toContain("project-view");
    expect(html).toContain("The CSV export reads");

    // --collapse forces the documents-only overview.
    expect((await cli(["memory", "graph", "--collapse"], project, env)).code).toBe(0);
    const overview = await Bun.file(page).text();
    expect(overview).toMatch(/notes-[0-9a-f]{8}/);
    expect(overview).not.toContain("The CSV export reads");

    // --terms adds identifier nodes; -o - writes the page to stdout.
    const terms = await cli(["memory", "graph", "--terms", "-o", "-"], project, env);
    expect(terms.code).toBe(0);
    expect(terms.stdout).toContain("The CSV export reads");
    expect(terms.stdout).toContain('"kind":"term"');
    expect(terms.stdout).toContain('"kind":"refers"');
  }, 60_000);
});
