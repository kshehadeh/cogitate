import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

test("serves MCP memory tools over stdio against the same project graph as the CLI", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cogitate-mcp-")));
  const home = join(root, "home");
  const project = join(root, "project");
  const env = { COGITATE_HOME: home, COGITATE_AGENT: "this-agent-must-not-start" };
  const client = new Client({ name: "cogitate-test", version: "1.0.0" });
  try {
    await mkdir(project);
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp", "--project", project],
      cwd: root,
      env,
    }));
    expect(client.getServerVersion()?.name).toBe("cogitate");
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["memory_add", "memory_query"]);
    expect(tools.find((tool) => tool.name === "memory_query")?.annotations?.readOnlyHint).toBe(true);

    const call = async (name: string, args: Record<string, unknown>) =>
      CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    const query = () => call("memory_query", { query: "Why was invoice polling delayed?" });
    const disabled = await query();
    expect(disabled.isError).toBe(true);
    expect(disabled.content[0]).toMatchObject({ text: expect.stringContaining("memory init") });

    const cli = (cwd: string, ...args: string[]) =>
      Bun.spawnSync([process.execPath, CLI, ...args], { cwd, env: { ...process.env, ...env } });
    expect(cli(project, "memory", "init").exitCode).toBe(0);
    const noMatch = await query();
    expect(noMatch.content[0]).toMatchObject({ text: expect.stringContaining("No matching evidence") });

    const invalid = await call("memory_add", { format: "cogitate", text: "---\nnot a field\n---" });
    expect(invalid.isError).toBe(true);
    const blank = await call("memory_add", { text: " \n " });
    expect(blank.isError).toBe(true);

    const note = { text: "Invoice polling was delayed to avoid hammering the provider.\nRetry after ten minutes." };
    const saved = await call("memory_add", note);
    expect(saved.structuredContent).toMatchObject({ status: "indexed", project, path: expect.stringContaining(".cog.md") });
    expect((await call("memory_add", note)).structuredContent).toMatchObject({ status: "unchanged", path: saved.structuredContent?.path });

    const result = await query();
    expect(result.content[0]).toMatchObject({
      text: expect.stringMatching(/\[M1\].*\.cog\.md:\d+.*\n.*avoid hammering the provider/),
    });
    const local = cli(project, "memory", "ask", "invoice polling", "--evidence");
    expect(local.exitCode).toBe(0);
    expect(local.stdout.toString()).toContain("avoid hammering the provider");
    const other = cli(root, "memory", "ask", "invoice polling", "--evidence");
    expect(other.exitCode).toBe(0);
    expect(other.stdout.toString()).toContain("No matching evidence");

    const structured = await call("memory_add", {
      format: "cogitate",
      text: "---\ncogitate: 0.2\n---\n\n# facts\n- [f1] The reconciliation report contains duplicate rows.\n\n# decisions\n- [d1] Merge on the ledger key because [f1].",
    });
    expect(structured.structuredContent).toMatchObject({ status: "indexed" });
    const linked = await call("memory_query", { query: "What contains duplicate rows?" });
    expect(linked.content[0]).toMatchObject({ text: expect.stringContaining("cites f1") });
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
