import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { EOL, homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const root = resolve(process.env.DRAFT_DESK_ROOT ?? join(homedir(), ".claude", "drafts"));
mkdirSync(root, { recursive: true });
const ROOT = realpathSync(root);
const PORT = Number(process.env.DRAFT_DESK_PORT ?? "8772");
const DIST = join(dirname(realpathSync(import.meta.filename)), "web", "dist");
const AUTHOR = process.env.DRAFT_DESK_AUTHOR ?? "使用者";

// 存檔與監看用同步的 Git 指令，避免兩者交錯修改 index。
let gitAvailable = true;
const gitEnv = {
  ...process.env, GIT_AUTHOR_EMAIL: "draft-desk@localhost", GIT_COMMITTER_EMAIL: "draft-desk@localhost",
  GIT_COMMITTER_NAME: "draft-desk", GIT_LITERAL_PATHSPECS: "1",
};

function git(...args: string[]): string {
  if (!gitAvailable) return "";
  const result = spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8", env: gitEnv, windowsHide: true });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    gitAvailable = false;
    console.error("提示：找不到 git，草稿仍會存檔，版本紀錄已停用。");
    return "";
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout;
}

function commitChanges(source: string, paths: string[]) {
  if (!gitAvailable) return;
  git("add", "-A", "--", ...paths);
  const changed = git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
  if (!changed.length) return;
  const names = changed.slice(0, 5).join("、") + (changed.length > 5 ? "…" : "");
  git("commit", "-q", "--author", `${source} <draft-desk@localhost>`, "-m", `${source}：${names}`);
}

function gitInit() {
  git("--version");
  if (!gitAvailable) return;
  if (!existsSync(join(ROOT, ".git"))) git("init", "-q");
  const ignore = join(ROOT, ".gitignore");
  if (!existsSync(ignore)) {
    writeFileSync(ignore, ["*", "!*/", "!*.md", "!.gitignore", "*.md.tmp", ""].join(EOL), "utf8");
  }
  commitChanges("初始匯入", ["."]);
}

function watchExternal() {
  try {
    if (git("status", "--porcelain").trim()) commitChanges("外部修改", ["."]);
  } catch (error) {
    console.error(`watch_external: ${(error as Error).message}`);
  }
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return Boolean(rel) && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function resolveWithin(root: string, name: string): string | undefined {
  if (name.includes("\0")) return;
  const path = resolve(root, name);
  // 編輯頁可以先載入，API 再回報草稿是否存在。
  const resolved = existsSync(path) ? realpathSync(path) : path;
  if (isWithin(root, resolved)) return resolved;
}

function resolveDoc(name: string): string | undefined {
  const path = resolveWithin(ROOT, name);
  if (path && extname(path) === ".md") return path;
}

function relativeName(path: string): string {
  return relative(ROOT, path).split(sep).join("/");
}

function readText(path: string): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path)).replace(/\r\n?/g, "\n");
}

function mtime(path: string): string {
  return statSync(path, { bigint: true }).mtimeNs.toString();
}

function ago(ms: number): string {
  const seconds = (Date.now() - ms) / 1000;
  if (seconds < 60) return "剛剛";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分鐘前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小時前`;
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)} 天前`;
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
}

function docUrl(name: string): string {
  // 與 urllib.parse.quote 一樣保留子資料夾的斜線。
  return name.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, char =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase(),
  )).join("/");
}

function send(req: IncomingMessage, res: ServerResponse, status: number, data: string | Buffer, type = "text/html; charset=utf-8") {
  console.error(`${req.socket.remoteAddress} "${req.method} ${req.url} HTTP/${req.httpVersion}" ${status} -`);
  res.writeHead(status, {
    "Content-Type": type, "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(data), Connection: "close",
  });
  res.end(data);
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, data: Record<string, string>) {
  const fields = Object.entries(data).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  send(req, res, status, `{${fields.join(", ")}}`, "application/json; charset=utf-8");
}

const mimeTypes: Record<string, string> = {
  ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/vnd.microsoft.icon", ".json": "application/json",
  ".txt": "text/plain", ".woff": "font/woff", ".woff2": "font/woff2",
};

function serveStatic(req: IncomingMessage, res: ServerResponse, name: string) {
  const dist = realpathSync(DIST);
  const file = resolveWithin(dist, name);
  if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return send(req, res, 404, "not found（前端還沒打包？到 web/ 跑 pnpm build）");
  }
  const mime = mimeTypes[extname(file).toLowerCase()] ?? "application/octet-stream";
  const type = mime.startsWith("text/") ? mime + "; charset=utf-8" : mime;
  send(req, res, 200, readFileSync(file), type);
}

function* listDrafts(dir: string): Generator<{ file: string; modified: number }> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* listDrafts(file);
    } else if (extname(entry.name) === ".md" && resolveDoc(file)) {
      const info = statSync(file, { throwIfNoEntry: false });
      if (info?.isFile()) yield { file, modified: info.mtimeMs };
    }
  }
}

function indexPage() {
  const files = [...listDrafts(ROOT)].sort((a, b) => b.modified - a.modified);
  let totalNotes = 0;
  const rows = files.map(({ file, modified }) => {
    const name = relativeName(file);
    const text = readText(file);
    const notes = text.split("<!-- @comment:").length - 1;
    totalNotes += notes;
    const title = text.split("\n").find(line => line.startsWith("# "))?.slice(2).trim() ?? "";
    const badge = notes ? `<span class="pw-pill is-note">💬 ${notes} 則註解</span>` : "";
    const heading = escapeHtml(title || name.slice(0, -3));
    const sub = title ? escapeHtml(name) : "";
    return `<li><a class="pw-card doc" href="/d/${docUrl(name)}">
<span class="doc-main"><span class="doc-title">${heading}</span><span class="doc-sub">${sub}</span></span>
<span class="doc-meta">${badge}<span class="doc-time">${ago(modified)}</span></span></a></li>`;
  });
  const body = rows.join("\n") || "<li class='empty pw-card'>還沒有草稿。請 Claude 用 draft-desk 寫一份，就會出現在這裡。</li>";
  const summary = `${files.length} 份草稿` + (totalNotes ? `・${totalNotes} 則註解待處理` : "");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>草稿桌</title>
<link rel="stylesheet" href="/powei.css">
<style>
.wrap{max-width:760px;margin:0 auto;padding:56px 20px 96px}
h1{font-size:clamp(30px,6vw,42px);font-weight:900;letter-spacing:-.03em;line-height:1.1;margin:10px 0 0}
.lede{margin:12px 0 0;color:var(--ink-secondary);font-size:16px}
ul{list-style:none;padding:0;margin:28px 0 0;display:flex;flex-direction:column;gap:10px}
.doc{display:flex;align-items:center;gap:16px;padding:16px 20px}
.doc-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.doc-title{font-weight:800;font-size:16.5px;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.doc-sub{font-size:12.5px;color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.doc-meta{flex:none;display:flex;align-items:center;gap:10px}
.doc-time{font-size:12.5px;color:var(--ink-muted);font-variant-numeric:tabular-nums;min-width:4.5em;text-align:right}
a.doc:hover .doc-title{color:var(--pink-active)}
.empty{color:var(--ink-secondary)}
@media (max-width:560px){.wrap{padding-top:36px}.doc{flex-direction:column;align-items:flex-start;gap:8px;padding:14px 16px}
.doc-main{width:100%}.doc-title{white-space:normal}.doc-meta{width:100%;justify-content:space-between}.doc-time{text-align:left;min-width:0}}
</style>
</head><body><div class="wrap">
<span class="pw-eyebrow">Draft desk</span>
<h1>草稿桌</h1>
<div class="pw-rule"></div>
<p class="lede">${summary}。點進去直接改字、留註解給 Claude，改完自動存檔並記一版。</p>
<ul>${body}</ul>
</div></body></html>`;
}

async function readSave(req: IncomingMessage): Promise<{ text: string; base_mtime?: string; force?: boolean }> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
  if (typeof body?.text !== "string") throw new Error("text");
  return body;
}

const server = createServer(async (req, res) => {
  // 保留原始路徑供 resolveWithin 檢查，避免 URL 解析先折疊 ..。
  const target = (req.url ?? "").split("#", 1)[0];
  const separator = target.indexOf("?");
  const path = separator === -1 ? target : target.slice(0, separator);
  try {
    if (req.method === "GET") {
      if (path === "/") return send(req, res, 200, indexPage());
      if (path.startsWith("/d/")) {
        if (!resolveDoc(decodeURIComponent(path.slice(3)))) return send(req, res, 404, "not found");
        const page = readText(join(DIST, "index.html"));
        const author = JSON.stringify(AUTHOR).replaceAll("</", "<\\/");
        const inject = `<script>window.DRAFT_DESK_AUTHOR=${author}</script></head>`;
        return send(req, res, 200, page.replace("</head>", () => inject));
      }
      if (path === "/powei.css" || path.startsWith("/assets/")) {
        return serveStatic(req, res, path.slice(1));
      }
    } else if (req.method !== "PUT") {
      return send(req, res, 501, `Unsupported method ('${req.method}')\n`);
    }
    if (path !== "/api/doc") return send(req, res, 404, "not found");

    const query = new URLSearchParams(separator === -1 ? "" : target.slice(separator + 1));
    const name = query.getAll("name").find(Boolean) ?? "";
    const file = resolveDoc(name);
    if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return sendJson(req, res, 404, { error: "not found" });
    }
    if (req.method === "GET") return sendJson(req, res, 200, { text: readText(file), mtime: mtime(file) });

    let body;
    try {
      body = await readSave(req);
    } catch {
      return sendJson(req, res, 400, { error: "bad request" });
    }
    const current = mtime(file);
    if (body.base_mtime !== current && !body.force) {
      return sendJson(req, res, 409, { error: "conflict", mtime: current });
    }
    const rel = relativeName(file);
    commitChanges("外部修改", [rel]);
    const temp = `${file}.${randomUUID()}.md.tmp`;
    try {
      writeFileSync(temp, body.text.replaceAll("\n", EOL), { encoding: "utf8", flag: "wx" });
      const beforeReplace = mtime(file);
      if (body.base_mtime !== beforeReplace && !body.force) {
        return sendJson(req, res, 409, { error: "conflict", mtime: beforeReplace });
      }
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    try {
      commitChanges(`${AUTHOR}（頁面）`, [rel]);
    } catch (error) {
      console.error(`commit failed: ${(error as Error).message}`);
    }
    sendJson(req, res, 200, { mtime: mtime(file) });
  } catch (error) {
    if (error instanceof URIError) return send(req, res, 404, "not found");
    console.error((error as Error).message);
    send(req, res, 500, "internal server error");
  }
});

gitInit();
if (gitAvailable) setInterval(watchExternal, 2000).unref();
server.listen(PORT, "127.0.0.1");
