import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
// Embedded as files so the compiled binary carries the engine without node_modules.
import loaderAsset from "../../node_modules/@ladybugdb/wasm-core/nodejs/lbug/lbug_wasm.js" with { type: "file" };
import wasmAsset from "../../node_modules/@ladybugdb/wasm-core/nodejs/lbug/lbug_wasm.wasm" with { type: "file" };
import enginePkg from "../../node_modules/@ladybugdb/wasm-core/package.json";
import { contextHome } from "../store";

/**
 * Emscripten's pthread bridge only listens on parentPort when a worker has no global postMessage.
 * Bun 1.4 workers have one but deliver parent messages only to parentPort, so workers never start
 * (oven-sh/bun#41825). Always using parentPort matches what the bridge does under Node.
 */
const WORKER_GUARD = 'if(!globalThis.postMessage){parentPort.on("message"';
const WORKER_FIX = 'if(true){parentPort.on("message"';

export const ENGINE_VERSION: string = enginePkg.version;

export type Row = Record<string, unknown>;
export type Params = Record<string, string | number | boolean | null | string[]>;

export interface Graph {
  query(cypher: string, params?: Params): Row[];
  close(): void;
}

let modulePromise: Promise<any> | null = null;

/** Writes the engine to disk once per version; pthread workers must load it from a real file. */
async function extractEngine(): Promise<string> {
  const dir = join(contextHome(), "engine", `lbug-${ENGINE_VERSION}`);
  const loader = join(dir, "lbug_wasm.cjs");
  const wasm = join(dir, "lbug_wasm.wasm");
  const expected = Bun.file(wasmAsset).size;
  if (existsSync(loader) && Bun.file(wasm).size === expected) return loader;

  const source = await Bun.file(loaderAsset).text();
  if (!source.includes(WORKER_GUARD)) throw new Error(`unrecognized graph engine loader (lbug ${ENGINE_VERSION})`);
  const tmp = `${dir}.tmp-${process.pid}`;
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  await Bun.write(join(tmp, "lbug_wasm.cjs"), source.replace(WORKER_GUARD, WORKER_FIX));
  await Bun.write(join(tmp, "lbug_wasm.wasm"), Bun.file(wasmAsset));
  await rm(dir, { recursive: true, force: true });
  try {
    await rename(tmp, dir);
  } catch (e) {
    // Another process finished first.
    await rm(tmp, { recursive: true, force: true });
    if (!existsSync(loader)) throw e;
  }
  return loader;
}

function loadModule(): Promise<any> {
  modulePromise ??= extractEngine().then((loader) => {
    const factory = createRequire(loader)(loader);
    return factory();
  });
  modulePromise.catch(() => { modulePromise = null; });
  return modulePromise;
}

/** Opens (creating if needed) a graph database file. Queries run synchronously on the calling thread. */
export async function openGraph(path: string): Promise<Graph> {
  const lbug = await loadModule();
  const defaults = new lbug.SystemConfig();
  const config = new lbug.SystemConfig(64 * 1024 * 1024, 1, true, false, defaults.maxDBSize, true, 16 * 1024 * 1024);
  defaults.delete();
  let db: any;
  try {
    db = new lbug.Database(path, config);
  } finally {
    config.delete();
  }
  const conn = new lbug.Connection(db);
  let closed = false;

  const take = (result: any): Row[] => {
    try {
      if (!result.isSuccess()) throw new Error(result.getErrorMessage());
      return result.getAsJsArrayOfObjects() as Row[];
    } finally {
      result.delete();
    }
  };

  return {
    query(cypher, params) {
      if (closed) throw new Error("graph is closed");
      if (!params || Object.keys(params).length === 0) return take(conn.query(cypher));
      const stmt = conn.prepare(cypher);
      try {
        if (!stmt.isSuccess()) throw new Error(stmt.getErrorMessage());
        return take(conn.execute(stmt, Object.entries(params).map(([name, value]) => ({ name, value }))));
      } finally {
        stmt.delete();
      }
    },
    close() {
      if (closed) return;
      closed = true;
      conn.delete();
      db.delete();
    },
  };
}
