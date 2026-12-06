#!/usr/bin/env bun
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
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

const DEFAULT_AGENT = "droid exec --output-format acp";
// droid exec is read-only by default; task execution needs to edit files and run builds.
const DEFAULT_RUN_AGENT = "droid exec --output-format acp --auto medium";
const TICKET_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

const USAGE = `cogitate - parse, lint, seal, generate, and run Cogitate context documents

Usage:
  cogitate --version                   Print the version
  cogitate update [--check]            Install the latest GitHub release
                                       (--check only reports availability)
  cogitate parse <file|-> [--pretty]   Print the canonical JSON form
  cogitate hash  <file|->              Print the canonical sha256
  cogitate lint  <file|->... [--source <file>] [--json] [--strict]
                                       Report diagnostics; exit 1 on errors
                                       (--strict also fails on warnings).
                                       Anchors are checked against --source,
                                       or the document's source-file.
  cogitate seal  <file> [--stdout]     Write the sha256 into the check section
  cogitate context <file|-|url|ticket-key> [options]
                                       Generate a context document from a file,
                                       URL, or ticket via an ACP agent
    -o, --output <file>                Output path (default: a folder for the input
                                       in ~/.cogitate, or $COGITATE_HOME; converting
                                       the same input again refreshes it, keeping ids)
    --agent "<command>"                ACP agent command (default: $COGITATE_AGENT
                                       or "${DEFAULT_AGENT}")
    --update <file.cog.md>             Update an existing document, keeping ids
    --fetch                            Have the agent fetch the input reference
    --max-attempts <n>                 Validation/repair attempts (default 3)
    --timeout <seconds>                Per-turn agent timeout (default 600)
    --allow-all                        Approve all agent tool calls, not just
                                       read/search/fetch/think
    --verbose                          Log agent tool calls and permissions
  cogitate recent [--limit <n>] [--json]
                                       List recent cogitations (default 10), newest
                                       first, with their latest status
  cogitate run <file.cog.md|file|url|ticket-key> [options]
                                       Prepare the context, then complete its task
                                       in the same agent session. A .cog.md input
                                       is used as the context; anything else is
                                       generated first (accepts context's options).
                                       Informational contexts stop after
                                       preparation. Task contexts are assessed as
                                       small (started immediately) or large (split
                                       into subtasks, executed in order), then
                                       verified. Requires an interactive terminal
                                       for the agent's blocking questions. Each run
                                       is recorded in the folder's runs/ directory,
                                       and a summary is printed when it ends.
    --agent "<command>"                Default: $COGITATE_AGENT or
                                       "${DEFAULT_RUN_AGENT}"
    --allow-all                        Also approve all tool calls while preparing
                                       the context and assessing the task
    --read-only                        Keep read-only approvals during execution
                                       (default: approve all tool calls)
`;

const VALUE_FLAGS = new Set(["-o", "--output", "--agent", "--update", "--max-attempts", "--timeout", "--source", "--limit"]);

function parseArgs(argv: string[]) {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE_FLAGS.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${a} needs a value`);
      values.set(a === "-o" ? "--output" : a, v);
    } else if (a.startsWith("--")) flags.add(a);
    else positional.push(a);
  }
  return { flags, values, positional };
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

async function planConversion(input: string, flags: Set<string>, values: Map<string, string>, log?: (line: string) => void): Promise<ConversionPlan> {
  const isFile = input !== "-" && (await Bun.file(input).exists());
  const fetch = flags.has("--fetch") || (!isFile && (/^https?:\/\//.test(input) || TICKET_KEY_RE.test(input)));
  if (!fetch && !isFile && input !== "-") throw new UsageError(`file not found: ${input} (use --fetch to have the agent retrieve it)`);

  const update = values.get("--update");
  const explicit = values.get("--output") ?? update;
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
function agentSettings(flags: Set<string>, values: Map<string, string>, defaultAgent: string) {
  const maxAttempts = Number(values.get("--max-attempts") ?? 3);
  const timeoutSec = Number(values.get("--timeout") ?? 600);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new UsageError("--max-attempts must be a positive integer");
  if (!(timeoutSec > 0)) throw new UsageError("--timeout must be a positive number of seconds");
  const log = (line: string) => process.stderr.write(`cogitate: ${line}\n`);
  return {
    maxAttempts,
    timeoutMs: timeoutSec * 1000,
    verbose: flags.has("--verbose"),
    log,
    command: splitCommand(values.get("--agent") ?? process.env.COGITATE_AGENT ?? defaultAgent),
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

async function runContext(input: string, flags: Set<string>, values: Map<string, string>): Promise<number> {
  const settings = agentSettings(flags, values, DEFAULT_AGENT);
  const plan = await planConversion(input, flags, values, settings.log);
  const progress = new ProgressReporter(settings.log);
  const session = await connectAgent({
    command: settings.command,
    policy: flags.has("--allow-all") ? "allow-all" : "read-only",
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
  return reportConversion(plan, result);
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

async function runRun(input: string, flags: Set<string>, values: Map<string, string>): Promise<number> {
  if (input === "-") throw new UsageError("cogitate run answers agent questions on the terminal; pass a file instead of -");
  const settings = agentSettings(flags, values, DEFAULT_RUN_AGENT);
  const { log } = settings;

  const isContext = input.endsWith(".cog.md") && (await Bun.file(input).exists());
  let context: string | null = null;
  let plan: ConversionPlan | null = null;
  if (isContext) {
    if (values.has("--update") || values.has("--output") || flags.has("--fetch")) {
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
      process.stdout.write(`${input}: informational context; nothing to execute\n`);
      return 0;
    }
  } else {
    plan = await planConversion(input, flags, values, log);
  }
  if (!process.stdin.isTTY) {
    throw new UsageError("cogitate run needs an interactive terminal so the agent can ask blocking questions");
  }

  const progress = new ProgressReporter(log);
  const session = await connectAgent({
    command: settings.command,
    policy: flags.has("--allow-all") ? "allow-all" : "read-only",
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
        process.stdout.write(`${displayPath(plan.out)}: informational context; nothing to execute\n`);
        return 0;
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
      ask: async (questions) => {
        progress.close();
        const answers = await terminal.ask(questions);
        if (answers) {
          questions.forEach((question, i) => rec.questions.push({ step: stepTitle, question, answer: answers[i] ?? "" }));
          void save();
        }
        return answers;
      },
      beforeExecute: () => session.setPolicy(flags.has("--read-only") ? "read-only" : "allow-all"),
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

async function runRecent(flags: Set<string>, values: Map<string, string>): Promise<number> {
  const limit = Number(values.get("--limit") ?? 10);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit must be a positive integer");
  const entries = (await recentEntries()).slice(0, limit);
  if (flags.has("--json")) {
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

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === "--version" || cmd === "version") {
    process.stdout.write(`cogitate ${VERSION}\n`);
    return 0;
  }
  const { flags, values, positional: files } = parseArgs(rest);

  if (!cmd || cmd === "help" || cmd === "--help" || flags.has("--help")) {
    process.stdout.write(USAGE);
    return cmd ? 0 : 2;
  }
  if (cmd === "update") {
    if (files.length || values.size || [...flags].some((flag) => flag !== "--check")) {
      throw new UsageError("cogitate update only accepts --check");
    }
    await update({ check: flags.has("--check") });
    return 0;
  }
  if (cmd === "recent") {
    if (files.length) throw new UsageError("cogitate recent takes no file arguments");
    return runRecent(flags, values);
  }
  if (files.length === 0) throw new UsageError(`cogitate ${cmd}: missing file argument`);

  switch (cmd) {
    case "parse": {
      const value = canonicalize(parse(await read(files[0]!)).document);
      process.stdout.write((flags.has("--pretty") ? JSON.stringify(JSON.parse(jcs(value)), null, 2) : jcs(value)) + "\n");
      return 0;
    }
    case "hash": {
      process.stdout.write(hashDocument(parse(await read(files[0]!)).document) + "\n");
      return 0;
    }
    case "lint": {
      let failed = false;
      const report: Record<string, Diagnostic[]> = {};
      for (const file of files) {
        const text = await read(file);
        const { diagnostics } = verify(text, { source: await sourceFor(file, text, values.get("--source")) });
        report[file] = diagnostics;
        if (diagnostics.some((d) => d.severity === "error" || flags.has("--strict"))) failed = true;
        if (!flags.has("--json")) {
          if (diagnostics.length === 0) process.stdout.write(`${file}: ok\n`);
          for (const d of diagnostics) process.stdout.write(format(file, d) + "\n");
        }
      }
      if (flags.has("--json")) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      return failed ? 1 : 0;
    }
    case "seal": {
      const file = files[0]!;
      if (file === "-" && !flags.has("--stdout")) throw new UsageError("use --stdout when reading from stdin");
      const { output, hash } = seal(await read(file));
      if (flags.has("--stdout")) process.stdout.write(output);
      else {
        await Bun.write(file, output);
        process.stdout.write(`${file}: sealed sha256:${hash}\n`);
      }
      return 0;
    }
    case "convert":
      process.stderr.write("cogitate: \"convert\" is now \"context\"; the old name will be removed in a future release\n");
      return runContext(files[0]!, flags, values);
    case "context":
      return runContext(files[0]!, flags, values);
    case "run":
      return runRun(files[0]!, flags, values);
    default:
      throw new UsageError(`unknown command "${cmd}"`);
  }
}

try {
  process.exit(await main(process.argv.slice(2)));
} catch (e) {
  if (e instanceof UsageError) {
    process.stderr.write(`cogitate: ${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  process.stderr.write(`cogitate: ${e instanceof AgentError || e instanceof Error ? e.message : String(e)}\n`);
  process.exit(2);
}
