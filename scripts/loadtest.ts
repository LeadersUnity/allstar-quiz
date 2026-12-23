// Simulates a full room: every player holds an event stream, then all answer the same question at once.
// It resets the quiz first, so never point it at a running event. The first question must not be an ordering one.
//
//   ADMIN_TOKEN=... [BASE_URL=http://localhost:3000] [PLAYERS=300] node scripts/loadtest.ts

import { SseClient } from "../test/sse-client.ts";

const base = process.env.BASE_URL ?? "http://localhost:3000";
const players = Number(process.env.PLAYERS ?? 300);
const admin = { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` };

const post = (path: string, body: unknown, headers = {}) =>
  fetch(base + path, { method: "POST", body: JSON.stringify(body), headers });

function report(label: string, ms: number[]): void {
  ms.sort((a, b) => a - b);
  const at = (p: number) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))].toFixed(0);
  console.log(`${label}: n=${ms.length} p50=${at(0.5)}ms p99=${at(0.99)}ms max=${at(1)}ms`);
}

// Time from `start` until each promise settles.
async function timings(start: number, tasks: Promise<unknown>[]): Promise<number[]> {
  return Promise.all(tasks.map((t) => t.then(() => performance.now() - start)));
}

if ((await post("/api/admin/reset", {}, admin)).status !== 200) throw new Error("reset failed: check ADMIN_TOKEN");

let start = performance.now();
const tokens: string[] = await Promise.all(
  Array.from({ length: players }, async (_, i) => (await (await post("/api/join", { name: `p${i}` })).json()).token),
);
console.log(`join ${players} players: ${(performance.now() - start).toFixed(0)}ms`);

const streams = tokens.map((token) => new SseClient(`${base}/api/events?token=${token}`));
await Promise.all(streams.map((s) => s.next("me")));

start = performance.now();
await post("/api/admin/next", {}, admin);
report("question reaches every player", await timings(start, streams.map((s) => s.next("state"))));

start = performance.now();
const answers = tokens.map((token, i) => post("/api/answer", { token, index: 0, choice: i % 2 }));
report("answer round trip (all at once)", await timings(start, answers));
const failed = (await Promise.all(answers)).filter((r) => r.status !== 200).length;
console.log(`failed answers: ${failed}`);

await post("/api/admin/close", {}, admin);
start = performance.now();
await post("/api/admin/reveal", {}, admin);
const results = streams.map(async (s) => {
  while ((await s.next("me")).correct === null);
});
report("result reaches every player", await timings(start, results));

streams.forEach((s) => s.close());
