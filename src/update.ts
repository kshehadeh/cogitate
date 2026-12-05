import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VERSION } from "./version";

declare const COGITATE_COMPILED: boolean;
declare const COGITATE_TARGET: string;

const REPO = "kshehadeh/cogitate";
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES = `https://github.com/${REPO}/releases`;

function versionParts(version: string) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match) throw new Error(`invalid release version: ${version}`);
  return { numbers: match.slice(1, 4).map(BigInt), prerelease: match[4]?.split(".") };
}

export function compareVersions(a: string, b: string): number {
  const left = versionParts(a), right = versionParts(b);
  for (let i = 0; i < 3; i++) {
    if (left.numbers[i] !== right.numbers[i]) return left.numbers[i]! > right.numbers[i]! ? 1 : -1;
  }
  if (!left.prerelease || !right.prerelease) {
    return left.prerelease ? -1 : right.prerelease ? 1 : 0;
  }
  for (let i = 0; i < Math.max(left.prerelease.length, right.prerelease.length); i++) {
    const x = left.prerelease[i], y = right.prerelease[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (BigInt(x) === BigInt(y)) continue;
      return BigInt(x) > BigInt(y) ? 1 : -1;
    }
    if (xn !== yn) return xn ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function releaseTarget(platform: string, arch: string, musl = false): string {
  if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)
    || platform === "win32" && arch !== "x64") {
    throw new Error(`unsupported platform: ${platform}-${arch}`);
  }
  return `${platform === "win32" ? "windows" : platform}-${arch}${platform === "linux" && musl ? "-musl" : ""}`;
}

async function nativeTarget() {
  if (typeof COGITATE_TARGET !== "undefined" && COGITATE_TARGET) return COGITATE_TARGET;
  const musl = process.platform === "linux" && (
    await Bun.file("/etc/alpine-release").exists()
    || (await readdir("/lib")).some((name) => name.startsWith("ld-musl-"))
  );
  return releaseTarget(process.platform, process.arch, musl);
}

interface UpdateOptions {
  check?: boolean;
  version?: string;
  compiled?: boolean;
  executable?: string;
  platform?: string;
  target?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
}

export async function update(options: UpdateOptions = {}): Promise<void> {
  const current = options.version ?? VERSION;
  const compiled = options.compiled ?? (typeof COGITATE_COMPILED !== "undefined" && COGITATE_COMPILED);
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((line) => process.stdout.write(line + "\n"));
  if (!options.check && !compiled) {
    throw new Error("self-update requires a standalone binary; update this source checkout with git instead, or use --check");
  }
  if (!options.check && platform === "win32") {
    throw new Error(`self-update is not supported on Windows; use --check, then download the zip from ${RELEASES}`);
  }

  const request = options.fetch ?? fetch;
  async function download(url: string, accept = "application/octet-stream") {
    const response = await request(url, {
      headers: { Accept: accept, "User-Agent": `cogitate/${current}` },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`GitHub request failed (HTTP ${response.status})`);
    return response;
  }
  log("Checking GitHub for the latest release...");
  const release = await (await download(RELEASE_API, "application/vnd.github+json")).json() as {
    tag_name?: unknown;
    draft?: boolean;
    prerelease?: boolean;
    assets?: { name: string; browser_download_url: string }[];
  };
  if (typeof release.tag_name !== "string" || release.draft || release.prerelease) {
    throw new Error("GitHub did not return a stable release");
  }
  const tag = release.tag_name;
  if (!/^v?\d+\.\d+\.\d+$/.test(tag)) throw new Error(`invalid stable release tag: ${tag}`);
  if (compareVersions(tag, current) <= 0) {
    log(`cogitate ${current} is up to date (latest: ${tag}).`);
    return;
  }
  log(`Update available: ${current} -> ${tag}`);
  if (options.check) return;

  const target = options.target ?? await nativeTarget();
  const base = `cogitate-${tag}-${target}`;
  const archive = `${base}.tar.gz`;
  function assetUrl(name: string) {
    const asset = release.assets?.find((asset) => asset.name === name);
    const expected = `https://github.com/${REPO}/releases/download/${tag}/${name}`;
    if (!asset || asset.browser_download_url !== expected) throw new Error(`release ${tag} has no valid asset named ${name}`);
    return expected;
  }
  const archiveUrl = assetUrl(archive), sumsUrl = assetUrl("SHA256SUMS.txt");
  const executable = await realpath(options.executable ?? process.execPath);
  let stage: string;
  try {
    stage = await mkdtemp(join(dirname(executable), ".cogitate-update-"));
  } catch {
    throw new Error(`cannot write to ${dirname(executable)}; use a writable installation directory or reinstall manually`);
  }
  try {
    log(`Downloading ${archive}...`);
    const sums = await (await download(sumsUrl)).text();
    const entries = sums.split(/\r?\n/).map((line) => /^([a-fA-F0-9]{64})\s+\*?(\S+)$/.exec(line))
      .filter((entry) => entry?.[2] === archive);
    if (entries.length !== 1) throw new Error(`SHA256SUMS.txt has no unique checksum for ${archive}`);
    const bytes = new Uint8Array(await (await download(archiveUrl)).arrayBuffer());
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== entries[0]![1]!.toLowerCase()) throw new Error(`checksum mismatch for ${archive}; installed binary was not changed`);
    const archivePath = join(stage, archive), candidate = join(stage, "cogitate");
    await Bun.write(archivePath, bytes);
    // Extract only the expected executable to stdout, never arbitrary archive paths.
    const extract = Bun.spawn(["tar", "-xOzf", archivePath, `${base}/cogitate`], { stdout: "pipe", stderr: "pipe" });
    const [,, code] = await Promise.all([
      Bun.write(candidate, extract.stdout), new Response(extract.stderr).text(), extract.exited,
    ]);
    if (code !== 0 || (await stat(candidate)).size === 0) throw new Error("could not extract the release executable");
    await chmod(candidate, (await stat(executable)).mode & 0o777);
    const verify = Bun.spawn([candidate, "--version"], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
    const [reported,, exitCode] = await Promise.all([
      new Response(verify.stdout).text(), new Response(verify.stderr).text(), verify.exited,
    ]);
    if (exitCode !== 0 || reported.trim() !== `cogitate ${tag.replace(/^v/, "")}`) {
      throw new Error("downloaded executable failed its version check; installed binary was not changed");
    }
    // Stage on the same filesystem, so a failed rename leaves the original intact.
    await rename(candidate, executable);
    log(`Updated cogitate to ${tag} at ${executable}`);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
