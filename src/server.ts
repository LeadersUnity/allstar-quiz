import { createHash, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { frame, Hub } from "./hub.ts";
import { type Quiz, QuizError } from "./quiz.ts";

export type Options = {
  quiz: Quiz;
  adminToken: string;
  publicDir: string;
  // Called after every state change, e.g. to persist a snapshot.
  onChange?: () => void;
  now?: () => number;
};

// Answer and join counts reach the screen at most this often, however fast answers arrive.
const PROGRESS_INTERVAL_MS = 500;
const MAX_BODY_BYTES = 1024;

const PAGES: Record<string, string> = { "/": "play.html", "/screen": "screen.html", "/admin": "admin.html" };
// Browser modules served straight from node_modules, keyed by the path pages import them from.
const VENDOR: Record<string, string> = { "/vendor/qrcode.mjs": "qrcode-generator" };
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
};

type StaticFile = { body: Buffer; type: string; etag: string };

function loadFile(path: string): StaticFile {
  const body = readFileSync(path);
  const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
  return { body, type: CONTENT_TYPES[extname(path)] ?? "application/octet-stream", etag };
}

// Static files are small and few: read them once and answer repeat visits with 304.
function loadStatic(dir: string): Map<string, StaticFile> {
  const byName = new Map<string, StaticFile>();
  for (const name of readdirSync(dir)) byName.set(name, loadFile(join(dir, name)));
  const byPath = new Map<string, StaticFile>();
  for (const [name, file] of byName) byPath.set(`/${name}`, file);
  for (const [path, name] of Object.entries(PAGES)) {
    const file = byName.get(name);
    if (file) byPath.set(path, file);
  }
  for (const [path, specifier] of Object.entries(VENDOR)) {
    byPath.set(path, loadFile(fileURLToPath(import.meta.resolve(specifier))));
  }
  return byPath;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new QuizError(413, "body too large");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (typeof body === "object" && body !== null) return body;
  } catch {}
  throw new QuizError(400, "invalid JSON");
}

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

export function createQuizServer({ quiz, adminToken, publicDir, onChange, now = Date.now }: Options) {
  const files = loadStatic(publicDir);
  const hub = new Hub();
  const adminDigest = digest(adminToken);
  let closeTimer: NodeJS.Timeout | undefined;
  let progressTimer: NodeJS.Timeout | undefined;

  // Serialize the shared state once for all clients, then send each player only their own result.
  function publish(): void {
    const state = frame("state", quiz.publicState(now()));
    const standings = new Map(quiz.standings().map((s) => [s.id, s]));
    for (const client of hub.clients) {
      hub.send(client, state);
      if (client.token === null) continue;
      const player = quiz.players.get(client.token);
      hub.send(client, player ? frame("me", quiz.playerState(player, standings.get(player.id))) : frame("forget", null));
    }
    onChange?.();
  }

  // Coalesce bursts of joins and answers into one update for screens, not one per request.
  function scheduleProgress(): void {
    onChange?.();
    if (progressTimer) return;
    progressTimer = setTimeout(() => {
      progressTimer = undefined;
      const progress = frame("progress", { players: quiz.players.size, answered: quiz.answeredCount() });
      hub.broadcast(progress, (c) => c.token === null);
    }, PROGRESS_INTERVAL_MS);
  }

  function armCloseTimer(): void {
    clearTimeout(closeTimer);
    if (quiz.phase !== "open") return;
    const index = quiz.index;
    closeTimer = setTimeout(() => {
      if (quiz.phase !== "open" || quiz.index !== index) return;
      quiz.close();
      publish();
    }, quiz.closesAt - now());
  }

  function isAdmin(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? "";
    return header.startsWith("Bearer ") && timingSafeEqual(digest(header.slice(7)), adminDigest);
  }

  const adminActions: Record<string, () => void> = {
    next: () => quiz.open(now()),
    close: () => quiz.close(),
    reveal: () => quiz.reveal(),
    ranking: () => quiz.toggleRanking(),
    reset: () => quiz.reset(),
  };

  function events(res: ServerResponse, token: string | null): void {
    const client = hub.add(res, token);
    hub.send(client, frame("state", quiz.publicState(now())));
    if (token === null) return;
    const player = quiz.players.get(token);
    if (!player) {
      hub.send(client, frame("forget", null));
      res.end();
      return;
    }
    const standing = quiz.standings().find((s) => s.id === player.id);
    hub.send(client, frame("me", quiz.playerState(player, standing)));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (req.method === "GET") {
      if (path === "/api/events") return events(res, url.searchParams.get("token"));
      if (path === "/healthz") return json(res, 200, { ok: true });
      if (path === "/api/admin/questions") {
        if (!isAdmin(req)) return json(res, 401, { error: "unauthorized" });
        return json(res, 200, quiz.questions);
      }
      const file = files.get(path);
      if (file) {
        const headers = { "Content-Type": file.type, "Cache-Control": "no-cache", ETag: file.etag };
        if (req.headers["if-none-match"] === file.etag) {
          res.writeHead(304, headers);
          res.end();
        } else {
          res.writeHead(200, headers);
          res.end(file.body);
        }
        return;
      }
    }

    if (req.method === "POST") {
      if (path === "/api/join") {
        const { name } = await readJson(req);
        const player = quiz.join(String(name ?? ""));
        scheduleProgress();
        return json(res, 200, { token: player.token, id: player.id, name: player.name });
      }
      if (path === "/api/answer") {
        const { token, index, choice } = await readJson(req);
        const player = quiz.players.get(String(token));
        if (!player) return json(res, 401, { error: "unknown player" });
        const answer = quiz.answer(player, Number(index), Number(choice), now());
        scheduleProgress();
        return json(res, 200, answer);
      }
      const action = adminActions[path.match(/^\/api\/admin\/(\w+)$/)?.[1] ?? ""];
      if (action) {
        if (!isAdmin(req)) return json(res, 401, { error: "unauthorized" });
        action();
        armCloseTimer();
        publish();
        return json(res, 200, { ok: true });
      }
    }

    json(res, 404, { error: "not found" });
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof QuizError) return json(res, err.status, { error: err.message });
      console.error(err);
      json(res, 500, { error: "internal error" });
    });
  });
  // Outlive the 60 s ALB idle timeout, so the load balancer, not Node, closes idle connections (avoids 502s).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  armCloseTimer();

  return {
    server,
    close(): void {
      clearTimeout(closeTimer);
      clearTimeout(progressTimer);
      hub.close();
      server.close();
    },
  };
}
