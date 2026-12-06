import type { AgentSession } from "../acp/client";
import { extractTag } from "../convert/instructions";
import { answersPrompt, assessPrompt, executePrompt, formatFixPrompt, RUN_TAGS, verifyPrompt } from "./instructions";

export interface Subtask {
  title: string;
  detail?: string;
}

export interface TaskPlan {
  size: "small" | "large";
  summary: string;
  subtasks: Subtask[];
}

export interface StepResult {
  title: string;
  status: "done" | "blocked";
  summary: string;
}

export type RunPhase =
  | { phase: "assess" }
  | { phase: "planned"; plan: TaskPlan }
  | { phase: "execute"; title: string; index: number | null; total: number }
  | { phase: "verify" }
  | { phase: "step"; result: StepResult; verification: boolean };

export interface RunOptions {
  session: AgentSession;
  /** Text of a task-oriented Cogitate document. */
  context: string;
  /** Evidence recalled from other contexts, shown to the agent separately from the document. */
  memory?: string;
  /** Answers blocking agent questions in order. Return null to abort the run. */
  ask: (questions: string[]) => Promise<string[] | null>;
  /** Called after assessment, before any step that may change the workspace. */
  beforeExecute?: (plan: TaskPlan) => void | Promise<void>;
  onPhase?: (event: RunPhase) => void;
  /** Attempts to get a well-formed reply for each step (default 3). */
  maxAttempts?: number;
  /** Question rounds allowed per step (default 10). */
  maxQuestionRounds?: number;
}

export interface RunResult {
  ok: boolean;
  plan: TaskPlan | null;
  steps: StepResult[];
  verification: StepResult | null;
  /** Why the run stopped early, if it did. */
  problem: string | null;
}

export class RunAbortedError extends Error {}
class StepError extends Error {}

/** Returns the contents of every <tag>...</tag> block, in order. */
export function extractTags(reply: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  for (const m of reply.matchAll(re)) if (m[1]!.trim()) out.push(m[1]!.trim());
  return out;
}

export function parsePlan(reply: string): TaskPlan | string {
  const body = extractTag(reply, RUN_TAGS.plan);
  if (body === null) return `the reply did not contain a <${RUN_TAGS.plan}> block.`;
  let raw: any;
  try {
    raw = JSON.parse(body);
  } catch {
    return `the <${RUN_TAGS.plan}> block is not valid JSON.`;
  }
  if (raw?.size !== "small" && raw?.size !== "large") return `"size" must be "small" or "large".`;
  if (typeof raw.summary !== "string" || !raw.summary.trim()) return `"summary" must be a non-empty string.`;
  const list = Array.isArray(raw.subtasks) ? raw.subtasks : [];
  const subtasks: Subtask[] = [];
  for (const s of list) {
    if (typeof s?.title !== "string" || !s.title.trim()) return `every subtask needs a non-empty "title".`;
    subtasks.push({ title: s.title.trim(), ...(typeof s.detail === "string" && s.detail.trim() ? { detail: s.detail.trim() } : {}) });
  }
  if (raw.size === "large" && subtasks.length < 2) return `a large task needs at least two subtasks; use "small" otherwise.`;
  return { size: raw.size, summary: raw.summary.trim(), subtasks: raw.size === "large" ? subtasks : [] };
}

export function parseStatus(reply: string, title: string): StepResult | string {
  const status = extractTag(reply, RUN_TAGS.status)?.trim();
  if (status !== "done" && status !== "blocked") {
    return `reply with <${RUN_TAGS.status}>done</${RUN_TAGS.status}> or <${RUN_TAGS.status}>blocked</${RUN_TAGS.status}>.`;
  }
  return { title, status, summary: extractTag(reply, RUN_TAGS.summary)?.trim() ?? "" };
}

export async function runTask(opts: RunOptions): Promise<RunResult> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const maxRounds = Math.max(1, opts.maxQuestionRounds ?? 10);

  async function step<T>(prompt: string, parse: (reply: string) => T | string): Promise<T> {
    let attempts = 0;
    let rounds = 0;
    let next = prompt;
    for (;;) {
      const reply = await opts.session.prompt(next);
      const questions = extractTags(reply, RUN_TAGS.question);
      if (questions.length > 0) {
        if (++rounds > maxRounds) throw new StepError(`the agent asked more than ${maxRounds} rounds of questions in one step`);
        const answers = await opts.ask(questions);
        if (answers === null) throw new RunAbortedError("run aborted while answering agent questions");
        next = answersPrompt(questions, answers);
        continue;
      }
      const parsed = parse(reply);
      if (typeof parsed !== "string") return parsed;
      if (++attempts >= maxAttempts) throw new StepError(`the agent's reply could not be used after ${attempts} attempt(s): ${parsed}`);
      next = formatFixPrompt(parsed);
    }
  }

  const result: RunResult = { ok: false, plan: null, steps: [], verification: null, problem: null };
  try {
    opts.onPhase?.({ phase: "assess" });
    const plan = await step(assessPrompt(opts.context, opts.memory), parsePlan);
    result.plan = plan;
    opts.onPhase?.({ phase: "planned", plan });
    await opts.beforeExecute?.(plan);

    const work = plan.size === "small" ? [null] : plan.subtasks.map((_, i) => i);
    for (const index of work) {
      const title = index === null ? plan.summary : plan.subtasks[index]!.title;
      opts.onPhase?.({ phase: "execute", title, index, total: plan.subtasks.length });
      const done = await step(executePrompt(plan, index), (reply) => parseStatus(reply, title));
      result.steps.push(done);
      opts.onPhase?.({ phase: "step", result: done, verification: false });
      if (done.status === "blocked") {
        result.problem = `blocked on "${title}"${done.summary ? `: ${done.summary}` : ""}`;
        return result;
      }
    }

    opts.onPhase?.({ phase: "verify" });
    const verification = await step(verifyPrompt(), (reply) => parseStatus(reply, "final verification"));
    result.verification = verification;
    opts.onPhase?.({ phase: "step", result: verification, verification: true });
    if (verification.status === "blocked") {
      result.problem = `verification found unfinished work${verification.summary ? `: ${verification.summary}` : ""}`;
      return result;
    }
    result.ok = true;
    return result;
  } catch (e) {
    if (e instanceof StepError) {
      result.problem = e.message;
      return result;
    }
    throw e;
  }
}
