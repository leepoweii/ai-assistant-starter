import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { EOL } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const SKILL = dirname(dirname(realpathSync(import.meta.filename)));
const ASSETS = join(SKILL, "assets");
const LOOPBACK = "127.0.0.1";
const MAX_BODY = 1_000_000;
const OTHER = "其他";
const usage = `usage: serve.ts [-h] --out OUT [--port PORT] [--host HOST]
                [--timeout-hours TIMEOUT_HOURS]
                questions`;
const help = `${usage}

問題頁：送出後寫答案檔並結束

positional arguments:
  questions

options:
  -h, --help            show this help message and exit
  --out OUT             答案檔寫到這個資料夾
  --port PORT           0＝隨機
  --host HOST           印出網址用的主機名（預設取 tailscale 的 DNSName）
  --timeout-hours TIMEOUT_HOURS`;

type Question = { key: string; text: string; options: string[]; recommended?: number };
type Questions = { id: string; title: string; sections: { questions: Question[] }[] };

function parseCommandLine() {
  const options = {
    help: { type: "boolean", short: "h" },
    out: { type: "string" },
    port: { type: "string", default: "0" },
    host: { type: "string" },
    "timeout-hours": { type: "string" },
  } as const;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const [flag] = args[i].split("=", 1);
    if (!flag.startsWith("--")) continue;
    const matches = Object.keys(options).filter(name => name.startsWith(flag.slice(2)));
    if (matches.length === 1) args[i] = "--" + matches[0] + args[i].slice(flag.length);
    if ((args[i] === "--port" || args[i] === "--timeout-hours") && /^-\d|^-\.\d/.test(args[i + 1] ?? "")) {
      args.splice(i, 2, args[i] + "=" + args[i + 1]);
    }
  }

  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  if (values.help) {
    console.log(help);
    return;
  }
  const missing = [positionals.length === 0 && "questions", values.out === undefined && "--out"].filter(Boolean);
  if (missing.length) throw new Error(`the following arguments are required: ${missing.join(", ")}`);
  if (positionals.length > 1) throw new Error(`unrecognized arguments: ${positionals.slice(1).join(" ")}`);
  const port = Number(values.port);
  if (!/^[+-]?\d+$/.test(values.port.trim())) {
    throw new Error(`argument --port: invalid int value: '${values.port}'`);
  }
  const hoursArg = values["timeout-hours"];
  const hours = Number(hoursArg ?? 24);
  if (hoursArg !== undefined && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(hoursArg.trim()) || !Number.isFinite(hours))) {
    throw new Error(`argument --timeout-hours: invalid float value: '${hoursArg}'`);
  }
  return {
    questions: positionals[0], out: resolve(values.out!), host: values.host, port, hours,
    hoursLabel: hoursArg === undefined ? "24" : formatHours(hours),
  };
}

function formatHours(hours: number): string {
  if (Object.is(hours, -0)) return "-0.0";
  const magnitude = Math.abs(hours);
  if ((magnitude > 0 && magnitude < 0.0001) || magnitude >= 1e16) {
    return hours.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  }
  return Number.isInteger(hours) ? hours.toFixed(1) : String(hours);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function loadQuestions(path: string): Questions {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`讀不到題目 ${path}：${(error as Error).message}`);
  }
  for (const key of ["id", "title", "sections"]) {
    if (!isRecord(data) || !Object.hasOwn(data, key)) throw new Error(`題目缺少 ${key}`);
  }
  const questions = data as Questions;
  if (!Array.isArray(questions.sections)) throw new Error("題目的 sections 必須是陣列");
  const seen = new Set<string>();
  for (const section of questions.sections) {
    if (!Array.isArray(section?.questions)) throw new Error("每節的 questions 必須是陣列");
    for (const question of section.questions) {
      const key = question?.key;
      if (typeof key !== "string" || !key || key === "note" || seen.has(key)) {
        const label = typeof key === "string" ? `'${key}'` : "None";
        throw new Error(`題目 key 缺少、重複或用了保留字 note：${label}`);
      }
      seen.add(key);
      if (!Array.isArray(question.options) || !question.options.length) throw new Error(`${key} 沒有選項`);
      const recommended = question.recommended === undefined ? 0 : question.recommended;
      if (!Number.isInteger(recommended) || recommended < 0 || recommended >= question.options.length) {
        throw new Error(`${key} 的 recommended 超出選項範圍`);
      }
    }
  }
  return questions;
}

function asset(name: string): Buffer {
  const path = join(ASSETS, name);
  if (existsSync(path)) return readFileSync(path);
  console.error(`警告：找不到 ${name}（找過 ${ASSETS}），頁面會沒有樣式`);
  return Buffer.alloc(0);
}

function tailnetName(): string {
  try {
    const { stdout } = spawnSync("tailscale", ["status", "--json"], {
      encoding: "utf8", timeout: 5_000, windowsHide: true,
    });
    return JSON.parse(stdout).Self.DNSName.replace(/\.+$/, "");
  } catch {
    return "";
  }
}

async function forwardFromTailnet(port: number): Promise<ChildProcess | undefined> {
  // 前景 Serve 跟著子程序的連線存續，結束時自動撤下轉送。
  const child = spawn("tailscale", ["serve", `--tcp=${port}`, `tcp://${LOOPBACK}:${port}`], {
    stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  const ready = await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => finish(false), 5_000);
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      resolve(ready);
    };
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output = (output + chunk).slice(-4096);
      if (output.includes("Press Ctrl+C to exit.")) finish(true);
    });
    child.once("error", () => finish(false));
    child.once("exit", () => finish(false));
  });
  if (ready) return child;
  child.kill();
}

function timestamp(): string {
  const now = new Date();
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${local}${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function commentText(value: unknown): string {
  if (value === true) return "True";
  return String(value || "").trim();
}

function build(data: Questions, answers: Record<string, unknown>, note: string, comments: Record<string, unknown>) {
  const result: Record<string, unknown> = Object.create(null);
  const keptComments: Record<string, string> = Object.create(null);
  const changed: string[] = [];
  const changedLines: string[] = [], commentedLines: string[] = [], unchangedLines: string[] = [];
  for (const { questions } of data.sections) {
    for (const { key, text, options, recommended = 0 } of questions) {
      const rec = options[recommended];
      const answer = Object.hasOwn(answers, key) ? answers[key] : undefined;
      const value = answer === OTHER || options.includes(answer as string) ? answer : rec;
      result[key] = value;
      const isChanged = value !== rec;
      let line = `[${key}] ${text} → ${value}${isChanged ? "（改）" : ""}`;
      const comment = Object.hasOwn(comments, key) ? commentText(comments[key]) : "";
      if (comment) {
        keptComments[key] = comment;
        line += "\n    ↳ 補充：" + comment.replaceAll("\n", "\n      ");
      }
      if (isChanged) {
        changed.push(key);
        changedLines.push(line);
      } else if (comment) {
        commentedLines.push(line);
      } else {
        unchangedLines.push(line);
      }
    }
  }
  const obj = { id: data.id, title: data.title, answers: result, changed, comments: keptComments, note, submitted_at: timestamp() };
  const lines = [
    `${data.title}答案（${data.id}）`, `改了 ${changed.length} 題，補充 ${Object.keys(keptComments).length} 題`,
    ...changedLines, ...commentedLines, ...unchangedLines,
  ];
  if (note) lines.push(`補充：${note}`);
  return { obj, text: lines.join("\n") + "\n" };
}

async function readSubmission(req: IncomingMessage) {
  if (Number(req.headers["content-length"]) > MAX_BODY) throw new Error("too large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("too large");
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(size ? new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) : "{}");
  if (!isRecord(body)) throw new Error("body");
  const answers = body.answers || {};
  const comments = body.comments || {};
  if (!isRecord(answers) || !isRecord(comments)) throw new Error("answers or comments");
  return { answers, comments, note: commentText(body.note) };
}

function send(req: IncomingMessage, res: ServerResponse, status: number, content: string | Buffer, type = "text/plain") {
  console.error(`[ask-page] ${req.socket.remoteAddress} "${req.method} ${req.url} HTTP/${req.httpVersion}" ${status} -`);
  res.writeHead(status, {
    "Content-Type": `${type}; charset=utf-8`, "Content-Length": Buffer.byteLength(content),
    "Cache-Control": "no-store", Connection: "close",
  });
  res.end(content);
}

function writeText(path: string, text: string) {
  writeFileSync(path, text.replaceAll("\n", EOL), "utf8");
}

async function waitForTimeout(hours: number, signal: AbortSignal) {
  const end = performance.now() + hours * 3_600_000;
  while (performance.now() < end) {
    await delay(Math.min(2_147_483_647, end - performance.now()), undefined, { signal });
  }
  return false;
}

async function main(args: NonNullable<ReturnType<typeof parseCommandLine>>) {
  const data = loadQuestions(args.questions);
  mkdirSync(args.out, { recursive: true });
  const out = realpathSync(args.out);
  for (const file of ["answers.json", "answers.txt", "timeout"]) rmSync(join(out, file), { force: true });
  const answerFile = join(out, "answers.txt");
  const payload = JSON.stringify(data).replaceAll("</", "<\\/");
  const page = readFileSync(join(SKILL, "template.html"), "utf8").replace("/*__QUESTIONS__*/null", () => payload);
  const css = asset("powei.css"), js = asset("powei.js");
  const submitted = Promise.withResolvers<boolean>();
  let claimed = false;

  const server = createServer(async (req, res) => {
    const path = req.url?.split("?", 1)[0];
    if (req.method === "GET") {
      if (path === "/" || path === "/index.html") return send(req, res, 200, page, "text/html");
      if (path === "/powei.css") return send(req, res, 200, css, "text/css");
      if (path === "/powei.js") return send(req, res, 200, js, "text/javascript");
    } else if (req.method === "POST" && path === "/submit") {
      let submission;
      try {
        submission = await readSubmission(req);
      } catch {
        req.resume();
        return send(req, res, 400, '{"ok":false}', "application/json");
      }
      if (claimed) return send(req, res, 409, '{"ok":false,"error":"already submitted"}', "application/json");
      try {
        const { obj, text } = build(data, submission.answers, submission.note, submission.comments);
        writeText(join(out, "answers.json"), JSON.stringify(obj, null, 2) + "\n");
        writeText(answerFile, text);
        claimed = true;
      } catch (error) {
        console.error(`錯誤：${(error as Error).message}`);
        return send(req, res, 500, '{"ok":false}', "application/json");
      }
      // 等回應送出才關伺服器。
      res.once("finish", () => submitted.resolve(true));
      res.once("close", () => submitted.resolve(true));
      send(req, res, 200, '{"ok": true, "message": "已送出，可以關掉這頁"}', "application/json");
      if (res.destroyed) submitted.resolve(true);
      return;
    } else if (req.method !== "POST") {
      return send(req, res, 501, `Unsupported method ('${req.method}')\n`);
    }
    send(req, res, 404, "not found\n");
  });
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(args.port, LOOPBACK, listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;

  const host = args.host === LOOPBACK ? "" : tailnetName();
  let proxy: ChildProcess | undefined;
  const stop = () => {
    server.close();
    server.closeAllConnections();
    proxy?.kill();
  };
  const interrupt = (code: number) => {
    process.exitCode = code;
    stop();
    submitted.resolve(false);
  };
  process.once("SIGINT", () => interrupt(130));
  process.once("SIGTERM", () => interrupt(143));
  if (host) proxy = await forwardFromTailnet(port);
  if (process.exitCode) {
    stop();
    return;
  }
  console.log(`問題頁：http://${args.host || (proxy ? host : LOOPBACK)}:${port}/`);
  console.log(`本機：http://${LOOPBACK}:${port}/`);
  console.log(`答案會寫到：${answerFile}（PID ${process.pid}）`);

  const controller = new AbortController();
  const finished = await Promise.race([submitted.promise, waitForTimeout(args.hours, controller.signal)]);
  controller.abort();
  stop();
  if (process.exitCode) return;
  if (finished) {
    console.log(`已送出：${answerFile}`);
    return;
  }
  writeText(join(out, "timeout"), `${args.hoursLabel} 小時內沒有送出（${timestamp()}）\n`);
  console.error(`逾時：${args.hoursLabel} 小時內沒有送出`);
  process.exitCode = 2;
}

let args: ReturnType<typeof parseCommandLine> = undefined;
try {
  args = parseCommandLine();
} catch (error) {
  console.error(`${usage}\nserve.ts: error: ${(error as Error).message}`);
  process.exitCode = 2;
}
if (args) {
  try {
    await main(args);
  } catch (error) {
    console.error(`錯誤：${(error as Error).message}`);
    process.exitCode = 1;
  }
}
