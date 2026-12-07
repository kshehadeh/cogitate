import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VERSION } from "../src/version";
import { registryLaunch } from "../src/acp/agents";

const ROOT = resolve(import.meta.dir, "..");
const CLI = join(ROOT, "src/cli.ts");
const DOCUMENT = "---\ncogitate: 0.2\n---\n\n# goal\nKeep the CLI compatible.\n";
let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "cogitate-cli-")); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

async function cli(args: string[], input = DOCUMENT, env: Record<string, string | undefined> = {}) {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: tmp,
    env: { ...process.env, COGITATE_AGENT: undefined, COGITATE_HOME: join(tmp, ".home"), ...env },
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("CLI command handling", () => {
  test("root help and no-argument exit codes are preserved", async () => {
    for (const args of [[], ["--help"], ["-h"], ["help"]]) {
      const r = await cli(args);
      expect(r.code).toBe(args.length ? 0 : 2);
      expect(r.stderr).toBe("");
      for (const command of ["parse", "hash", "lint", "seal", "context", "run", "recent", "memory", "server", "update", "agent"]) {
        expect(r.stdout).toContain(command);
      }
    }
  });

  test("version flag and command retain their output", async () => {
    for (const args of [["--version"], ["-V"], ["version"]]) {
      expect(await cli(args)).toEqual({ code: 0, stdout: `cogitate ${VERSION}\n`, stderr: "" });
    }
  });

  test("each command has generated help without requiring inputs", async () => {
    for (const command of ["parse", "hash", "lint", "seal", "context", "convert", "run", "recent", "memory", "server", "update"]) {
      const r = await cli([command, "--help"]);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain(`Usage: cogitate ${command === "convert" ? "context" : command}`);
      expect(r.stdout).toContain("--help");
    }
    const help = await cli(["help", "run"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("--read-only");
    expect(help.stdout).toContain("COGITATE_AGENT");
    expect(help.stdout).toContain("--auto medium");
  });

  test("server status and stop are safe when no server is running", async () => {
    for (const command of ["status", "stop"]) {
      expect(await cli(["server", command])).toEqual({
        code: 0, stdout: "Cogitate server is not running\n", stderr: "",
      });
    }
    const badPort = await cli(["server", "run", "--port", "65536"]);
    expect(badPort.code).toBe(2);
    expect(badPort.stderr).toContain("--port must be an integer from 0 to 65535");
  });

  test("parse accepts stdin and options before or after the input", async () => {
    const compact = await cli(["parse", "-"]);
    expect(compact.code).toBe(0);
    expect(JSON.parse(compact.stdout).sections[0].name).toBe("goal");
    for (const args of [["parse", "--pretty", "-"], ["parse", "-", "--pretty"]]) {
      const pretty = await cli(args);
      expect(pretty.code).toBe(0);
      expect(pretty.stdout).toBe(JSON.stringify(JSON.parse(compact.stdout), null, 2) + "\n");
    }
  });

  test("hash accepts stdin and filenames after --", async () => {
    const file = "--context.cog.md";
    await Bun.write(join(tmp, file), DOCUMENT);
    const stdin = await cli(["hash", "-"]);
    expect(stdin.code).toBe(0);
    expect(stdin.stdout).toMatch(/^[0-9a-f]{64}\n$/);
    expect(await cli(["hash", "--", file])).toEqual(stdin);
  });

  test("lint accepts multiple files, JSON and an explicit source", async () => {
    await Bun.write(join(tmp, "one.cog.md"), DOCUMENT);
    await Bun.write(join(tmp, "two.cog.md"), DOCUMENT);
    const r = await cli(["lint", "one.cog.md", "two.cog.md", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ "one.cog.md": [], "two.cog.md": [] });
    await Bun.write(join(tmp, "source.md"), "The quoted source.\n");
    const anchored = DOCUMENT.replace("Keep the CLI compatible.", '- [g1] Keep context. << "The quoted source."');
    const grounded = await cli(["lint", "-", "--source=source.md", "--json"], anchored);
    expect(grounded.code).toBe(0);
    expect(JSON.parse(grounded.stdout)).toEqual({ "-": [] });
  });

  test("lint errors and strict warnings exit 1", async () => {
    const warning = DOCUMENT + "\n# custom\nExtra section.\n";
    expect((await cli(["lint", "-"], warning)).code).toBe(0);
    expect((await cli(["lint", "-", "--strict"], warning)).code).toBe(1);
    const error = await cli(["lint", "-"], DOCUMENT + "\n# notes\nSee [missing].\n");
    expect(error.code).toBe(1);
    expect(error.stdout).toContain("L002");
  });

  test("seal writes a file or stdout and requires --stdout for stdin", async () => {
    const streamed = await cli(["seal", "-", "--stdout"]);
    expect(streamed.code).toBe(0);
    expect(streamed.stdout).toContain("# check");
    expect(streamed.stdout).toContain("sha256:");
    await Bun.write(join(tmp, "seal.cog.md"), DOCUMENT);
    const written = await cli(["seal", "seal.cog.md"]);
    expect(written.code).toBe(0);
    expect(await Bun.file(join(tmp, "seal.cog.md")).text()).toBe(streamed.stdout);
    const invalid = await cli(["seal", "-"]);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain("use --stdout");
  });

  test("unknown commands, options, missing values and extra arguments exit 2", async () => {
    for (const args of [
      ["wat"], ["parse"], ["context"], ["lint"], ["run"],
      ["hash", "-", "--pretty"], ["parse", "-", "--wat"],
      ["context", "-", "--output"],
      ["parse", "-", "extra"], ["recent", "extra"],
      ["recent", "--source", "file"], ["update", "--json"],
    ]) {
      const r = await cli(args);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("cogitate:");
      expect(r.stderr).toContain("Usage:");
    }
  });

  test("numeric option values are validated before reading inputs or connecting agents", async () => {
    for (const [command, option, values] of [
      ["recent", "--limit", ["0", "-1", "1.5", "NaN"]],
      ["context", "--max-attempts", ["0", "-1", "1.5", "Infinity"]],
      ["run", "--timeout", ["0", "-1", "NaN", "Infinity"]],
    ] as const) {
      for (const value of values) {
        const r = await cli([command, ...(command === "recent" ? [] : ["missing.md"]), `${option}=${value}`]);
        expect(r.code).toBe(2);
        expect(r.stderr).toContain("must be a positive");
        expect(r.stderr).not.toContain("file not found");
      }
    }
  });
});

describe("agent selection", () => {
  test("persists a custom default and preserves flag and environment precedence", async () => {
    const env = { COGITATE_HOME: join(tmp, "agent settings") };
    const saved = "cogitate-test-saved-agent";
    const override = "cogitate-test-env-agent";
    const flag = "cogitate-test-flag-agent";
    const list = await cli(["agent", "list"], DOCUMENT, env);
    expect(list.stdout).toContain("claude\tClaude Agent");
    expect(list.stdout).toContain("copilot\tGitHub Copilot CLI");
    expect((await cli(["agent", "show"], DOCUMENT, env)).stdout).toContain("Run command: droid exec --output-format acp --auto medium");
    expect((await cli(["agent", "set", "--command", `${saved} 'arg with spaces'`], DOCUMENT, env)).stdout).toContain("Default agent: custom");
    expect((await cli(["agent", "show"], DOCUMENT, env)).stdout).toContain(`Command: ${saved} "arg with spaces"`);
    expect((await cli(["agent", "set", "--command", ""], DOCUMENT, env)).code).toBe(2);
    const context = ["context", "-", "-o", "unused.cog.md", "--no-memory"];
    expect((await cli(context, DOCUMENT, env)).stderr).toContain(`could not start agent "${saved} arg with spaces"`);
    const overridden = { ...env, COGITATE_AGENT: override };
    expect((await cli(context, DOCUMENT, overridden)).stderr).toContain(`could not start agent "${override}"`);
    expect((await cli([...context, "--agent", flag], DOCUMENT, overridden)).stderr).toContain(`could not start agent "${flag}"`);
  });

  test("resolves registry distributions with their own arguments and environment", () => {
    const agent = {
      id: "example", name: "Example",
      distribution: {
        binary: { "darwin-aarch64": { cmd: "./bin/example-acp", args: ["acp", "stdio"] } },
        npx: { package: "@example/agent@1.2.3", args: ["--acp"], env: { EXAMPLE_MODE: "readonly" } },
        uvx: { package: "example-agent==1.2.3", args: ["serve"] },
      },
    };
    expect(registryLaunch(agent, "darwin-aarch64", (bin) => `/bin/${bin}`).command).toEqual(["/bin/example-acp", "acp", "stdio"]);
    expect(registryLaunch(agent, "linux-x86_64", (bin) => `/bin/${bin}`)).toEqual({
      command: ["/bin/npx", "--yes", "@example/agent@1.2.3", "--acp"], env: { EXAMPLE_MODE: "readonly" },
    });
    expect(registryLaunch(agent, "linux-x86_64", (bin) => bin === "uvx" ? "/bin/uvx" : null).command).toEqual(["/bin/uvx", "example-agent==1.2.3", "serve"]);
    expect(registryLaunch(agent, "linux-x86_64", (bin) => bin === "bunx" ? "/bin/bunx" : null).command).toEqual(["/bin/bunx", "--bun", "@example/agent@1.2.3", "--acp"]);
    expect(() => registryLaunch(agent, "linux-x86_64", () => null)).toThrow("Install npx or uvx or bunx");
  });
});
