import { describe, expect, test } from "bun:test";
import { canonicalize, hashDocument, jcs, parse, seal, verify } from "../src/index";
import type { ItemBlock } from "../src/types";

const root = new URL("..", import.meta.url).pathname;
const read = (p: string) => Bun.file(root + p).text();
const codes = (src: string) => verify(src).diagnostics.map((d) => d.code);
const items = (src: string, i = 0) => parse(src).document.sections[i]!.blocks as ItemBlock[];

describe("parse", () => {
  test("front matter keys are lowercased and values normalized", () => {
    const { document, diagnostics } = parse("---\nCogitate: 0.1\nScope:  a   b \n---\n# goal\nx\n");
    expect(diagnostics).toEqual([]);
    expect(document.meta).toEqual({ cogitate: "0.1", scope: "a b" });
  });

  test("unterminated front matter is reported and the body still parses", () => {
    const { document, diagnostics } = parse("---\nkey: v\n# goal\nship it\n");
    expect(diagnostics.map((d) => d.code)).toEqual(["P001"]);
    expect(document.meta).toEqual({});
    expect(document.sections[0]!.name).toBe("goal");
  });

  test("markers, checkboxes and ids in order", () => {
    const [a, b, c, d] = items("# tasks\n- ! [ ] [T1] must do\n- ~ [x] prefer done\n- ? [q] maybe\n- plain\n");
    expect([a!.marker, a!.done, a!.id, a!.text]).toEqual(["must", false, "t1", "must do"]);
    expect([b!.marker, b!.done, b!.id, b!.text]).toEqual(["prefer", true, null, "prefer done"]);
    expect([c!.marker, c!.done, c!.id]).toEqual(["uncertain", null, "q"]);
    expect([d!.marker, d!.done, d!.id]).toEqual([null, null, null]);
  });

  test("marker requires a following space", () => {
    const [a] = items("# notes\n- !important thing\n");
    expect(a!.marker).toBeNull();
    expect(a!.text).toBe("!important thing");
  });

  test("references skip links, code spans and the leading id", () => {
    const [a] = items("# notes\n- [n1] see [f1], [F2] and [docs](http://x) but not `[c1]`; [f1] again\n");
    expect(a!.id).toBe("n1");
    expect(a!.refs).toEqual(["f1", "f2"]);
  });

  test("a leading markdown link is not an id", () => {
    const [a] = items("# notes\n- [docs](http://x) are here\n");
    expect(a!.id).toBeNull();
  });

  test("nesting and continuation lines", () => {
    const blocks = items("# tasks\n- [a] parent\n  continues here\n  - [b] child\n    - [c] grandchild\n- [d] sibling\n");
    expect(blocks.map((b) => b.id)).toEqual(["a", "d"]);
    expect(blocks[0]!.text).toBe("parent continues here");
    expect(blocks[0]!.children[0]!.id).toBe("b");
    expect(blocks[0]!.children[0]!.children[0]!.id).toBe("c");
  });

  test("after a blank line, only an indented line continues an item", () => {
    const { document } = parse("# notes\n- item\n\n  more item\n\nparagraph\n");
    const blocks = document.sections[0]!.blocks;
    expect(blocks.map((b) => b.kind)).toEqual(["item", "text"]);
    expect((blocks[0] as ItemBlock).text).toBe("item more item");
  });

  test("code blocks are verbatim and unclosed fences are reported", () => {
    const { document } = parse("# notes\n```TS\n  const a = 1;   \n# not a heading\n```\n");
    expect(document.sections).toHaveLength(1);
    expect(document.sections[0]!.blocks[0]).toMatchObject({ kind: "code", lang: "ts", code: "  const a = 1;\n# not a heading" });
    expect(parse("# notes\n```\nopen").diagnostics.map((d) => d.code)).toEqual(["P003"]);
  });

  test("check section entries accept bullets and are not content", () => {
    const { document } = parse("# goal\nx\n# check\n- require: goal\nsha256: abc\n");
    expect(document.sections).toHaveLength(1);
    expect(document.check!.entries.map((e) => [e.key, e.value])).toEqual([["require", "goal"], ["sha256", "abc"]]);
  });
});

describe("canonical form", () => {
  test("JCS sorts keys and has no whitespace", () => {
    expect(jcs({ b: 1, a: [true, null, "x"] })).toBe('{"a":[true,null,"x"],"b":1}');
  });

  test("hash is stable across rewrapping, CRLF, BOM, tabs and blank lines", () => {
    const a = "---\ncogitate: 0.2\n---\n# facts\n- [f1] one two three\n  - nested\n";
    const b = "\uFEFF---\r\ncogitate: 0.2\r\n---\r\n\r\n# Facts\r\n\r\n-   [F1] one\r\n    two   three\r\n\t- nested\r\n";
    expect(hashDocument(parse(b).document)).toBe(hashDocument(parse(a).document));
  });

  test("hash is stable across NFC/NFD forms", () => {
    expect(hashDocument(parse("# notes\n- caf\u00e9\n").document)).toBe(hashDocument(parse("# notes\n- cafe\u0301\n").document));
  });

  test("hash changes when content, markers or meta change", () => {
    const base = hashDocument(parse("---\nk: v\n---\n# facts\n- [f1] one\n").document);
    for (const variant of [
      "---\nk: v\n---\n# facts\n- [f1] two\n",
      "---\nk: v\n---\n# facts\n- ! [f1] one\n",
      "---\nk: w\n---\n# facts\n- [f1] one\n",
      "---\nk: v\n---\n# constraints\n- [f1] one\n",
    ]) {
      expect(hashDocument(parse(variant).document)).not.toBe(base);
    }
  });

  test("canonical form has no line numbers", () => {
    expect(jcs(canonicalize(parse("# goal\n- [a] x\n").document))).not.toContain("line");
  });
});

describe("lint", () => {
  test("examples are clean", async () => {
    for (const p of ["examples/billing-refactor.cog.md", "examples/minimal.cog.md"]) {
      expect(verify(await read(p)).diagnostics).toEqual([]);
    }
  });

  test("broken example reports each problem", async () => {
    expect(codes(await read("examples/invalid/broken.cog.md"))).toEqual(
      ["L006", "L001", "L002", "L008", "L005", "L003", "L003", "L004"],
    );
  });

  test("refs mode controls unresolved references", () => {
    const doc = "---\ncogitate: 0.2\n---\n# notes\n- see [nope]\n";
    expect(verify(doc).ok).toBe(false);
    expect(verify(doc + "# check\nrefs: warn\n").ok).toBe(true);
    expect(codes(doc + "# check\nrefs: ignore\n")).toEqual([]);
  });

  test("references resolve across sections and nesting", () => {
    const doc = "---\ncogitate: 0.2\n---\n# tasks\n- [t1] a\n  - [t1a] b\n# notes\n- see [t1a] and [t1]\n";
    expect(codes(doc)).toEqual([]);
  });

  test("custom x- sections are allowed; empty and repeated sections warn", () => {
    expect(codes("---\ncogitate: 0.2\n---\n# x-glossary\n- a\n")).toEqual([]);
    expect(codes("---\ncogitate: 0.2\n---\n# notes\n# notes\n- a\n")).toEqual(["L007", "L009"]);
  });
});

describe("seal", () => {
  test("seal appends a check section, verifies, and is idempotent", async () => {
    const src = await read("examples/minimal.cog.md");
    const once = seal(src);
    expect(once.output).toContain(`# check\nsha256: ${once.hash}`);
    expect(verify(once.output).diagnostics).toEqual([]);
    expect(seal(once.output).output).toBe(once.output);
    expect(once.hash).toBe(hashDocument(parse(src).document));
  });

  test("seal adds sha256 to an existing check section and updates a stale one", () => {
    const src = "---\ncogitate: 0.2\n---\n# goal\nx\n\n# check\nrequire: goal\n\n";
    const sealed = seal(src).output;
    expect(sealed).toContain("require: goal\nsha256: ");
    expect(verify(sealed).ok).toBe(true);
    const edited = sealed.replace("# goal\nx", "# goal\ny");
    expect(codes(edited)).toEqual(["L004"]);
    expect(verify(seal(edited).output).ok).toBe(true);
  });

  test("a truncated sealed document fails verification", () => {
    const sealed = seal("---\ncogitate: 0.2\n---\n# check\n\n# goal\nx\n# facts\n- a\n- b\n").output;
    expect(verify(sealed).ok).toBe(true);
    expect(codes(sealed.replace("- b\n", ""))).toEqual(["L004"]);
  });
});
