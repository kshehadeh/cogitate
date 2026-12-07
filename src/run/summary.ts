import { displayPath } from "../store";
import type { StepResult, TaskPlan, TaskType } from "./run";

export interface RunRecord {
  input: string;
  context: string;
  agent: string;
  startedAt: string;
  updatedAt: string;
  status: "running" | "completed" | "blocked" | "failed" | "aborted";
  taskType?: TaskType;
  plan: TaskPlan | null;
  deliverablePath?: string;
  steps: StepResult[];
  verification: StepResult | null;
  questions: { step: string; question: string; answer: string }[];
  /** Revisions and items recalled from memory and shown to the agent, if any. */
  memory?: { project: string; path: string; hash: string; items: string[] }[];
  problem: string | null;
}

const OUTCOME: Record<RunRecord["status"], string> = {
  running: "still running",
  completed: "completed and verified",
  blocked: "blocked",
  failed: "failed",
  aborted: "aborted",
};

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** A short plain-text account of a run: outcome, work done and left, and where to find details. */
export function runSummary(r: RunRecord, recordPath: string): string {
  const indent = (text: string) => text.trim().replace(/\n/g, "\n      ");
  const item = (title: string, summary: string) => `    - ${title}${summary ? `: ${indent(summary)}` : ""}`;
  const lines = ["", `Summary: ${OUTCOME[r.status]}`];
  if (r.taskType) lines.push(`  Type: ${r.taskType}`);
  if (r.plan) {
    const size = r.plan.size === "small" ? "small task" : `large task, ${r.plan.subtasks.length} subtasks`;
    lines.push(`  Task: ${r.plan.summary} (${size})`);
  }
  const done = r.steps.filter((s) => s.status === "done");
  const blocked = r.steps.filter((s) => s.status === "blocked");
  if (done.length) lines.push("  Done:", ...done.map((s) => item(s.title, s.summary)));
  if (blocked.length) lines.push("  Blocked:", ...blocked.map((s) => item(s.title, s.summary)));
  if (r.plan) {
    const titles = r.plan.size === "small" ? [r.plan.summary] : r.plan.subtasks.map((s) => s.title);
    const notStarted = titles.slice(r.steps.length);
    if (notStarted.length) lines.push("  Not done:", ...notStarted.map((t) => `    - ${t}`));
  }
  if (r.questions.length) lines.push(`  Questions answered: ${r.questions.length}`);
  if (r.verification) lines.push(`  Verification: ${r.verification.status === "done" ? "passed" : "found unfinished work"}${r.verification.summary ? `: ${indent(r.verification.summary)}` : ""}`);
  if (r.problem && r.status !== "completed" && !blocked.length && r.verification?.status !== "blocked") lines.push(`  Problem: ${r.problem}`);
  if (r.deliverablePath) lines.push(`  Deliverable: ${displayPath(r.deliverablePath)}`);
  lines.push(
    `  Time: ${duration(Date.parse(r.updatedAt) - Date.parse(r.startedAt))}`,
    `  Context: ${displayPath(r.context)}`,
    `  Record: ${displayPath(recordPath)}`,
    "",
  );
  return lines.join("\n");
}

/** Coarse relative time for listings, falling back to the date after a week. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d ago`;
  return iso.slice(0, 10);
}
