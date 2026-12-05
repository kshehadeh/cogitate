import { stripVTControlCharacters } from "node:util";
import type { AgentProgress } from "./acp/client";

/** One-line progress suitable for both terminals and redirected stderr. */
export class ProgressReporter {
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = 0;
  private lastOutput = 0;
  private activePlan = "";
  private tools = new Map<string, string>();

  constructor(
    private log: (line: string) => void,
    private heartbeatMs = 10_000,
    private now: () => number = () => performance.now(),
  ) {}

  private write(line: string) {
    this.log(line);
    this.lastOutput = this.now();
  }

  handle(event: AgentProgress) {
    if (event.type === "turn_started") {
      this.close();
      this.started = this.lastOutput = this.now();
      this.activePlan = "";
      this.tools.clear();
      this.timer = setInterval(() => this.tick(), this.heartbeatMs);
    } else if (event.type === "turn_finished") {
      this.close();
    } else if (event.type === "tool") {
      if (event.kind === "think") return;
      const title = shortTitle(event.title) || "Agent tool";
      // Pending and in-progress both mean the same thing to the reader.
      const status = event.status === "completed" ? "completed" : event.status === "failed" ? "failed" : "working";
      const line = `${title}: ${status}`;
      if (this.tools.get(event.toolCallId) !== line) {
        this.tools.set(event.toolCallId, line);
        this.write(line);
      }
    } else if (event.type === "plan") {
      const active = event.entries.filter((e) => e.status === "in_progress").map((e) => shortTitle(e.content)).filter(Boolean).join("; ");
      if (active && active !== this.activePlan) this.write(`agent plan: ${shortTitle(active)}`);
      this.activePlan = active;
    }
  }

  tick() {
    const now = this.now();
    if (this.timer && now - this.lastOutput >= this.heartbeatMs) {
      this.write(`agent working… (${Math.floor((now - this.started) / 1000)}s elapsed)`);
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

function shortTitle(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}
