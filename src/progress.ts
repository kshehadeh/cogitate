import { stripVTControlCharacters } from "node:util";
import type { AgentProgress } from "./acp/client";
import { duration } from "./run/summary";

/** One-line progress suitable for both terminals and redirected stderr. */
export class ProgressReporter {
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = 0;
  private lastOutput = 0;
  private activity = "agent working";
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

  start(activity = "agent working") {
    this.close();
    this.activity = activity;
    this.started = this.lastOutput = this.now();
    this.activePlan = "";
    this.tools.clear();
    this.timer = setInterval(() => this.tick(), this.heartbeatMs);
  }

  handle(event: AgentProgress) {
    if (event.type === "turn_started") {
      this.start();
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
      this.write(`${this.activity}… (${Math.floor((now - this.started) / 1000)}s elapsed)`);
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const CLEAR_LINE = "\r\x1b[2K";

/** Replaces one status line on stderr while a folder batch is active. */
export class BatchProgressReporter {
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = 0;
  private label = "";
  private count = "";
  private activity = "";

  constructor(
    private stream: Pick<NodeJS.WriteStream, "columns" | "write"> = process.stderr,
    private now: () => number = () => performance.now(),
  ) {}

  batch(label: string, number: number, total: number) {
    this.started = this.now();
    this.label = shortTitle(label);
    this.count = `${number}/${total}`;
    this.activity = "";
    this.timer ??= setInterval(() => this.render(), 100);
    this.render();
  }

  waiting(activity: string) {
    this.activity = activity;
    this.render();
  }

  note(write: () => void) {
    if (this.timer) this.stream.write(CLEAR_LINE);
    write();
    this.render();
  }

  close() {
    if (this.timer) this.stream.write(CLEAR_LINE);
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private render() {
    if (!this.timer) return;
    const elapsed = Math.max(0, this.now() - this.started);
    const frame = SPINNER[Math.floor(elapsed / 100) % SPINNER.length];
    const suffix = ` (${this.count} · ${duration(Math.floor(elapsed / 1000) * 1000)}${this.activity ? ` · ${this.activity}` : ""})`;
    const width = (this.stream.columns || 80) - 1;
    const label = fit(this.label, width - Bun.stringWidth(`${frame} ${suffix}`));
    this.stream.write(CLEAR_LINE + fit(`${frame} ${label}${suffix}`, width));
  }
}

function fit(text: string, width: number): string {
  if (width <= 0) return "";
  if (Bun.stringWidth(text) <= width) return text;
  let clipped = "";
  let remaining = width - 1;
  for (const char of text) {
    remaining -= Bun.stringWidth(char);
    if (remaining < 0) break;
    clipped += char;
  }
  return `${clipped.trimEnd()}…`;
}

export function shortTitle(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}
