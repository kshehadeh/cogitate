#!/usr/bin/env bun
// Builds standalone cogitate binaries with `bun build --compile`.
//
//   bun scripts/build.ts                      native binary at dist/cogitate
//   bun scripts/build.ts --all                every release target, archived in dist/release
//   bun scripts/build.ts --target linux-x64,darwin-arm64
//   bun scripts/build.ts --all --release-tag v0.2.0   fails unless the tag matches package.json
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { buildDashboard } from "../src/web/build";

const ROOT = resolve(import.meta.dir, "..");
const ENTRY = join(ROOT, "src/cli.ts");
const DIST = join(ROOT, "dist");
const WEB = join(DIST, "web");
const STAGE = join(DIST, "stage");
const RELEASE = join(DIST, "release");

export const TARGETS = {
  "linux-x64": "bun-linux-x64",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64-musl": "bun-linux-x64-musl",
  "linux-arm64-musl": "bun-linux-arm64-musl",
  "darwin-x64": "bun-darwin-x64",
  "darwin-arm64": "bun-darwin-arm64",
  "windows-x64": "bun-windows-x64",
} as const;
type TargetName = keyof typeof TARGETS;

const USAGE = `Usage: bun scripts/build.ts [--all | --target <name,...>] [--release-tag <tag>]

Targets: ${Object.keys(TARGETS).join(", ")}
Without --all or --target, builds a native binary at dist/cogitate.
`;

function parseArgs(argv: string[]) {
  let all = false;
  let targets: TargetName[] | null = null;
  let releaseTag: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--all") all = true;
    else if (a === "--target" || a === "--release-tag") {
      const v = argv[++i];
      if (!v) fail(`${a} needs a value`);
      if (a === "--release-tag") releaseTag = v;
      else {
        targets = v.split(",").map((t) => t.trim()) as TargetName[];
        const unknown = targets.filter((t) => !(t in TARGETS));
        if (unknown.length) fail(`unknown target(s): ${unknown.join(", ")}`);
      }
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else fail(`unknown argument: ${a}`);
  }
  if (all) targets = Object.keys(TARGETS) as TargetName[];
  return { targets, releaseTag };
}

function fail(message: string): never {
  process.stderr.write(`build: ${message}\n\n${USAGE}`);
  process.exit(1);
}

async function run(cmd: string[], cwd = ROOT) {
  const proc = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited with code ${code}`);
}

async function compile(target: string | null, outfile: string, extra: string[] = []) {
  const targetArgs = target ? [`--target=${target}`] : [];
  const releaseTarget = target?.replace(/^bun-/, "") ?? "";
  await run([process.execPath, "build", ENTRY, "--compile", "--minify",
    "--asset", WEB,
    "--define", "COGITATE_COMPILED=true", "--define", `COGITATE_TARGET=${JSON.stringify(releaseTarget)}`,
    ...targetArgs, ...extra, "--outfile", outfile]);
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(new Uint8Array(await Bun.file(path).arrayBuffer())).digest("hex");
}

async function buildRelease(targets: TargetName[], version: string) {
  await rm(STAGE, { recursive: true, force: true });
  await rm(RELEASE, { recursive: true, force: true });
  await mkdir(RELEASE, { recursive: true });

  for (const name of targets) {
    const base = `cogitate-v${version}-${name}`;
    const dir = join(STAGE, base);
    const windows = name.startsWith("windows");
    await mkdir(dir, { recursive: true });
    process.stdout.write(`\n== ${name} (${TARGETS[name]})\n`);
    await compile(TARGETS[name], join(dir, windows ? "cogitate.exe" : "cogitate"));
    await cp(join(ROOT, "README.md"), join(dir, "README.md"));
    if (windows) await run(["zip", "-q", "-r", join(RELEASE, `${base}.zip`), base], STAGE);
    else await run(["tar", "-czf", join(RELEASE, `${base}.tar.gz`), "-C", STAGE, base]);
  }

  const archives = (await readdir(RELEASE)).filter((f) => f.endsWith(".zip") || f.endsWith(".tar.gz")).sort();
  const sums = await Promise.all(archives.map(async (f) => `${await sha256(join(RELEASE, f))}  ${f}`));
  await Bun.write(join(RELEASE, "SHA256SUMS.txt"), sums.join("\n") + "\n");
  await rm(STAGE, { recursive: true, force: true });

  process.stdout.write(`\nBuilt ${archives.length} archive(s) in ${RELEASE}:\n`);
  for (const f of [...archives, "SHA256SUMS.txt"]) {
    process.stdout.write(`  ${f}  ${(Bun.file(join(RELEASE, f)).size / 1024 / 1024).toFixed(1)} MB\n`);
  }
}

const { targets, releaseTag } = parseArgs(process.argv.slice(2));
const version = pkg.version;
if (releaseTag !== null && releaseTag.replace(/^v/, "") !== version) {
  fail(`release tag "${releaseTag}" does not match package.json version "${version}"; bump the version first`);
}

await buildDashboard(WEB);

if (targets) await buildRelease(targets, version);
else {
  await compile(null, join(DIST, "cogitate"), ["--sourcemap"]);
  process.stdout.write(`Built ${join(DIST, "cogitate")} (v${version})\n`);
}
