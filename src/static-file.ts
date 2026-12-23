import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

export type StaticFile = { body: Buffer; type: string; hash: string };

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export function loadFile(path: string): StaticFile {
  const body = readFileSync(path);
  const type = CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  return { body, type, hash: createHash("sha1").update(body).digest("base64url") };
}
