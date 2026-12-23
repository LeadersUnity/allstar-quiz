import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { parseQuestions, Quiz } from "../src/quiz.ts";
import { createQuizServer } from "../src/server.ts";
import { SseClient } from "./sse-client.ts";

const ADMIN = { Authorization: "Bearer secret" };
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

async function start(timeLimitSec = 10) {
  const quiz = new Quiz(parseQuestions([{ text: "Q1", choices: ["a", "b"], answer: 0, timeLimitSec }]));
  const app = createQuizServer({
    quiz,
    adminToken: "secret",
    publicDir: new URL("../public", import.meta.url).pathname,
    images: new Map([["/images/x", { body: Buffer.from("png"), type: "image/png", hash: "x" }]]),
  });
  await new Promise<void>((resolve) => app.server.listen(0, resolve));
  cleanups.push(() => app.close());
  const base = `http://localhost:${(app.server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers = {}) =>
    fetch(base + path, { method: "POST", body: JSON.stringify(body), headers });
  const sse = (path: string) => {
    const client = new SseClient(base + path);
    cleanups.unshift(() => client.close());
    return client;
  };
  return { get: (path: string) => fetch(base + path), post, sse };
}

test("a player sees the question, answers it and gets their result", async () => {
  const { post, sse } = await start();
  const { token } = await (await post("/api/join", { name: "p" })).json();
  const player = sse(`/api/events?token=${token}`);
  assert.equal((await player.next("state")).phase, "lobby");

  await post("/api/admin/next", {}, ADMIN);
  assert.equal((await player.next("state")).question.text, "Q1");
  assert.equal((await post("/api/answer", { token, index: 0, choice: 0 })).status, 200);

  await post("/api/admin/close", {}, ADMIN);
  await post("/api/admin/reveal", {}, ADMIN);
  await player.next("me");
  await player.next("me");
  const me = await player.next("me");
  assert.deepEqual([me.correct, me.score, me.rank], [true, 1, 1]);
});

test("the QR code library is served as a browser module", async () => {
  const { get } = await start();
  const res = await get("/vendor/qrcode.mjs");
  assert.equal(res.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.match(await res.text(), /export default qrcode/);
});

test("the questions' images are served at their URLs", async () => {
  const { get } = await start();
  const res = await get("/images/x");
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(await res.text(), "png");
});

test("admin actions require the admin token", async () => {
  const { post } = await start();
  assert.equal((await post("/api/admin/next", {}, { Authorization: "Bearer wrong" })).status, 401);
});

test("a stream for an unknown token tells the client to forget it", async () => {
  const { sse } = await start();
  assert.equal(await sse("/api/events?token=unknown").next("forget"), null);
});

test("an open question closes by itself when its time is up", async () => {
  const { post, sse } = await start(0.05);
  const screen = sse("/api/events");
  assert.equal((await screen.next("state")).phase, "lobby");
  await post("/api/admin/next", {}, ADMIN);
  assert.equal((await screen.next("state")).phase, "open");
  assert.equal((await screen.next("state")).phase, "closed");
});

test("screens get one progress update for a burst of joins", async () => {
  const { post, sse } = await start();
  const screen = sse("/api/events");
  await screen.next("state");
  await Promise.all(["a", "b", "c"].map((name) => post("/api/join", { name })));
  assert.deepEqual(await screen.next("progress"), { players: 3, answered: 0 });
});
