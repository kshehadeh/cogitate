import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contextHome, ensureDir } from "../store";
import { startServer } from "./server";

declare const COGITATE_COMPILED: boolean;

interface State {
  pid: number;
  port: number;
  token: string;
}

const statePath = () => join(contextHome(), "server.json");
const logPath = () => join(contextHome(), "server.log");
const url = (port: number) => `http://127.0.0.1:${port}`;

function readState(): State | null {
  try {
    const state = JSON.parse(readFileSync(statePath(), "utf8")) as State;
    if (Number.isInteger(state.pid) && state.pid > 0 &&
        Number.isInteger(state.port) && state.port > 0 && state.port <= 65535 &&
        typeof state.token === "string" && /^[0-9a-f-]{36}$/.test(state.token)) return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new Error(`Invalid server state at ${statePath()}`);
}

async function request(state: State, action: "status" | "stop") {
  return fetch(`${url(state.port)}/_server/${action}`, {
    method: action === "stop" ? "POST" : "GET",
    headers: { authorization: `Bearer ${state.token}` },
    redirect: "error",
    signal: AbortSignal.timeout(750),
  });
}

async function running(state: State) {
  try {
    const response = await request(state, "status");
    return response.ok && ((await response.json()) as { pid?: number }).pid === state.pid;
  } catch {
    return false;
  }
}

function clearState(state: State) {
  if (readState()?.token === state.token) unlinkSync(statePath());
}

async function serve(port: number) {
  const token = randomUUID();
  const server = startServer({ port, token, shutdown: () => void shutdown() });
  const state = { pid: process.pid, port: server.port, token };
  const temp = `${statePath()}.${token}`;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    await server.stop();
    clearState(state);
    finish();
  }
  try {
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    try {
      linkSync(temp, statePath());
    } finally {
      unlinkSync(temp);
    }
  } catch (error) {
    await server.stop();
    throw error;
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(`Cogitate server running at ${url(server.port)}`);
  await finished;
  process.off("SIGINT", shutdown);
  process.off("SIGTERM", shutdown);
}

export async function runServer(port: number, foreground: boolean, entry: string) {
  await ensureDir(contextHome());
  const current = readState();
  if (current && await running(current)) {
    console.log(`Cogitate server already running at ${url(current.port)} (PID ${current.pid})`);
    return;
  }
  if (current) clearState(current);
  if (foreground) return serve(port);

  const compiled = typeof COGITATE_COMPILED !== "undefined" && COGITATE_COMPILED;
  const args = [...(compiled ? [] : [entry]), "server", "run", "--foreground", "--port", String(port)];
  const log = openSync(logPath(), "a", 0o600);
  const child = (() => {
    try {
      return spawn(process.execPath, args, { detached: true, stdio: ["ignore", log, log], windowsHide: true });
    } finally {
      closeSync(log);
    }
  })();
  let failed = false;
  child.once("error", () => { failed = true; });
  child.unref();
  for (let attempt = 0; attempt < 60 && !failed && child.exitCode === null; attempt++) {
    const state = readState();
    if (state && await running(state)) {
      console.log(`Cogitate server running at ${url(state.port)} (PID ${state.pid})`);
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error(`Cogitate server did not start. See ${logPath()}`);
}

export async function serverStatus(stop: boolean) {
  const state = readState();
  if (!state || !(await running(state))) {
    console.log("Cogitate server is not running");
    return;
  }
  if (!stop) {
    console.log(`Cogitate server running at ${url(state.port)} (PID ${state.pid})`);
    return;
  }
  const response = await request(state, "stop");
  if (!response.ok) throw new Error(`Could not stop Cogitate server (HTTP ${response.status})`);
  for (let attempt = 0; attempt < 60; attempt++) {
    if (readState()?.token !== state.token) {
      console.log("Cogitate server stopped");
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error("Timed out waiting for Cogitate server to stop");
}
