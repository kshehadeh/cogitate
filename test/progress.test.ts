import { describe, expect, test } from "bun:test";
import { ProgressReporter } from "../src/progress";
import type { AgentProgress } from "../src/index";

describe("concise progress", () => {
  test("merges visible lifecycle noise and keeps overlapping calls separate", () => {
    const lines: string[] = [];
    const reporter = new ProgressReporter((line) => lines.push(line));
    const tool = (id: string, status: "pending" | "in_progress" | "completed" | "failed"): Extract<AgentProgress, { type: "tool" }> =>
      ({ type: "tool", toolCallId: id, title: "Fetch source", kind: "fetch", status });
    try {
      reporter.handle({ type: "turn_started" });
      reporter.handle(tool("a", "pending"));
      reporter.handle(tool("a", "in_progress"));
      reporter.handle(tool("b", "in_progress"));
      reporter.handle(tool("a", "completed"));
      reporter.handle(tool("a", "completed"));
      reporter.handle(tool("b", "failed"));
      reporter.handle({ ...tool("c", "in_progress"), kind: "think", title: "Private reasoning" });
      expect(lines).toEqual(["Fetch source: working", "Fetch source: working", "Fetch source: completed", "Fetch source: failed"]);
      reporter.handle({ type: "turn_finished" });
      reporter.handle({ type: "turn_started" });
      reporter.handle(tool("a", "in_progress"));
      expect(lines.at(-1)).toBe("Fetch source: working");
      expect(lines).toHaveLength(5);
    } finally {
      reporter.close();
    }
  });

  test("shows only changing active plan steps and sanitizes titles", () => {
    const lines: string[] = [];
    const reporter = new ProgressReporter((line) => lines.push(line));
    reporter.handle({ type: "plan", entries: [{ content: "Later", status: "pending" }] });
    const plan: AgentProgress = { type: "plan", entries: [
      { content: "Already done", status: "completed" },
      { content: "\u001b[31mRead\nsource\u001b[0m", status: "in_progress" },
    ] };
    reporter.handle(plan);
    reporter.handle(plan);
    reporter.handle({ type: "plan", entries: [] });
    reporter.handle(plan);
    reporter.handle({ type: "tool", toolCallId: "a", title: "x".repeat(300), kind: "read", status: "completed" });
    expect(lines).toEqual(["agent plan: Read source", "agent plan: Read source", `${"x".repeat(120)}: completed`]);
  });

  test("quiet heartbeat uses elapsed time, pauses after visible updates, and stops between turns", () => {
    let now = 0;
    const lines: string[] = [];
    const reporter = new ProgressReporter((line) => lines.push(line), 10_000, () => now);
    try {
      reporter.handle({ type: "turn_started" });
      now = 9999;
      reporter.tick();
      expect(lines).toHaveLength(0);
      now = 10_000;
      reporter.tick();
      expect(lines).toEqual(["agent working… (10s elapsed)"]);
      now = 15_000;
      reporter.handle({ type: "tool", toolCallId: "a", title: "Read source", kind: "read", status: "completed" });
      now = 20_000;
      reporter.tick();
      expect(lines).toHaveLength(2);
      now = 25_000;
      reporter.tick();
      expect(lines.at(-1)).toBe("agent working… (25s elapsed)");
      reporter.handle({ type: "turn_finished" });
      now = 100_000;
      reporter.tick();
      expect(lines).toHaveLength(3);
      reporter.handle({ type: "turn_started" });
      now = 110_000;
      reporter.tick();
      expect(lines.at(-1)).toBe("agent working… (10s elapsed)");
    } finally {
      reporter.close();
    }
  });

  test("heartbeat is scheduled and close clears it", async () => {
    const lines: string[] = [];
    const reporter = new ProgressReporter((line) => lines.push(line), 10);
    reporter.handle({ type: "turn_started" });
    await Bun.sleep(40);
    reporter.close();
    expect(lines.length).toBeGreaterThan(0);
    const count = lines.length;
    await Bun.sleep(30);
    expect(lines).toHaveLength(count);
  });
});
