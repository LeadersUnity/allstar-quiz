import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadImages } from "../src/images.ts";
import { parseQuestions } from "../src/quiz.ts";

const dir = mkdtempSync(join(tmpdir(), "quiz-"));
after(() => rmSync(dir, { recursive: true }));

const load = (image: string) =>
  loadImages(parseQuestions([{ text: "Q1", image, choices: ["a", { image }], answer: 0, timeLimitSec: 10 }]), dir);

test("images of questions and choices get URLs that do not give their file names away", () => {
  writeFileSync(join(dir, "answer.PNG"), "png");
  const { questions, images } = load("answer.PNG");
  const url = questions[0].image!;
  assert.doesNotMatch(url, /answer/);
  assert.equal(questions[0].choices[1].image, url);
  assert.equal(images.get(url)?.type, "image/png");
  assert.equal(images.get(url)?.body.toString(), "png");
});

test("an image browsers cannot show, or a missing one, is refused at startup", () => {
  writeFileSync(join(dir, "photo.heic"), "heic");
  assert.throws(() => load("photo.heic"), /unsupported image format: photo.heic/);
  assert.throws(() => load("missing.png"), /ENOENT/);
});
