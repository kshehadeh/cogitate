import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const output = join(import.meta.dir, "../out");
const built = existsSync(join(output, "index.html"));
const html = built ? readFileSync(join(output, "index.html"), "utf8") : "";
const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

// Root CLI tests also discover this file before the documentation has been built.
describe.skipIf(!built)("documentation static export", () => {
  test("renders every header reference and the full navigation without JavaScript", () => {
    for (const id of ["goal", "summary", "context", "facts", "relationships", "inconsistencies", "constraints", "decisions", "tasks", "open", "notes", "check", "custom"]) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`href="#${id}"`);
    }
    expect(html).toContain("Context should not be a guessing game.");
    expect(html).toContain("The review still belongs to you.");
    expect([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]).length).toBe(new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])).size);
  });

  test("preserves all 23 code examples, whitespace, quote anchors, and escaped characters", () => {
    const examples = [...html.matchAll(/<pre><code[^>]*>([\s\S]*?)<\/code>/g)].map((match) => decode(match[1]));
    expect(examples).toHaveLength(23);
    expect(examples[0]).toBe("# goal\nRename user_name to username everywhere.\n\n# constraints\n- ! Keep the old column readable for one release.\n- ~ Keep the change in one pull request.\n\n# open\n- ? [q1] Does the CSV consumer use the old name?");
    expect(examples).toContain('- ! [ ] [t1] Update the export before removing the column. << "Update the export first"');
    expect(examples.some((example) => example.includes('<< "cache stores responses for 60 seconds"'))).toBe(true);
    expect(decode(html)).toContain('\\"');
    expect(decode(html)).toContain("\\\\");
  });

  test("download links point to exported files at either root or the Pages base path", () => {
    const files = ["migration.cog.md", "cache-reference.cog.md", "cache-reference.source.md"];
    for (const file of files) {
      expect(existsSync(join(output, "examples", file))).toBe(true);
      expect(html).toMatch(new RegExp(`href="(?:/cogitate)?/examples/${file.replaceAll(".", "\\.")}"`));
    }
    const source = readFileSync(join(output, "examples/cache-reference.source.md"), "utf8");
    const document = readFileSync(join(output, "examples/cache-reference.cog.md"), "utf8");
    for (const match of document.matchAll(/<< "([^"]+)"/g)) {
      expect(source.toLowerCase()).toContain(match[1].toLowerCase());
    }
  });

  test("sets the custom domain as the canonical URL and uses Next.js assets", () => {
    expect(html).toContain('rel="canonical" href="https://cogitate.iwonderdesigns.com/"');
    expect(html).toContain("/_next/static/");
    expect(html).not.toContain('src="./script.js"');
  });
});
