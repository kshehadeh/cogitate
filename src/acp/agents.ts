import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { contextHome, ensureDir } from "../store";
import { splitCommand } from "./client";

export interface AgentLaunch {
  command: string[];
  env?: Record<string, string>;
}

interface AgentSelection extends AgentLaunch {
  id: string;
  runCommand?: string[];
}

interface Preset extends AgentSelection {
  name: string;
  registryId: string;
  alternateExecutables?: string[];
}

const DROID: Preset = {
  id: "droid", name: "Factory Droid", registryId: "factory-droid",
  command: ["droid", "exec", "--output-format", "acp"],
  runCommand: ["droid", "exec", "--output-format", "acp", "--auto", "medium"],
};

export const AGENT_PRESETS: readonly Preset[] = [
  DROID,
  { id: "gemini", name: "Gemini CLI", registryId: "gemini", command: ["gemini", "--acp"] },
  { id: "claude", name: "Claude Agent", registryId: "claude-acp", command: ["claude-agent-acp"], alternateExecutables: ["claude-code-acp"] },
  { id: "copilot", name: "GitHub Copilot CLI", registryId: "github-copilot-cli", command: ["copilot", "--acp", "--stdio"] },
  { id: "codex", name: "Codex", registryId: "codex-acp", command: ["codex-acp"] },
  { id: "opencode", name: "OpenCode", registryId: "opencode", command: ["opencode", "acp"] },
];

const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const configPath = () => join(contextHome(), "agent.json");

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((part) => typeof part === "string" && !part.includes("\0"));
const commandValid = (value: unknown): value is string[] => strings(value) && !!value[0]?.trim();
const environment = (value: unknown): value is Record<string, string> => record(value) &&
  Object.entries(value).every(([key, val]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof val === "string" && !val.includes("\0"));

function customCommand(value: string): string[] {
  const argv = splitCommand(value);
  if (!commandValid(argv)) throw new Error("agent command is empty");
  return argv;
}

function readSelection(): AgentSelection | undefined {
  const path = configPath();
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (e instanceof SyntaxError) throw new Error(`invalid agent settings in ${path}; use cogitate agent set to replace them`);
    throw e;
  }
  if (!record(value) || typeof value.id !== "string" || !ID.test(value.id) || !commandValid(value.command) ||
      (value.runCommand !== undefined && !commandValid(value.runCommand)) || (value.env !== undefined && !environment(value.env))) {
    throw new Error(`invalid agent settings in ${path}; use cogitate agent set to replace them`);
  }
  return { id: value.id, command: value.command, runCommand: value.runCommand, env: value.env };
}

/** Command-line and environment overrides keep their existing raw-command behavior. */
export function activeAgent(override?: string, run = false): AgentSelection {
  if (override !== undefined) return { id: "override", command: customCommand(override) };
  const selected = readSelection() ?? DROID;
  return { id: selected.id, command: (run ? selected.runCommand : undefined) ?? selected.command, env: selected.env };
}

interface RegistryAgent {
  id: string;
  name: string;
  distribution: Record<string, unknown>;
}

export async function registryAgents(): Promise<RegistryAgent[]> {
  const response = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`ACP Registry returned HTTP ${response.status}`);
  const index: unknown = await response.json();
  if (!record(index) || !Array.isArray(index.agents)) throw new Error("invalid ACP Registry index");
  return index.agents.filter((entry): entry is RegistryAgent =>
    record(entry) && typeof entry.id === "string" && ID.test(entry.id) && typeof entry.name === "string" && record(entry.distribution),
  );
}

function registryPlatform(): string {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const musl = platform === "linux" && (existsSync("/etc/alpine-release") ||
    (existsSync("/lib") && readdirSync("/lib").some((file) => file.startsWith("ld-musl-"))));
  return `${platform}-${arch}${musl ? "-musl" : ""}`;
}

// Registry packages are pinned versions, never URLs, paths, npm flags, or arbitrary commands.
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*@\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const PYPI_PACKAGE = /^[a-z0-9][a-z0-9_.-]*(?:==|@)\d[\w.+-]*$/i;

export function registryLaunch(
  agent: RegistryAgent, platform = registryPlatform(), which: (name: string) => string | null = Bun.which,
): AgentLaunch {
  const { binary, npx, uvx } = agent.distribution;
  const native = record(binary) ? binary[platform] : undefined;
  const executable = record(native) && typeof native.cmd === "string" ? win32.basename(native.cmd) : "";
  const npmPackage = record(npx) && typeof npx.package === "string" && NPM_PACKAGE.test(npx.package) ? npx.package : null;
  const candidates = [
    { entry: native, executable, args: [] },
    { entry: npx, executable: "npx", args: npmPackage ? ["--yes", npmPackage] : null },
    { entry: uvx, executable: "uvx", args: record(uvx) && typeof uvx.package === "string" && PYPI_PACKAGE.test(uvx.package) ? [uvx.package] : null },
    { entry: npx, executable: "bunx", args: npmPackage ? ["--bun", npmPackage] : null },
  ];
  const missing: string[] = [];
  for (const { entry, executable: bin, args } of candidates) {
    if (!record(entry) || !bin || !args || (entry.args !== undefined && !strings(entry.args)) ||
        (entry.env !== undefined && !environment(entry.env))) continue;
    const installed = which(bin);
    if (installed) return { command: [installed, ...args, ...((entry.args as string[] | undefined) ?? [])], env: entry.env };
    missing.push(bin);
  }
  const install = missing.length ? `Install ${missing.join(" or ")} and retry` : "No supported launch entry for this platform";
  throw new Error(`${agent.name}: ${install}. You can also set its ACP launcher with cogitate agent set --command.`);
}

export async function setAgent(name?: string, override?: string): Promise<AgentSelection> {
  if (!name && override === undefined) throw new Error("pass an agent name or --command; see cogitate agent list");
  const id = name?.trim().toLowerCase() ?? "custom";
  if (!ID.test(id)) throw new Error("agent names must contain only letters, numbers, and hyphens");
  let selection: AgentSelection;
  if (override !== undefined) {
    selection = { id, command: customCommand(override) };
  } else {
    const preset = AGENT_PRESETS.find((entry) =>
      id === entry.id || id === entry.registryId || (entry.id === "claude" && id === "claude-code"),
    );
    const usePreset = preset && (id === preset.id || id === "claude-code");
    const local = usePreset && [preset.command[0]!, ...(preset.alternateExecutables ?? [])].find((bin) => Bun.which(bin));
    if (preset && local) {
      selection = { id: preset.id, command: [local, ...preset.command.slice(1)], runCommand: preset.runCommand };
    } else {
      const entry = (await registryAgents()).find((candidate) => candidate.id === (preset?.registryId ?? id));
      if (!entry) throw new Error(`unknown ACP agent "${id}"; see cogitate agent list --registry or supply --command`);
      const launch = registryLaunch(entry);
      selection = { id: preset?.id ?? id, ...launch };
      if (preset?.id === "droid") selection.runCommand = [...launch.command, "--auto", "medium"];
    }
  }
  await ensureDir(contextHome());
  const path = configPath();
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(selection, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return selection;
}
