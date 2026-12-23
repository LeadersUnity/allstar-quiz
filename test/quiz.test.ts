import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuestions, Quiz } from "../src/quiz.ts";

const questions = parseQuestions([
  { text: "Q1", choices: ["a", "b"], answer: 0, timeLimitSec: 10 },
  { text: "Q2", choices: ["a", "b"], answer: 1, timeLimitSec: 10 },
]);

test("a player answers each question once, and only while it is open", () => {
  const quiz = new Quiz(questions);
  const p = quiz.join("p");
  assert.throws(() => quiz.answer(p, 0, 0, 0), /not open/);
  quiz.open(0);
  assert.throws(() => quiz.answer(p, 1, 0, 0), /not open/);
  assert.throws(() => quiz.answer(p, 0, 2, 0), /invalid choice/);
  assert.throws(() => quiz.answer(p, 0, 0, 10_001), /not open/);
  assert.deepEqual(quiz.answer(p, 0, 1, 300), { choice: 1, ms: 300 });
  assert.throws(() => quiz.answer(p, 0, 0, 400), /already answered/);
  assert.deepEqual(quiz.tally, [0, 1]);
});

test("standings rank by score, then by total time of correct answers", () => {
  const quiz = new Quiz(questions);
  const [slow, fast, tie, wrong] = ["slow", "fast", "tie", "wrong"].map((n) => quiz.join(n));
  quiz.open(0);
  quiz.answer(slow, 0, 0, 2);
  quiz.answer(fast, 0, 0, 1);
  quiz.answer(tie, 0, 0, 1);
  quiz.answer(wrong, 0, 1, 0);
  quiz.close();
  quiz.reveal();
  assert.deepEqual(
    quiz.standings().map((s) => [s.name, s.score, s.timeMs, s.rank]),
    [
      ["fast", 1, 1, 1],
      ["tie", 1, 1, 1],
      ["slow", 1, 2, 3],
      ["wrong", 0, 0, 4],
    ],
  );
});

test("the current question adds to scores only once revealed", () => {
  const quiz = new Quiz(questions);
  const p = quiz.join("p");
  quiz.open(0);
  quiz.answer(p, 0, 0, 0);
  quiz.close();
  assert.equal(quiz.standings()[0].score, 0);
  quiz.reveal();
  assert.equal(quiz.standings()[0].score, 1);
  quiz.open(0);
  assert.equal(quiz.standings()[0].score, 1);
});

test("the ranking shows over the current phase until the next question opens", () => {
  const quiz = new Quiz(questions);
  quiz.open(0);
  assert.throws(() => quiz.toggleRanking(), /still open/);
  quiz.close();
  quiz.toggleRanking();
  assert.equal(quiz.publicState(0).phase, "closed");
  assert.notEqual(quiz.publicState(0).ranking, null);
  quiz.open(0);
  assert.equal(quiz.publicState(0).ranking, null);
});

test("a player's state carries the time they took on the current question", () => {
  const quiz = new Quiz(questions);
  const p = quiz.join("p");
  quiz.open(0);
  assert.equal(quiz.playerState(p, undefined).ms, null);
  quiz.answer(p, 0, 0, 300);
  assert.equal(quiz.playerState(p, undefined).ms, 300);
});

test("public state hides the tally until closed and the answer until revealed", () => {
  const quiz = new Quiz(questions);
  const p = quiz.join("p");
  quiz.open(0);
  quiz.answer(p, 0, 0, 0);
  assert.equal(quiz.publicState(0).tally, null);
  quiz.close();
  assert.deepEqual(quiz.publicState(0).tally, [1, 0]);
  assert.equal(quiz.publicState(0).answer, null);
  quiz.reveal();
  assert.equal(quiz.publicState(0).answer, 0);
});

test("a snapshot restored from JSON keeps players, answers and the tally", () => {
  const quiz = new Quiz(questions);
  const p = quiz.join("p");
  quiz.open(0);
  quiz.answer(p, 0, 1, 0);
  const restored = new Quiz(questions);
  restored.restore(JSON.parse(JSON.stringify(quiz.snapshot())));
  assert.deepEqual(restored.tally, [0, 1]);
  assert.throws(() => restored.answer(restored.players.get(p.token)!, 0, 0, 0), /already answered/);
});

test("parseQuestions rejects an answer outside the choices", () => {
  assert.throws(() => parseQuestions([{ ...questions[0], answer: 2 }]), /invalid question #1/);
});

test("parseQuestions takes a choice as a text, an image or both, but not neither", () => {
  const parse = (choice: unknown) => parseQuestions([{ ...questions[0], choices: ["a", choice] }])[0].choices[1];
  assert.deepEqual(parse("b"), { text: "b", image: null });
  assert.deepEqual(parse({ image: "b.png" }), { text: "", image: "b.png" });
  assert.deepEqual(parse({ text: "b", image: "b.png" }), { text: "b", image: "b.png" });
  assert.throws(() => parse({}), /invalid question #1/);
});
