import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, releaseTarget, update } from "../src/update";

const prefix = "https://github.com/kshehadeh/cogitate/releases/download/v0.3.0/";
const archive = "cogitate-v0.3.0-darwin-arm64.tar.gz";
const release = {
  tag_name: "v0.3.0",
  assets: [archive, "SHA256SUMS.txt"].map((name) => ({ name, browser_download_url: prefix + name })),
};
const options = { version: "0.2.0", compiled: true, platform: "darwin", target: "darwin-arm64", log: () => {} };

function mockRequest(metadata: unknown = release, files: Record<string, string | Uint8Array> = {}) {
  const requests: string[] = [];
  const request = async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith("/releases/latest")) return Response.json(metadata);
    const file = files[url];
    return file === undefined ? new Response("", { status: 404 }) : new Response(file);
  };
  return { request, requests };
}

async function fixture(run: (root: string, executable: string, bytes: Uint8Array) => Promise<void>, version = "0.3.0") {
  const root = await mkdtemp(join(tmpdir(), "cogitate-update-test-"));
  try {
    const executable = join(root, "cogitate");
    await Bun.write(executable, "original binary");
    await chmod(executable, 0o755);
    const binary = join(root, "cogitate-v0.3.0-darwin-arm64", "cogitate");
    await Bun.write(binary, `#!/bin/sh\nprintf 'cogitate ${version}\\n'\n`);
    await chmod(binary, 0o755);
    const packed = join(root, archive);
    const proc = Bun.spawn(["tar", "-czf", packed, "-C", root, "cogitate-v0.3.0-darwin-arm64"]);
    expect(await proc.exited).toBe(0);
    await run(root, executable, new Uint8Array(await Bun.file(packed).arrayBuffer()));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function downloads(bytes: Uint8Array, checksum = createHash("sha256").update(bytes).digest("hex")) {
  return { [prefix + archive]: bytes, [prefix + "SHA256SUMS.txt"]: `${checksum}  ${archive}\n` };
}

describe("release versions and targets", () => {
  test("compares numeric versions without downgrading", () => {
    expect(compareVersions("v0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("v1.0.0", "2.0.0")).toBe(-1);
    expect(compareVersions("v0.2.0", "0.2.0+build")).toBe(0);
    expect(() => compareVersions("latest", "0.2.0")).toThrow("invalid release version");
  });
  test("orders prereleases below stable versions and numerically", () => {
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.10")).toBe(-1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBe(-1);
  });
  test("matches every release target", () => {
    for (const platform of ["linux", "darwin"]) {
      for (const arch of ["x64", "arm64"]) expect(releaseTarget(platform, arch)).toBe(`${platform}-${arch}`);
    }
    expect(releaseTarget("linux", "arm64", true)).toBe("linux-arm64-musl");
    expect(releaseTarget("linux", "x64", true)).toBe("linux-x64-musl");
    expect(releaseTarget("win32", "x64")).toBe("windows-x64");
    expect(() => releaseTarget("win32", "arm64")).toThrow("unsupported platform");
  });
});

describe("update", () => {
  test("check-only reports newer release without downloading or writing", async () => {
    const { request, requests } = mockRequest();
    const lines: string[] = [];
    await update({ ...options, compiled: false, check: true, fetch: request, log: (line) => lines.push(line) });
    expect(requests).toHaveLength(1);
    expect(lines).toContain("Update available: 0.2.0 -> v0.3.0");
  });
  test("equal and older releases do not download", async () => {
    for (const tag_name of ["v0.2.0", "v0.1.0"]) {
      const { request, requests } = mockRequest({ tag_name });
      await update({ ...options, fetch: request });
      expect(requests).toHaveLength(1);
    }
  });
  test("source and Windows updates fail before network access", async () => {
    const { request, requests } = mockRequest();
    await expect(update({ ...options, compiled: false, fetch: request })).rejects.toThrow("standalone binary");
    await expect(update({ ...options, platform: "win32", fetch: request })).rejects.toThrow("Windows");
    expect(requests).toHaveLength(0);
    await update({ ...options, platform: "win32", check: true, fetch: request });
  });
  test("reports API errors", async () => {
    const request = async () => new Response("", { status: 403 });
    await expect(update({ ...options, check: true, fetch: request })).rejects.toThrow("HTTP 403");
  });
  test("rejects malformed, draft, and prerelease metadata", async () => {
    for (const metadata of [{}, { tag_name: "../bad" }, { ...release, draft: true }, { ...release, prerelease: true }]) {
      await expect(update({ ...options, check: true, fetch: mockRequest(metadata).request })).rejects.toThrow();
    }
  });
  test("rejects missing assets and unexpected download origins", async () => {
    for (const metadata of [{ tag_name: "v0.3.0", assets: [] }, {
      ...release, assets: release.assets.map((asset) => ({ ...asset, browser_download_url: "https://example.com/file" })),
    }]) {
      await expect(update({ ...options, fetch: mockRequest(metadata).request })).rejects.toThrow("no valid asset");
    }
  });
  test("atomically updates a symlink's target and repeated update is a no-op", async () => {
    await fixture(async (root, executable, bytes) => {
      const link = join(root, "linked-cogitate");
      await symlink(executable, link);
      const { request, requests } = mockRequest(release, downloads(bytes));
      await update({ ...options, executable: link, fetch: request });
      expect(await Bun.file(executable).text()).toContain("cogitate 0.3.0");
      expect(await Bun.file(link).text()).toContain("cogitate 0.3.0");
      expect((await readdir(root)).some((name) => name.startsWith(".cogitate-update-"))).toBe(false);
      const proc = Bun.spawn([link, "--version"], { stdout: "pipe" });
      expect(await new Response(proc.stdout).text()).toBe("cogitate 0.3.0\n");
      expect(await proc.exited).toBe(0);
      requests.length = 0;
      await update({ ...options, version: "0.3.0", executable: link, fetch: request });
      expect(requests).toHaveLength(1);
    });
  });
  test("checksum mismatch preserves original and removes staging files", async () => {
    await fixture(async (root, executable, bytes) => {
      const { request } = mockRequest(release, downloads(bytes, "0".repeat(64)));
      await expect(update({ ...options, executable, fetch: request })).rejects.toThrow("checksum mismatch");
      expect(await Bun.file(executable).text()).toBe("original binary");
      expect((await readdir(root)).some((name) => name.startsWith(".cogitate-update-"))).toBe(false);
    });
  });
  test("missing or duplicate checksums preserve original", async () => {
    await fixture(async (_root, executable, bytes) => {
      for (const sums of ["", downloads(bytes)[prefix + "SHA256SUMS.txt"]!.toString().repeat(2)]) {
        const files = { ...downloads(bytes), [prefix + "SHA256SUMS.txt"]: sums };
        await expect(update({ ...options, executable, fetch: mockRequest(release, files).request })).rejects.toThrow("no unique checksum");
        expect(await Bun.file(executable).text()).toBe("original binary");
      }
    });
  });
  test("failed download preserves original", async () => {
    await fixture(async (_root, executable, bytes) => {
      const files = downloads(bytes);
      delete files[prefix + archive];
      await expect(update({ ...options, executable, fetch: mockRequest(release, files).request })).rejects.toThrow("HTTP 404");
      expect(await Bun.file(executable).text()).toBe("original binary");
    });
  });
  test("invalid archive preserves original", async () => {
    await fixture(async (_root, executable) => {
      const bytes = new TextEncoder().encode("not an archive");
      await expect(update({ ...options, executable, fetch: mockRequest(release, downloads(bytes)).request })).rejects.toThrow("could not extract");
      expect(await Bun.file(executable).text()).toBe("original binary");
    });
  });
  test("wrong executable version preserves original", async () => {
    await fixture(async (_root, executable, bytes) => {
      await expect(update({ ...options, executable, fetch: mockRequest(release, downloads(bytes)).request })).rejects.toThrow("version check");
      expect(await Bun.file(executable).text()).toBe("original binary");
    }, "0.1.0");
  });
});

describe("update CLI", () => {
  test("a running compiled binary replaces itself using the default executable path", async () => {
    await fixture(async (root, executable, bytes) => {
      const archivePath = join(root, "download.tar.gz");
      await Bun.write(archivePath, bytes);
      const harness = join(root, "update-harness.ts");
      const updatePath = new URL("../src/update.ts", import.meta.url).pathname;
      await Bun.write(harness, `
import { update } from ${JSON.stringify(updatePath)};
const bytes = new Uint8Array(await Bun.file(${JSON.stringify(archivePath)}).arrayBuffer());
const files = ${JSON.stringify(downloads(bytes))};
await update({
  version: "0.2.0",
  target: "darwin-arm64",
  fetch: async (url) => {
    if (url.endsWith("/releases/latest")) return Response.json(${JSON.stringify(release)});
    if (url.endsWith(".tar.gz")) return new Response(bytes);
    return new Response(files[url]);
  },
});
`);
      const build = Bun.spawn([process.execPath, "build", harness, "--compile",
        "--define", "COGITATE_COMPILED=true", "--outfile", executable], { stdout: "pipe", stderr: "pipe" });
      const [,, built] = await Promise.all([
        new Response(build.stdout).text(), new Response(build.stderr).text(), build.exited,
      ]);
      expect(built).toBe(0);
      const proc = Bun.spawn([executable], { stdout: "pipe", stderr: "pipe" });
      const [output, error, code] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      expect(error).toBe("");
      expect(code).toBe(0);
      expect(output).toContain(`Updated cogitate to v0.3.0 at ${await realpath(executable)}`);
      const installed = Bun.spawn([executable, "--version"], { stdout: "pipe" });
      expect(await new Response(installed.stdout).text()).toBe("cogitate 0.3.0\n");
      expect(await installed.exited).toBe(0);
    });
  });
  test("help lists update and --check", async () => {
    const proc = Bun.spawn([process.execPath, "src/cli.ts", "update", "--help"], {
      cwd: new URL("..", import.meta.url).pathname, stdout: "pipe",
    });
    const help = await new Response(proc.stdout).text();
    expect(help).toContain("Usage: cogitate update [options]");
    expect(help).toContain("--check");
    expect(await proc.exited).toBe(0);
  });
  test("invalid arguments and source update fail clearly", async () => {
    for (const args of [["--wat"], ["file"], ["--output", "file"], []]) {
      const proc = Bun.spawn([process.execPath, "src/cli.ts", "update", ...args], {
        cwd: new URL("..", import.meta.url).pathname, stdout: "pipe", stderr: "pipe",
      });
      const error = await new Response(proc.stderr).text();
      expect(await proc.exited).toBe(2);
      expect(error).toContain(args.length ? "Usage: cogitate update" : "standalone binary");
    }
  });
});
