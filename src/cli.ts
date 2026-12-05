#!/usr/bin/env bun
import { basename, dirname, relative, resolve } from "node:path";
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
  verify,
  type PromptSource,
} from "./index";
import type { Diagnostic } from "./types";
import { VERSION } from "./version";
import { update } from "./update";
import { ProgressReporter } from "./progress";

const DEFAULT_AGENT = "droid exec --output-format acp";
const TICKET_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

const USAGE = `cogitate - parse, lint, seal and convert Cogitate context documents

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
  cogitate convert <file|-|url|ticket-key> [options]
                                       Convert a document or ticket via an ACP agent
    -o, --output <file>                Output path (default: derived from the input)
    --agent "<command>"                ACP agent command (default: $COGITATE_AGENT
                                       or "${DEFAULT_AGENT}")
    --update <file.cog.md>             Update an existing document, keeping ids
    --fetch                            Have the agent fetch the input reference
    --max-attempts <n>                 Validation/repair attempts (default 3)
    --timeout <seconds>                Per-turn agent timeout (default 600)
    --allow-all                        Approve all agent tool calls, not just
                                       read/search/fetch/think
    --verbose                          Log agent tool calls and permissions
`;

const VALUE_FLAGS = new Set(["-o", "--output", "--agent", "--update", "--max-attempts", "--timeout", "--source"]);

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

async function runConvert(input: string, flags: Set<string>, values: Map<string, string>): Promise<number> {
  const isFile = input !== "-" && (await Bun.file(input).exists());
  const fetch = flags.has("--fetch") || (!isFile && (/^https?:\/\//.test(input) || TICKET_KEY_RE.test(input)));
  if (!fetch && !isFile && input !== "-") throw new UsageError(`file not found: ${input} (use --fetch to have the agent retrieve it)`);

  const update = values.get("--update");
  let out = values.get("--output") ?? update;
  if (!out) {
    if (input === "-") throw new UsageError("use -o <file> when reading from stdin");
    out = fetch
      ? `${input.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)}.cog.md`
      : resolve(dirname(input), `${stem(input)}.cog.md`);
  }
  out = resolve(out);
  if (isFile && resolve(input) === out) throw new UsageError("output would overwrite the input; pass -o");

  const outDir = dirname(out);
  const snapshotPath = resolve(outDir, `${stem(out)}.source.md`);
  const writeSnapshot = !isFile;
  const sourceFile = relative(outDir, isFile ? resolve(input) : snapshotPath);

  const source: PromptSource = fetch
    ? { mode: "fetch", reference: input }
    : { mode: "text", label: input === "-" ? "stdin" : basename(input), text: await read(input) };
  const existing = update ? await read(update) : undefined;

  const maxAttempts = Number(values.get("--max-attempts") ?? 3);
  const timeoutSec = Number(values.get("--timeout") ?? 600);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new UsageError("--max-attempts must be a positive integer");
  if (!(timeoutSec > 0)) throw new UsageError("--timeout must be a positive number of seconds");

  const verbose = flags.has("--verbose");
  const log = (line: string) => process.stderr.write(`cogitate: ${line}\n`);
  const command = splitCommand(values.get("--agent") ?? process.env.COGITATE_AGENT ?? DEFAULT_AGENT);
  const progress = new ProgressReporter(log);

  const session = await connectAgent({
    command,
    policy: flags.has("--allow-all") ? "allow-all" : "read-only",
    timeoutMs: timeoutSec * 1000,
    log: verbose ? log : undefined,
    onProgress: (event) => progress.handle(event),
  });
  let result;
  try {
    result = await convert({
      session,
      source,
      provenance: { source: input === "-" ? "stdin" : input, sourceFile },
      existing,
      maxAttempts,
      log,
    });
  } finally {
    progress.close();
    await session.close();
  }

  const display = relative(process.cwd(), out) || out;
  if (result.ok) {
    await Bun.write(out, result.document!);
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
  const label = result.document ? relative(process.cwd(), rejected) : display;
  for (const d of result.diagnostics) process.stderr.write(format(label, d) + "\n");
  if (result.document) process.stderr.write(`cogitate: last attempt written to ${label}\n`);
  return 1;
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
      return runConvert(files[0]!, flags, values);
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
