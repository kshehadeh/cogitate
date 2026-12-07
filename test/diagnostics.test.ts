import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiagnosticLog } from "../src/diagnostics";

test("diagnostics rotate and keep only the two most recent generations", () => {
  const dir = mkdtempSync(join(tmpdir(), "cogitate-logs-"));
  try {
    const limit = 400;
    const log = new DiagnosticLog(dir, limit);
    for (let index = 0; index < 15; index++) log.write("test", { index });
    expect(readdirSync(dir).sort()).toEqual(["cogitate.jsonl", "cogitate.jsonl.1"]);
    const entries = ["cogitate.jsonl.1", "cogitate.jsonl"].flatMap((file) => {
      const path = join(dir, file);
      expect(statSync(path).size).toBeLessThanOrEqual(limit);
      return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    });
    expect(entries[0].index).toBeGreaterThan(0);
    expect(entries.at(-1).index).toBe(14);
    expect(new Set(entries.map((entry) => entry.invocation)).size).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
