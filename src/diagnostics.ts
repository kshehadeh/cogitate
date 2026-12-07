import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { contextHome } from "./store";

type Fields = Record<string, string | number | boolean | null>;
export type DiagnosticSink = (event: string, fields?: Fields) => void;

const MAX_LOG_BYTES = 1024 * 1024;
const size = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/** A best-effort, two-generation JSONL log shared by CLI invocations. */
export class DiagnosticLog {
  private readonly invocation = randomUUID();
  private readonly started = performance.now();
  private readonly path: string;
  private ready = false;

  constructor(private readonly dir = join(contextHome(), "logs"), private readonly maxBytes = MAX_LOG_BYTES) {
    this.path = join(dir, "cogitate.jsonl");
  }

  readonly write: DiagnosticSink = (event, fields = {}) => {
    try {
      if (!this.ready) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        this.ready = true;
      }
      const line = JSON.stringify({
        at: new Date().toISOString(), elapsedMs: Math.round(performance.now() - this.started),
        invocation: this.invocation, pid: process.pid, event, ...fields,
      }) + "\n";
      const bytes = Buffer.byteLength(line);
      if (bytes > this.maxBytes) return;
      if (size(this.path) + bytes > this.maxBytes && !this.rotate(bytes)) return;
      appendFileSync(this.path, line, { mode: 0o600 });
    } catch {
      // Diagnostics must never fail the command, even on a full or read-only filesystem.
      this.ready = false;
    }
  };

  private rotate(bytes: number): boolean {
    const lock = `${this.path}.rotate`;
    let fd: number;
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const stat = statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > 60_000) unlinkSync(lock);
      return size(this.path) + bytes <= this.maxBytes;
    }
    try {
      if (size(this.path) + bytes > this.maxBytes) renameSync(this.path, `${this.path}.1`);
      return true;
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  }
}
