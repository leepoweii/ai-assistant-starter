import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const HERE = dirname(realpathSync(import.meta.filename));
const SKILL_DIR = dirname(HERE);
const APP = join(HERE, "app");
const LOOPBACK = "127.0.0.1";

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function findConfig(): string | undefined {
  const candidate = join(SKILL_DIR, "config.local.json");
  if (isFile(candidate)) return candidate;
}

async function up(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function tailscale(...args: string[]) {
  return spawnSync("tailscale", args, { encoding: "utf8", timeout: 10_000, windowsHide: true });
}

function tailnetHost(): string {
  try {
    return JSON.parse(tailscale("status", "--json").stdout).Self.DNSName.replace(/\.+$/, "");
  } catch {
    return "";
  }
}

function buildEditor(): boolean {
  if (isFile(join(APP, "web", "dist", "index.html"))) return true;
  const run = (...args: string[]) => {
    const [command, ...commandArgs] = process.platform === "win32"
      ? [process.env.ComSpec || "cmd.exe", "/d", "/c", "pnpm", ...args]
      : ["pnpm", ...args];
    return spawnSync(command, commandArgs, {
      cwd: join(APP, "web"), stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
    });
  };
  if (run("--version").status !== 0) {
    console.error("ERR_NO_DIST: 找不到打包好的編輯頁，重新打包需要 Node 22＋pnpm");
    return false;
  }
  return run("install", "--frozen-lockfile", "--ignore-scripts").status === 0 && run("build").status === 0;
}

function parsePort(value: string | number): number {
  const port = Number(value);
  if (!/^[+-]?\d+$/.test(String(value).trim()) || port < 1 || port > 65_535) {
    throw new Error(`埠無效：${value}`);
  }
  return port;
}

async function main(): Promise<number> {
  const config = findConfig();
  const cfg = config ? JSON.parse(readFileSync(config, "utf8")) : {};
  const author = process.env.DRAFT_DESK_AUTHOR || cfg.author_name || "使用者";
  if (author.includes("<")) {
    console.error(`ERR_PLACEHOLDER: ${config ?? "None"} 的 author_name 還沒填`);
    return 1;
  }
  const port = parsePort(process.env.DRAFT_DESK_PORT || cfg.local_port || 8772);
  const httpsPort = parsePort(cfg.https_port || 8493);
  const drafts = resolve(process.env.DRAFT_DESK_ROOT || join(homedir(), ".claude", "drafts"));
  const host = tailnetHost();
  const localUrl = `http://${LOOPBACK}:${port}/`;
  const url = host ? `https://${host}:${httpsPort}/` : localUrl;

  if (await up(localUrl)) {
    console.log(`草稿桌已在跑：${url}`);
    return 0;
  }
  if (!buildEditor()) return 1;

  mkdirSync(drafts, { recursive: true });
  const logPath = join(drafts, ".server.log");
  const log = openSync(logPath, "a");
  const env = { ...process.env, DRAFT_DESK_AUTHOR: author, DRAFT_DESK_ROOT: drafts, DRAFT_DESK_PORT: String(port) };
  const started = Promise.withResolvers<boolean>();
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [join(APP, "server.ts")], {
      env, detached: true, windowsHide: true, stdio: ["ignore", log, log],
    });
    child.once("spawn", () => started.resolve(true));
    child.once("error", () => started.resolve(false));
    child.unref();
  } finally {
    closeSync(log);
  }

  let listening = false;
  if (await started.promise) {
    for (let i = 0; i < 40; i++) {
      listening = await up(localUrl);
      if (listening || child.exitCode !== null) break;
      await delay(250);
    }
  }
  if (!listening) {
    child.kill();
    console.error(`ERR_START: 伺服器沒起來，看 ${logPath}`);
    return 1;
  }
  if (!host) {
    console.log(`草稿桌（只有本機，這台沒有登入 Tailscale）：${url}`);
    return 0;
  }
  if (!tailscale("serve", "status").stdout?.includes(`:${httpsPort}`)) {
    const result = tailscale("serve", "--bg", `--https=${httpsPort}`, localUrl.slice(0, -1));
    if (result.status !== 0) {
      console.log(`草稿桌（本機）：${localUrl}；接 tailnet 失敗：${result.stderr?.trim() ?? ""}`);
      return 0;
    }
  }
  console.log(`草稿桌：${url}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
