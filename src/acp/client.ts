import * as acp from "@agentclientprotocol/sdk";
import { resolve } from "node:path";
import { VERSION } from "../version";

export type PermissionPolicy = "read-only" | "allow-all";

/** Selected agent activity, without message text, reasoning, or tool payloads. */
export type AgentProgress =
  | { type: "turn_started" }
  | { type: "turn_finished" }
  | { type: "tool"; toolCallId: string; title: string; kind: acp.ToolKind; status: acp.ToolCallStatus }
  | { type: "plan"; entries: { content: string; status: acp.PlanEntryStatus }[] };

export interface ConnectOptions {
  command: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  policy?: PermissionPolicy;
  /** Per-turn timeout in milliseconds. */
  timeoutMs?: number;
  log?: (line: string) => void;
  /** Called synchronously during each prompt turn. Keep this callback fast. */
  onProgress?: (event: AgentProgress) => void;
}

export interface AgentSession {
  /** "name version" reported by the agent during initialize. */
  readonly agentName: string;
  /** Sends one prompt turn and returns the agent's reply text. */
  prompt(text: string): Promise<string>;
  /** Changes how later permission requests are answered. */
  setPolicy(policy: PermissionPolicy): void;
  close(): Promise<void>;
}

export class AgentError extends Error {}
export class AgentTimeoutError extends AgentError {}

const SAFE_TOOL_KINDS = new Set(["read", "search", "fetch", "think"]);
const CANCEL_GRACE_MS = 5000;
const EXIT_GRACE_MS = 1000;

export function decidePermission(
  params: acp.RequestPermissionRequest,
  policy: PermissionPolicy,
): { response: acp.RequestPermissionResponse; allowed: boolean } {
  const kind = params.toolCall.kind ?? "other";
  const allowed = policy === "allow-all" || SAFE_TOOL_KINDS.has(kind);
  const wanted = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  const option = wanted.map((k) => params.options.find((o) => o.kind === k)).find((o) => o !== undefined);
  return {
    allowed,
    response: option
      ? { outcome: { outcome: "selected", optionId: option.optionId } }
      : { outcome: { outcome: "cancelled" } },
  };
}

/** Splits a command line into argv, honoring single and double quotes. */
export function splitCommand(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (quote) throw new Error("unterminated quote in agent command");
  if (started) out.push(cur);
  return out;
}

export async function connectAgent(opts: ConnectOptions): Promise<AgentSession> {
  const log = opts.log ?? (() => {});
  let policy = opts.policy ?? "read-only";
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const cwd = resolve(opts.cwd ?? process.cwd());
  if (opts.command.length === 0) throw new AgentError("agent command is empty");

  let proc: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>;
  try {
    proc = Bun.spawn(opts.command, {
      cwd,
      env: { ...process.env, ...opts.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (e) {
    throw new AgentError(`could not start agent "${opts.command.join(" ")}": ${e instanceof Error ? e.message : e}`);
  }

  let stderrTail = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stderr) stderrTail = (stderrTail + decoder.decode(chunk)).slice(-4000);
  })().catch(() => {});

  const exitSignal = proc.exited.then((code) => ({ exitCode: code }));
  const exitError = (code: number) => {
    const tail = stderrTail.trim();
    return new AgentError(`agent exited with code ${code}${tail ? `:\n${tail}` : ""}`);
  };
  async function guard<T>(p: Promise<T>): Promise<T> {
    let r: { value: T } | { exitCode: number };
    try {
      r = await Promise.race([p.then((value) => ({ value })), exitSignal]);
    } catch (e) {
      // The SDK usually notices the closed stdout before the process exit is reported.
      const exited = await Promise.race([exitSignal, new Promise<null>((res) => setTimeout(() => res(null), EXIT_GRACE_MS))]);
      if (exited) throw exitError(exited.exitCode);
      throw e;
    }
    if ("exitCode" in r) throw exitError(r.exitCode);
    return r.value;
  }

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      proc.stdin.write(chunk);
      await proc.stdin.flush();
    },
    close() {
      proc.stdin.end();
    },
  });

  const app = acp.client({ name: "cogitate" }).onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
    const { response, allowed } = decidePermission(params, policy);
    const kind = params.toolCall.kind ?? "other";
    log(`permission ${allowed ? "allowed" : "rejected"}: ${params.toolCall.title ?? kind} (${kind})`);
    return response;
  });
  const conn = app.connect(acp.ndJsonStream(writable, proc.stdout));
  const ctx = conn.agent;

  const shutdown = async () => {
    conn.close();
    try {
      proc.stdin.end();
    } catch {}
    const killTimer = setTimeout(() => proc.kill(), 1000);
    await proc.exited;
    clearTimeout(killTimer);
  };

  let session: acp.ActiveSession;
  let agentName = "unknown";
  try {
    const init = await guard(
      ctx.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "cogitate", version: VERSION },
      }),
    );
    if (init.agentInfo) agentName = `${init.agentInfo.name} ${init.agentInfo.version}`.trim();
    session = await guard(ctx.buildSession(cwd).start());
  } catch (e) {
    await shutdown();
    if (e instanceof AgentError) throw e;
    throw new AgentError(`agent setup failed: ${e instanceof Error ? e.message : e}`);
  }

  return {
    agentName,
    async prompt(text: string): Promise<string> {
      const tools = new Map<string, Extract<AgentProgress, { type: "tool" }>>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        opts.onProgress?.({ type: "turn_started" });
        let reply = "";
        const done = session.prompt(text);
        const failed = done.then(() => new Promise<never>(() => {}));
        const collect = (async () => {
          for (;;) {
            const m = await session.nextUpdate();
            if (m.kind === "stop") return m.stopReason;
            const u = m.update;
            if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") reply += u.content.text;
            else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
              if (u.sessionUpdate === "tool_call") log(`tool: ${u.title} (${u.kind ?? "other"})`);
              const previous = tools.get(u.toolCallId);
              const event: Extract<AgentProgress, { type: "tool" }> = {
                type: "tool",
                toolCallId: u.toolCallId,
                title: u.title ?? previous?.title ?? "Agent tool",
                kind: u.kind ?? previous?.kind ?? "other",
                status: u.status ?? previous?.status ?? "pending",
              };
              tools.set(u.toolCallId, event);
              if (!previous || event.title !== previous.title || event.kind !== previous.kind || event.status !== previous.status) {
                opts.onProgress?.(event);
              }
            } else if (u.sessionUpdate === "plan") {
              opts.onProgress?.({ type: "plan", entries: u.entries.map(({ content, status }) => ({ content, status })) });
            }
          }
        })();
        const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), timeoutMs)));
        const result = await guard(Promise.race([collect, failed, timeout]));
        clearTimeout(timer);
        if (result === "timeout") {
          await ctx.notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId });
          await guard(Promise.race([collect, new Promise((r) => setTimeout(r, CANCEL_GRACE_MS))]));
          throw new AgentTimeoutError(`agent did not finish within ${Math.round(timeoutMs / 1000)}s; turn cancelled`);
        }
        if (result === "refusal" || result === "cancelled") throw new AgentError(`agent stopped the turn: ${result}`);
        if (result !== "end_turn") log(`agent stopped with "${result}"; using the partial reply`);
        return reply;
      } finally {
        clearTimeout(timer);
        opts.onProgress?.({ type: "turn_finished" });
      }
    },
    setPolicy(next: PermissionPolicy) {
      policy = next;
    },
    async close() {
      session.dispose();
      await shutdown();
    },
  };
}
