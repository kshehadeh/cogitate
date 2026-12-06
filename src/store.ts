import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export interface StoreEntry {
  /** What identifies the input: the absolute path for local files, otherwise the input as given. */
  identity: string;
  dir: string;
  context: string;
  source: string;
  meta: string;
  runs: string;
}

export interface StoreMeta {
  input: string;
  identity: string;
  kind?: string;
  createdAt: string;
  updatedAt: string;
}

/** Root folder for stored contexts: $COGITATE_HOME, or ~/.cogitate. */
export function contextHome(): string {
  return resolve(process.env.COGITATE_HOME || join(homedir(), ".cogitate"));
}

export function storeEntry(input: string, isFile: boolean): StoreEntry {
  // The real path, so one file reached through different symlinks or directories maps to one folder.
  const identity = isFile ? realpathSync(input) : input.trim();
  const name = isFile ? basename(identity).replace(/\.[^.]+$/, "") : identity.replace(/^https?:\/\//, "");
  const slug = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "").slice(0, 60) || "input";
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 8);
  return entryAt(join(contextHome(), `${slug}-${hash}`), identity);
}

function entryAt(dir: string, identity: string): StoreEntry {
  return {
    identity,
    dir,
    context: join(dir, "context.cog.md"),
    source: join(dir, "source.md"),
    meta: join(dir, "input.json"),
    runs: join(dir, "runs"),
  };
}

/** The store entry a context file belongs to, if it is a stored context. */
export function entryForContext(path: string): StoreEntry | null {
  const abs = resolve(path);
  const home = contextHome();
  if (basename(abs) !== "context.cog.md" || dirname(dirname(abs)) !== home) return null;
  return entryAt(dirname(abs), abs);
}

export async function writeMeta(entry: StoreEntry, input: string, kind: string | undefined): Promise<void> {
  const file = Bun.file(entry.meta);
  const previous = (await file.exists()) ? ((await file.json()) as Partial<StoreMeta>) : {};
  const now = new Date().toISOString();
  const meta: StoreMeta = { input, identity: entry.identity, ...(kind ? { kind } : {}), createdAt: previous.createdAt ?? now, updatedAt: now };
  await Bun.write(entry.meta, JSON.stringify(meta, null, 2) + "\n");
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/** Short path for messages: relative to the working directory when inside it, ~ for the home directory. */
export function displayPath(path: string): string {
  const abs = resolve(path);
  const rel = relative(process.cwd(), abs);
  if (rel && !rel.startsWith("..") && !rel.startsWith(sep)) return rel;
  const home = homedir();
  return abs.startsWith(home + sep) ? `~${abs.slice(home.length)}` : abs;
}

export interface RecentEntry {
  dir: string;
  /** The input that started the cogitation: an absolute path for local files. */
  input: string;
  kind: string | null;
  /** The latest run's status, or "converted"/"rejected" when the context changed after it. */
  status: string;
  /** ISO time of the latest conversion or run update. */
  activity: string;
  task: string | null;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return (await Bun.file(path).json()) as T;
  } catch {
    return null;
  }
}

/** Stored cogitations, most recently active first. */
export async function recentEntries(): Promise<RecentEntry[]> {
  const home = contextHome();
  const names = await readdir(home).catch(() => [] as string[]);
  const out: RecentEntry[] = [];
  for (const name of names) {
    const entry = entryAt(join(home, name), "");
    const info = await stat(entry.dir).catch(() => null);
    if (!info?.isDirectory()) continue;
    const meta = await readJson<Partial<StoreMeta>>(entry.meta);
    const runs = (await readdir(entry.runs).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
    const run = runs.length ? await readJson<{ input?: string; status?: string; updatedAt?: string; plan?: { summary?: string } | null }>(join(entry.runs, runs.at(-1)!)) : null;
    const hasContext = await Bun.file(entry.context).exists();
    if (!meta && !run && !hasContext) continue;
    const converted = meta?.updatedAt ?? "";
    const ran = run?.updatedAt ?? "";
    const status = run && ran >= converted
      ? run.status ?? "unknown"
      : hasContext ? "converted" : (await Bun.file(`${entry.context}.rejected`).exists()) ? "rejected" : "unknown";
    out.push({
      dir: entry.dir,
      input: meta?.identity ?? meta?.input ?? run?.input ?? name,
      kind: meta?.kind ?? null,
      status,
      activity: (ran > converted ? ran : converted) || info.mtime.toISOString(),
      task: run?.plan?.summary ?? null,
    });
  }
  return out.sort((a, b) => b.activity.localeCompare(a.activity));
}
