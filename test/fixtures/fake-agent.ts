#!/usr/bin/env bun
// Scripted ACP agent for tests. FAKE_SCRIPT points to JSON: { "turns": [{ "reply"?, "permission"?, "hang"? }] }.
// Each prompt turn uses the next entry (the last one repeats). Events are written to FAKE_LOG as a JSON array.
import * as acp from "@agentclientprotocol/sdk";

type Turn = {
  reply?: string;
  permission?: { kind: acp.ToolKind; title: string };
  hang?: boolean;
  updates?: acp.SessionUpdate[];
  delayMs?: number;
  stopReason?: acp.StopReason;
  exitCode?: number;
  promptIncludes?: string;
};

const script = JSON.parse(await Bun.file(process.env.FAKE_SCRIPT!).text()) as { turns: Turn[] };
const logPath = process.env.FAKE_LOG;
const events: unknown[] = [];
let writes = Promise.resolve();
function record(event: unknown): Promise<void> {
  events.push(event);
  writes = writes.then(async () => {
    if (logPath) await Bun.write(logPath, JSON.stringify(events));
  });
  return writes;
}

let turn = 0;
let cancelTurn: (() => void) | null = null;

const stdout = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});

acp
  .agent({ name: "fake-agent" })
  .onRequest(acp.methods.agent.initialize, async () => {
    if (process.env.FAKE_SETUP_HANG === "initialize") await new Promise<never>(() => {});
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {},
      agentInfo: { name: "fake-agent", version: "1.0.0" },
    };
  })
  .onRequest(acp.methods.agent.session.new, async () => {
    if (process.env.FAKE_SETUP_HANG === "session/new") await new Promise<never>(() => {});
    return { sessionId: "fake-session" };
  })
  .onNotification(acp.methods.agent.session.cancel, async () => {
    await record({ type: "cancel" });
    cancelTurn?.();
  })
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const t = script.turns.find((entry) => entry.promptIncludes && text.includes(entry.promptIncludes)) ??
      script.turns[Math.min(turn, script.turns.length - 1)]!;
    turn++;
    await record({ type: "prompt", text });
    for (const update of t.updates ?? []) {
      await client.notify(acp.methods.client.session.update, { sessionId: params.sessionId, update });
    }
    if (t.exitCode !== undefined) process.exit(t.exitCode);
    if (t.delayMs) await Bun.sleep(t.delayMs);
    if (t.permission) {
      const res = await client.request(acp.methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: `call-${turn}`, kind: t.permission.kind, title: t.permission.title },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      await record({ type: "permission", kind: t.permission.kind, outcome: res.outcome });
    }
    if (t.hang) {
      await new Promise<void>((r) => (cancelTurn = r));
      return { stopReason: "cancelled" };
    }
    for (const chunk of (t.reply ?? "").match(/[\s\S]{1,40}/g) ?? []) {
      await client.notify(acp.methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } },
      });
    }
    return { stopReason: t.stopReason ?? "end_turn" };
  })
  .connect(acp.ndJsonStream(stdout, Bun.stdin.stream()));
