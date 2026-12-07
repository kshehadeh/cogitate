import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import ignore, { type Ignore } from "ignore";

const CODE = new Set("asm astro bash c cc clj cljs cob cpp cs cts cxx dart elm erl ex exs f90 fs fsx gleam go groovy h hpp hrl hs java jl js jsx kt kts lisp lua m mjs ml mm mli mts nim php pl proto ps1 py r rb rkt rs scala sh sol sql svelte swift ts tsx vb vbs vue wat zig".split(" "));
const TEXT = new Set("adoc cfg conf css csv graphql gql hcl html ini json jsonc less md mdx properties rst scss tf toml txt xml yaml yml".split(" "));
const MANIFESTS = new Set("package.json cargo.toml go.mod pyproject.toml setup.py gemfile composer.json mix.exs pom.xml build.gradle build.gradle.kts package.swift pubspec.yaml deno.json deno.jsonc cmakelists.txt requirements.txt project.toml".split(" "));
const BUILD = new Set(["makefile", "dockerfile", "rakefile", "justfile", "meson.build", "build", "build.bazel"]);
const OMIT = new Set(".git .hg .svn .cogitate .venv venv node_modules vendor deps dist build out target coverage .next .nuxt .cache .terraform .turbo __pycache__".split(" "));
const INDEX_VERSION = 2;
export const REDACTED_LINE = "[credential-like line omitted]";
const MAX_FILE_BYTES = 256 * 1024;
const SECRET_PATH = /^(?:\.env(?:[.-].*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|(?:.*[-_.])?(?:credentials|secrets)(?:[-_.].*)?)$|\.(?:pem|key|p12|pfx|jks|keystore)$/i;
const SECRET_LINE = /(?:password|token|secret|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?[^\s"',}]{6,}|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA|xox[baprs]-)[A-Za-z0-9_-]{12,}/i;

export const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

interface FolderFile {
  path: string;
  component: string;
  hash: string;
  lines: string[];
}

export interface FolderInput {
  root: string;
  mode: "implementation map" | "document map";
  hash: string;
  files: FolderFile[];
  skipped: number;
}

function omitted(path: string): boolean {
  return path.split("/").some((part) => OMIT.has(part.toLowerCase()) || SECRET_PATH.test(part));
}

async function gitPaths(root: string): Promise<string[] | null> {
  let inside;
  try {
    inside = Bun.spawn(["git", "rev-parse", "--is-inside-work-tree"], { cwd: root, stdout: "pipe", stderr: "ignore" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const [status, code] = await Promise.all([new Response(inside.stdout).text(), inside.exited]);
  if (status.trim() !== "true" || code !== 0) return null;
  const listing = Bun.spawn(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], {
    cwd: root, stdout: "pipe", stderr: "inherit",
  });
  const paths = await new Response(listing.stdout).text();
  if (await listing.exited !== 0) throw new Error(`could not list Git files in ${root}`);
  return paths.split("\0").filter(Boolean);
}

interface IgnoreRules { prefix: string; matcher: Ignore }

async function walk(root: string, memoryHome: string, prefix = "", inherited: IgnoreRules[] = []): Promise<string[]> {
  const dir = join(root, prefix);
  const entries = await readdir(dir, { withFileTypes: true });
  const ignoreFile = entries.find((entry) => entry.name === ".gitignore" && entry.isFile());
  const rules = ignoreFile ? [...inherited, {
    prefix, matcher: ignore().add(await Bun.file(join(dir, ignoreFile.name)).text()),
  }] : inherited;
  const paths: string[] = [];
  for (const entry of entries) {
    const path = prefix + entry.name;
    if (omitted(path) || join(root, path) === memoryHome || (!entry.isDirectory() && !entry.isFile())) continue;
    let ignored = false;
    for (const rule of rules) {
      const match = rule.matcher.test(path.slice(rule.prefix.length) + (entry.isDirectory() ? "/" : ""));
      if (match.ignored || match.unignored) ignored = match.ignored;
    }
    if (ignored) continue;
    if (entry.isDirectory()) {
      for (const child of await walk(root, memoryHome, `${path}/`, rules)) paths.push(child);
    } else paths.push(path);
  }
  return paths;
}

async function load(root: string, path: string): Promise<{ hash: string; lines: string[] } | null> {
  const absolute = resolve(root, path);
  const stat = await lstat(absolute).catch((e) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null; // Tracked files can be deleted locally.
    throw e;
  });
  if (!stat?.isFile() || stat.size > MAX_FILE_BYTES || await realpath(absolute) !== absolute) return null;
  const bytes = await Bun.file(absolute).bytes();
  if (bytes.length > MAX_FILE_BYTES || bytes.includes(0)) return null;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) || /@generated\b|(?:^|\n)\s*(?:\/\/|#)\s*Code generated\b/i.test(text.slice(0, 1024))) return null;
  return { hash: sha256(bytes), lines: text.split(/\r\n|\n|\r/).map((line) => SECRET_LINE.test(line) ? REDACTED_LINE : line) };
}

function componentOf(path: string, packages: Set<string>, software: boolean): string {
  const parts = path.split("/");
  const depth = parts.length - 1;
  for (let i = depth; i > 0; i--) {
    const prefix = parts.slice(0, i).join("/");
    if (packages.has(prefix)) return prefix;
  }
  return parts.slice(0, Math.min(depth, software && /^(?:src|lib|app|packages)$/.test(parts[0]!) ? 2 : 1)).join("/") || ".";
}

export async function inventoryFolder(root: string, memoryHome: string): Promise<FolderInput> {
  const paths = [...new Set(await gitPaths(root) ?? await walk(root, memoryHome))].sort();
  const files: FolderFile[] = [];
  const packages = new Set<string>();
  let software = false;
  let skipped = 0;
  for (const path of paths) {
    if (omitted(path) || resolve(root, path) === memoryHome || resolve(root, path).startsWith(`${memoryHome}${sep}`)) continue;
    const name = basename(path).toLowerCase();
    const extension = extname(name).slice(1);
    const manifest = MANIFESTS.has(name) || name.endsWith(".csproj");
    const code = CODE.has(extension) || manifest || BUILD.has(name);
    if (!code && !TEXT.has(extension) && !/^(?:readme|license|changelog|authors)$/.test(name)) continue;
    if (/(?:\.min\.(?:js|css)|(?:^|[-.])lock\.(?:json|yaml)|^.+\.lock)$/.test(name)) continue;
    const file = await load(root, path);
    if (!file) {
      skipped++;
      continue;
    }
    if (!file.lines.some((line) => line.trim() && line !== REDACTED_LINE)) continue;
    files.push({ path, component: "", ...file });
    software ||= code;
    if (manifest) packages.add(dirname(path));
  }
  for (const file of files) file.component = componentOf(file.path, packages, software);
  const mode = software ? "implementation map" : "document map";
  const hash = sha256(JSON.stringify([INDEX_VERSION, mode, files.map(({ path, hash }) => [path, hash])]));
  return { root, mode, hash, files, skipped };
}
