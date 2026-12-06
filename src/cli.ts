#!/usr/bin/env bun
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import {
  AgentError,
  canonicalize,
  connectAgent,
  convert,
  hashDocument,
  jcs,
  parse,
  seal,
  splitCommand,
  runTask,
  RunAbortedError,
  verify,
  type ConvertResult,
  type PromptSource,
  type RunResult,
} from "./index";
import type { Diagnostic } from "./types";
import { VERSION } from "./version";
import { update } from "./update";
import { ProgressReporter } from "./progress";
import { ago, runSummary, type RunRecord } from "./run/summary";
import { contextHome, displayPath, ensureDir, entryForContext, recentEntries, storeEntry, writeMeta, type StoreEntry } from "./store";
import { enabledMemory, indexContext, initMemory, openMemory, projectRoot, recall, renderRecall, revisionsOf, type Recall } from "./memory/memory";
import { renderGraphHtml, snapshotGraph } from "./memory/graph-view";

import { runServer, serverStatus } from "./server/lifecycle";

const DEFAULT_AGENT = "droid exec --output-format acp";
// droid exec is read-only by default; task execution needs to edit files and run builds.
const DEFAULT_RUN_AGENT = "droid exec --output-format acp --auto medium";
const TICKET_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

interface AgentOptions {
  output?: string;
  agent: string;
  update?: string;
  fetch?: boolean;
  maxAttempts: number;
  timeout: number;
  allowAll?: boolean;
  verbose?: boolean;
  readOnly?: boolean;
  /** False with --no-memory. */
  memory: boolean;
}

interface RecentOptions {
  limit: number;
  json?: boolean;
}

function positiveInteger(value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new InvalidArgumentError("must be a positive integer");
  return number;
}

function positiveSeconds(value: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new InvalidArgumentError("must be a positive number of seconds");
  return number;
}

class UsageError extends Error {}

async function read(path: string): Promise<string> {
  if (path === "-") return await Bun.stdin.text();
  const file = Bun.file(path);
  if (!(await file.exists())) throw new UsageError(`file not found: ${path}`);
  return await file.text();
}

function format(file: string, d: Diagnostic): string {
  return `${file}:${d.line}: ${d.severity} ${d.code} ${d.message}`;
}

async function sourceFor(file: string, docText: string, explicit: string | undefined): Promise<string | null> {
  if (explicit) return read(explicit);
  const ref = parse(docText).document.meta["source-file"];
  if (!ref || file === "-") return null;
  const f = Bun.file(resolve(dirname(file), ref));
  return (await f.exists()) ? await f.text() : null;
}

function stem(path: string): string {
  const name = basename(path);
  return name.endsWith(".cog.md") ? name.slice(0, -".cog.md".length) : name.replace(/\.[^.]+$/, "");
}

interface ConversionPlan {
  input: string;
  out: string;
  snapshotPath: string;
  writeSnapshot: boolean;
  sourceFile: string;
  source: PromptSource;
  existing?: string;
  /** Set when the output lives in the context store. */
  entry: StoreEntry | null;
}

async function planConversion(input: string, options: AgentOptions, log?: (line: string) => void): Promise<ConversionPlan> {
  const isFile = input !== "-" && (await Bun.file(input).exists());
  const fetch = options.fetch || (!isFile && (/^https?:\/\//.test(input) || TICKET_KEY_RE.test(input)));
  if (!fetch && !isFile && input !== "-") throw new UsageError(`file not found: ${input} (use --fetch to have the agent retrieve it)`);

  const update = options.update;
  const explicit = options.output ?? update;
  const source: PromptSource = fetch
    ? { mode: "fetch", reference: input }
    : { mode: "text", label: input === "-" ? "stdin" : basename(input), text: await read(input) };

  if (explicit) {
    const out = resolve(explicit);
    if (isFile && resolve(input) === out) throw new UsageError("output would overwrite the input; pass -o");
    const outDir = dirname(out);
    const snapshotPath = resolve(outDir, `${stem(out)}.source.md`);
    return {
      input,
      out,
      snapshotPath,
      writeSnapshot: !isFile,
      sourceFile: relative(outDir, isFile ? resolve(input) : snapshotPath),
      source,
      existing: update ? await read(update) : undefined,
      entry: null,
    };
  }

  if (input === "-") throw new UsageError("use -o <file> when reading from stdin");
  const entry = storeEntry(input, isFile);
  const stored = Bun.file(entry.context);
  const existing = (await stored.exists()) ? await stored.text() : undefined;
  if (existing) log?.(`updating stored context ${displayPath(entry.context)}, keeping ids`);
  return {
    input,
    out: entry.context,
    snapshotPath: entry.source,
    writeSnapshot: !isFile,
    // Absolute, so the stored context stays linked to the original file and lint notices when it changes.
    sourceFile: isFile ? entry.identity : basename(entry.source),
    source,
    existing,
    entry,
  };
}
function agentSettings(options: AgentOptions) {
  const log = (line: string) => process.stderr.write(`cogitate: ${line}\n`);
  return {
    maxAttempts: options.maxAttempts,
    timeoutMs: options.timeout * 1000,
    verbose: options.verbose,
    log,
    command: splitCommand(options.agent),
  };
}

async function reportConversion(plan: ConversionPlan, result: ConvertResult): Promise<number> {
  const { out, snapshotPath, writeSnapshot, entry } = plan;
  const display = displayPath(out);
  if (entry) await ensureDir(entry.dir);
  if (result.ok) {
    await Bun.write(out, result.document!);
    if (entry) await writeMeta(entry, plan.input, parse(result.document!).document.meta.kind);
    if (writeSnapshot && result.sourceText !== null) await Bun.write(snapshotPath, result.sourceText);
    for (const d of result.diagnostics) process.stdout.write(format(display, d) + "\n");
    if (result.idChanges) {
      const { added, removed } = result.idChanges;
      process.stdout.write(`ids added: ${added.join(", ") || "none"}; removed: ${removed.join(", ") || "none"}\n`);
    }
    process.stdout.write(`${display}: converted in ${result.attempts} attempt(s), sealed sha256:${result.hash}\n`);
    return 0;
  }

  const rejected = `${out}.rejected`;
  if (result.document) await Bun.write(rejected, result.document);
  if (writeSnapshot && result.sourceText !== null) await Bun.write(snapshotPath, result.sourceText);
  process.stderr.write(`cogitate: conversion failed after ${result.attempts} attempt(s)\n`);
  for (const p of result.problems) process.stderr.write(`  ${p}\n`);
  if (entry) await writeMeta(entry, plan.input, undefined);
  const label = result.document ? displayPath(rejected) : display;
  for (const d of result.diagnostics) process.stderr.write(format(label, d) + "\n");
  if (result.document) process.stderr.write(`cogitate: last attempt written to ${label}\n`);
  return 1;
}

/**
 * Indexes a validated context under the current project and, when asked, recalls related evidence
 * from other contexts. Returns null when memory is off or unavailable; never fails the command.
 */
async function useMemory(options: AgentOptions, path: string, text: string, log: (line: string) => void, wantRecall: boolean): Promise<Recall | null> {
  if (!options.memory) return null;
  try {
    const store = enabledMemory();
    if (!store) return null;
    const project = projectRoot();
    const graph = await openMemory(store);
    try {
      if (indexContext(graph, project, path, text) === "indexed") log(`memory: indexed ${displayPath(path)}`);
      return wantRecall ? recall(graph, project, path, text) : null;
    } finally {
      graph.close();
    }
  } catch (e) {
    log(`memory unavailable (${e instanceof Error ? e.message : String(e)}); continuing without it`);
    return null;
  }
}

/**
 * Prints recalled evidence to the terminal where no agent turn will receive it:
 * after a context conversion and when a run stops at an informational context.
 */
function showMemory(recalled: Recall | null, log: (line: string) => void): void {
  if (!recalled) return;
  if (recalled.items.length === 0) {
    log("memory: no related evidence from other contexts");
    return;
  }
  process.stdout.write(`\nMemory from other contexts (historical, may be outdated):\n\n${renderRecall(recalled)}\n`);
}
async function runContext(input: string, options: AgentOptions): Promise<number> {
  const settings = agentSettings(options);
  const plan = await planConversion(input, options, settings.log);
  const progress = new ProgressReporter(settings.log);
  const session = await connectAgent({
    command: settings.command,
    policy: options.allowAll ? "allow-all" : "read-only",
    timeoutMs: settings.timeoutMs,
    log: settings.verbose ? settings.log : undefined,
    onProgress: (event) => progress.handle(event),
  });
  let result;
  try {
    result = await convert({
      session,
      source: plan.source,
      provenance: { source: input === "-" ? "stdin" : input, sourceFile: plan.sourceFile },
      existing: plan.existing,
      maxAttempts: settings.maxAttempts,
      log: settings.log,
    });
  } finally {
    progress.close();
    await session.close();
  }
  const code = await reportConversion(plan, result);
  if (code === 0) showMemory(await useMemory(options, plan.out, result.document!, settings.log, true), settings.log);
  return code;
}

/** Asks questions on the terminal; resolves null once input ends (for example Ctrl-D). */
function terminalQuestions() {
  let rl: ReturnType<typeof createInterface> | null = null;
  let closed: Promise<null> = Promise.resolve(null);
  let ended = false;
  return {
    async ask(questions: string[]): Promise<string[] | null> {
      if (ended) return null;
      if (!rl) {
        rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
        closed = new Promise((res) => rl!.once("close", () => { ended = true; res(null); }));
      }
      process.stderr.write(`\nThe agent needs your input to continue (${questions.length} question${questions.length === 1 ? "" : "s"}).\n`);
      const answers: string[] = [];
      for (const q of questions) {
        process.stderr.write(`\n${q}\n`);
        const answer = await Promise.race([rl.question("> "), closed]);
        if (answer === null) return null;
        answers.push(answer);
      }
      process.stderr.write("\n");
      return answers;
    },
    close() {
      rl?.close();
    },
  };
}

const isInformational = (doc: string) => parse(doc).document.meta.kind === "informational";

async function runRun(input: string, options: AgentOptions): Promise<number> {
  if (input === "-") throw new UsageError("cogitate run answers agent questions on the terminal; pass a file instead of -");
  const settings = agentSettings(options);
  const { log } = settings;

  const isContext = input.endsWith(".cog.md") && (await Bun.file(input).exists());
  let context: string | null = null;
  let plan: ConversionPlan | null = null;
  if (isContext) {
    if (options.update !== undefined || options.output !== undefined || options.fetch) {
      throw new UsageError("--update, --output, and --fetch only apply when run generates the context");
    }
    context = await read(input);
    const { ok, diagnostics } = verify(context, { source: await sourceFor(input, context, undefined) });
    for (const d of diagnostics) process.stderr.write(format(input, d) + "\n");
    if (!ok) {
      process.stderr.write(`cogitate: ${input} has errors; fix them or regenerate it with cogitate context\n`);
      return 1;
    }
    if (isInformational(context)) {
      showMemory(await useMemory(options, input, context, log, true), log);
      process.stdout.write(`${input}: informational context; nothing to execute\n`);
      return 0;
    }
  } else {
    plan = await planConversion(input, options, log);
  }
  if (!process.stdin.isTTY) {
    throw new UsageError("cogitate run needs an interactive terminal so the agent can ask blocking questions");
  }

  const progress = new ProgressReporter(log);
  const session = await connectAgent({
    command: settings.command,
    policy: options.allowAll ? "allow-all" : "read-only",
    timeoutMs: settings.timeoutMs,
    log: settings.verbose ? log : undefined,
    onProgress: (event) => progress.handle(event),
  });
  const terminal = terminalQuestions();
  let result: RunResult;
  let record: RunRecord | null = null;
  let saving = Promise.resolve();
  let save = () => saving;
  let recordPath = "";
  try {
    if (plan) {
      const converted = await convert({
        session,
        source: plan.source,
        provenance: { source: input, sourceFile: plan.sourceFile },
        existing: plan.existing,
        maxAttempts: settings.maxAttempts,
        log,
      });
      const code = await reportConversion(plan, converted);
      if (code !== 0) return code;
      context = converted.document!;
      if (isInformational(context)) {
        showMemory(await useMemory(options, plan.out, context, log, true), log);
        process.stdout.write(`${displayPath(plan.out)}: informational context; nothing to execute\n`);
        return 0;
      }
    }
    const recalled = await useMemory(options, plan?.out ?? input, context!, log, true);
    const memory = recalled ? revisionsOf(recalled).map(({ revision, items }) => ({
      project: revision.project,
      path: revision.path,
      hash: revision.hash,
      items: items.map((i) => i.ref ?? `line ${i.line}`),
    })) : [];
    if (recalled && memory.length === 0) log("memory: no related evidence from other contexts");
    if (memory.length) {
      log(`memory: supplying ${recalled!.items.length} item(s) from ${memory.length} other context(s)`);
      for (const m of memory) {
        const origin = m.project === recalled!.project ? "" : ` (from ${displayPath(m.project)})`;
        log(`  ${displayPath(m.path)}${origin} sha256:${m.hash.slice(0, 12)}: ${m.items.join(", ")}`);
      }
    }
    const runEntry = plan?.entry ?? entryForContext(input) ?? storeEntry(input, await Bun.file(input).exists());
    const startedAt = new Date().toISOString();
    recordPath = join(runEntry.runs, `${startedAt.replace(/[:.]/g, "-")}.json`);
    record = {
      input,
      context: plan?.out ?? resolve(input),
      agent: session.agentName,
      startedAt,
      updatedAt: startedAt,
      status: "running",
      plan: null,
      steps: [],
      verification: null,
      questions: [],
      ...(memory.length ? { memory } : {}),
      problem: null,
    };
    await ensureDir(runEntry.runs);
    const rec = record;
    save = () => {
      rec.updatedAt = new Date().toISOString();
      const body = JSON.stringify(rec, null, 2) + "\n";
      saving = saving.then(() => Bun.write(recordPath, body)).then(() => {});
      return saving;
    };
    await save();
    log(`run record: ${displayPath(recordPath)}`);
    let stepTitle = "";
    result = await runTask({
      session,
      context: context!,
      memory: memory.length ? renderRecall(recalled!) : undefined,
      ask: async (questions) => {
        progress.close();
        const answers = await terminal.ask(questions);
        if (answers) {
          questions.forEach((question, i) => rec.questions.push({ step: stepTitle, question, answer: answers[i] ?? "" }));
          void save();
        }
        return answers;
      },
      beforeExecute: () => session.setPolicy(options.readOnly ? "read-only" : "allow-all"),
      maxAttempts: settings.maxAttempts,
      onPhase: (event) => {
        if (event.phase === "assess") {
          stepTitle = "assessment";
          log("assessing task size");
        } else if (event.phase === "planned") {
          rec.plan = event.plan;
          void save();
          if (event.plan.size === "small") log(`small task; starting now: ${event.plan.summary}`);
          else {
            log(`large task with ${event.plan.subtasks.length} subtasks: ${event.plan.summary}`);
            event.plan.subtasks.forEach((s, i) => log(`  ${i + 1}. ${s.title}`));
          }
        } else if (event.phase === "execute") {
          stepTitle = event.title;
          log(event.index === null ? "executing task" : `subtask ${event.index + 1}/${event.total}: ${event.title}`);
        } else if (event.phase === "verify") {
          stepTitle = "final verification";
          log("verifying the result");
        } else {
          if (event.verification) rec.verification = event.result;
          else rec.steps.push(event.result);
          void save();
        }
      },
    });
    rec.problem = result.problem;
    rec.status = result.ok ? "completed" : [...result.steps, result.verification].some((s) => s?.status === "blocked") ? "blocked" : "failed";
  } catch (e) {
    if (record) {
      record.status = e instanceof RunAbortedError ? "aborted" : "failed";
      record.problem = e instanceof Error ? e.message : String(e);
    }
    if (e instanceof RunAbortedError) {
      process.stderr.write(`cogitate: ${e.message}\n`);
      result = { ok: false, plan: record?.plan ?? null, steps: [], verification: null, problem: e.message };
    } else throw e;
  } finally {
    if (record) await save();
    terminal.close();
    progress.close();
    await session.close();
    if (record && record.status !== "running") process.stdout.write(runSummary(record, recordPath));
  }
  return result.ok ? 0 : 1;
}

async function runMemoryGraph(options: { items?: boolean; terms?: boolean; collapse?: boolean; output?: string }): Promise<number> {
  const store = enabledMemory();
  if (!store) {
    process.stderr.write("cogitate: memory is not enabled; run cogitate memory init\n");
    return 1;
  }
  let snapshot;
  try {
    const graph = await openMemory(store);
    try {
      // Small graphs are readable with every item drawn; large ones start from the overview.
      const items = Boolean(options.items || options.terms) ||
        (!options.collapse && Number(graph.query("MATCH (i:Item) RETURN count(*) AS n")[0]!.n) <= 150);
      snapshot = snapshotGraph(graph, { items, terms: Boolean(options.terms) });
    } finally {
      graph.close();
    }
  } catch (e) {
    process.stderr.write(`cogitate: memory unavailable: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  const html = renderGraphHtml(snapshot);
  if (options.output === "-") {
    process.stdout.write(html);
    return 0;
  }
  const out = resolve(options.output ?? join(store.dir, "graph.html"));
  await Bun.write(out, html);
  process.stdout.write(`graph view: ${displayPath(out)} (${snapshot.nodes.length} nodes, ${snapshot.edges.length} edges)\n`);
  return 0;
}
async function runMemoryInit(): Promise<number> {
  const { store, created } = await initMemory();
  process.stdout.write(`memory ${created ? "enabled" : "already enabled"} for all projects\n`);
  process.stdout.write(`graph: ${displayPath(store.graph)}\n`);
  return 0;
}

async function runMemoryExplain(file: string): Promise<number> {
  const text = await read(file);
  const store = enabledMemory();
  if (!store) {
    process.stderr.write("cogitate: memory is not enabled; run cogitate memory init\n");
    return 1;
  }
  let found: Recall;
  try {
    const graph = await openMemory(store);
    try {
      found = recall(graph, projectRoot(), resolve(file), text);
    } finally {
      graph.close();
    }
  } catch (e) {
    process.stderr.write(`cogitate: memory unavailable: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  if (found.items.length === 0) {
    process.stdout.write(`${file}: no related evidence from other contexts\n`);
    return 0;
  }
  process.stdout.write(renderRecall(found) + "\n");
  return 0;
}

async function runRecent(options: RecentOptions): Promise<number> {
  const entries = (await recentEntries()).slice(0, options.limit);
  if (options.json) {
    process.stdout.write(JSON.stringify(entries, null, 2) + "\n");
    return 0;
  }
  if (entries.length === 0) {
    process.stdout.write(`no cogitations yet in ${displayPath(contextHome())}\n`);
    return 0;
  }
  for (const e of entries) {
    const input = e.input.startsWith("/") ? displayPath(e.input) : e.input;
    process.stdout.write(`${ago(e.activity).padEnd(10)} ${e.status.padEnd(10)} ${input}${e.task ? `: ${e.task}` : ""}\n`);
    process.stdout.write(`${"".padEnd(21)} ${displayPath(e.dir)}\n`);
  }
  return 0;
}

function addAgentOptions(command: Command, defaultAgent: string): Command {
  return command
    .option("-o, --output <file>", "Output path (default: an input folder in ~/.cogitate or $COGITATE_HOME)")
    .addOption(new Option("--agent <command>", "ACP agent command").env("COGITATE_AGENT").default(defaultAgent))
    .option("--update <file.cog.md>", "Update an existing document, keeping ids")
    .option("--fetch", "Have the agent fetch the input reference")
    .option("--max-attempts <n>", "Validation/repair attempts", positiveInteger, 3)
    .option("--timeout <seconds>", "Per-turn agent timeout", positiveSeconds, 600)
    .option("--allow-all", "Approve all tool calls during context preparation and task assessment")
    .option("--no-memory", "Neither index nor recall memory for this invocation")
    .option("--verbose", "Log agent tool calls and permissions");
}

async function main(argv: string[]): Promise<number> {
  let code = 0;
  const program = new Command()
    .name("cogitate")
    .description("Parse, lint, seal, generate, and run Cogitate context documents")
    .version(`cogitate ${VERSION}`)
    .exitOverride()
    .showHelpAfterError()
    .configureOutput({
      outputError: (message, write) => write(`cogitate: ${message}`),
    });
  let activeCommand = program;
  program.hook("preAction", (_command, actionCommand) => { activeCommand = actionCommand; });

  program.command("version").description("Print the version")
    .action(() => { process.stdout.write(`cogitate ${VERSION}\n`); });

  program.command("update").description("Install the latest GitHub release")
    .option("--check", "Only report whether an update is available")
    .action(async (options: { check?: boolean }) => { await update({ check: options.check }); });

  program.command("parse").description("Print the canonical JSON form")
    .argument("<file>", "Input file, or - for stdin")
    .option("--pretty", "Pretty-print JSON")
    .action(async (file: string, options: { pretty?: boolean }) => {
      const value = canonicalize(parse(await read(file)).document);
      process.stdout.write((options.pretty ? JSON.stringify(JSON.parse(jcs(value)), null, 2) : jcs(value)) + "\n");
    });

  program.command("hash").description("Print the canonical sha256")
    .argument("<file>", "Input file, or - for stdin")
    .action(async (file: string) => {
      process.stdout.write(hashDocument(parse(await read(file)).document) + "\n");
    });

  program.command("lint").description("Report diagnostics; exit 1 on errors")
    .argument("<files...>", "Input files, or - for stdin")
    .option("--source <file>", "Check anchors against this source instead of the document's source-file")
    .option("--json", "Print diagnostics as JSON")
    .option("--strict", "Also fail on warnings")
    .action(async (files: string[], options: { source?: string; json?: boolean; strict?: boolean }) => {
      let failed = false;
      const report: Record<string, Diagnostic[]> = {};
      for (const file of files) {
        const text = await read(file);
        const { diagnostics } = verify(text, { source: await sourceFor(file, text, options.source) });
        report[file] = diagnostics;
        if (diagnostics.some((d) => d.severity === "error" || options.strict)) failed = true;
        if (!options.json) {
          if (diagnostics.length === 0) process.stdout.write(`${file}: ok\n`);
          for (const d of diagnostics) process.stdout.write(format(file, d) + "\n");
        }
      }
      if (options.json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      code = failed ? 1 : 0;
    });

  program.command("seal").description("Write the sha256 into the check section")
    .argument("<file>", "Input file, or - for stdin with --stdout")
    .option("--stdout", "Print the sealed document instead of changing the file")
    .action(async (file: string, options: { stdout?: boolean }) => {
      if (file === "-" && !options.stdout) throw new UsageError("use --stdout when reading from stdin");
      const { output, hash } = seal(await read(file));
      if (options.stdout) process.stdout.write(output);
      else {
        await Bun.write(file, output);
        process.stdout.write(`${file}: sealed sha256:${hash}\n`);
      }
    });

  addAgentOptions(
    program.command("context").alias("convert")
      .description("Generate a context document from a file, URL, or ticket via an ACP agent")
      .argument("<input>", "File, - for stdin, URL, or ticket key")
      .addHelpText("after", "\nConverting the same input again refreshes its stored context, keeping ids.\nWithout --allow-all, only read/search/fetch/think tool calls are approved."),
    DEFAULT_AGENT,
  ).action(async (input: string, options: AgentOptions) => {
    if (program.args[0] === "convert") {
      process.stderr.write("cogitate: \"convert\" is now \"context\"; the old name will be removed in a future release\n");
    }
    code = await runContext(input, options);
  });

  program.command("recent").description("List recent cogitations, newest first, with their latest status")
    .option("--limit <n>", "Maximum number of entries", positiveInteger, 10)
    .option("--json", "Print entries as JSON")
    .action(async (options: RecentOptions) => { code = await runRecent(options); });

  addAgentOptions(
    program.command("run").description("Prepare context, then complete its task in the same agent session")
      .argument("<input>", "Context file, source file, URL, or ticket key")
      .addHelpText("after", `
A .cog.md input is used as the context; anything else is generated first.
Informational contexts stop after preparation. Small tasks start immediately;
large tasks are split into subtasks, executed in order, then verified.
Requires an interactive terminal for the agent's blocking questions.
Each run is recorded in the folder's runs/ directory and ends with a summary.
--output, --update, and --fetch only apply when generating context.`),
    DEFAULT_RUN_AGENT,
  ).option("--read-only", "Keep read-only approvals during execution (default: approve all tool calls)")
    .action(async (input: string, options: AgentOptions) => { code = await runRun(input, options); });

  const memory = program.command("memory").description("Memory: evidence from other contexts, recalled before a run plans")
    .addHelpText("after", `
Memory is off until enabled once with memory init; then it applies to every project.
context and run index each validated context under its project (the Git root, or
the current directory). Before planning, run recalls items from other contexts that
share identifiers with the task: this project's first, then other projects', each
labeled and shown to the agent as separate evidence. context, and a run that stops at an
informational context, print the same evidence to the terminal instead. memory graph draws the graph as an
interactive HTML page. Use --no-memory to skip it.`);
  memory.command("init").description("Enable memory for all projects")
    .action(async () => { code = await runMemoryInit(); });
  memory.command("explain").description("Show what run would recall for a context document")
    .argument("<file.cog.md>", "Context document")
    .action(async (file: string) => { code = await runMemoryExplain(file); });
  memory.command("graph").description("Write an interactive HTML view of the memory graph")
    .option("--items", "Include a node for every item (default for small graphs)")
    .option("--terms", "Include shared-identifier nodes (implies --items)")
    .option("--collapse", "Draw only projects and documents, whatever the size")
    .option("-o, --output <file>", "Write here instead of <memory>/graph.html; use - for stdout")
    .action(async (options: { items?: boolean; terms?: boolean; collapse?: boolean; output?: string }) => { code = await runMemoryGraph(options); });

  const server = program.command("server").description("Serve the local memory dashboard and API");
  server.command("run").description("Start the server in the background")
    .option("--port <number>", "Loopback port (0 chooses a free port)", "4837")
    .option("--foreground", "Keep the server attached to this terminal")
    .action(async ({ port, foreground }: { port: string; foreground?: boolean }) => {
      if (!/^\d+$/.test(port) || Number(port) > 65535) throw new UsageError("--port must be an integer from 0 to 65535");
      await runServer(Number(port), Boolean(foreground), import.meta.path);
    });
  server.command("status").description("Show whether the server is running").action(() => serverStatus(false));
  server.command("stop").description("Stop the background server").action(() => serverStatus(true));

  if (argv.length === 0) {
    program.outputHelp();
    return 2;
  }
  try {
    await program.parseAsync(argv, { from: "user" });
    return code;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode === 0 ? 0 : 2;
    if (e instanceof UsageError) {
      process.stderr.write(`cogitate: ${e.message}\n\n`);
      activeCommand.outputHelp({ error: true });
      return 2;
    }
    throw e;
  }
}

try {
  process.exit(await main(process.argv.slice(2)));
} catch (e) {
  process.stderr.write(`cogitate: ${e instanceof AgentError || e instanceof Error ? e.message : String(e)}\n`);
  process.exit(2);
}
