import { hashDocument } from "./canonical";
import { normalizeInput, parse } from "./parse";

/** Writes (or updates) the sha256 entry in the check section. Sealing never changes the hash. */
export function seal(input: string): { output: string; hash: string } {
  const src = normalizeInput(input);
  const { document } = parse(src);
  const hash = hashDocument(document);
  const lines = src.split("\n");

  if (document.check) {
    const entry = document.check.entries.find((e) => e.key === "sha256");
    if (entry) {
      lines[entry.line - 1] = lines[entry.line - 1]!.replace(/(sha256\s*:\s*).*$/i, `$1${hash}`);
    } else {
      lines.splice(document.check.endLine, 0, `sha256: ${hash}`);
    }
  } else {
    while (lines.length && lines[lines.length - 1]!.trim() === "") lines.pop();
    lines.push("", "# check", `sha256: ${hash}`, "");
  }
  return { output: lines.join("\n"), hash };
}
