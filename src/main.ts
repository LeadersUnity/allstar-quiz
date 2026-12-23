import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadImages } from "./images.ts";
import { parseQuestions, Quiz } from "./quiz.ts";
import { createQuizServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
const adminToken = process.env.ADMIN_TOKEN;
const questionsFile = process.env.QUESTIONS_FILE ?? "questions.json";
const dataFile = process.env.DATA_FILE ?? "data/state.json";
// At most one snapshot write per interval, however many answers arrive.
const SAVE_INTERVAL_MS = 1000;

if (!adminToken) {
  console.error("ADMIN_TOKEN is required");
  process.exit(1);
}

const { questions, images } = loadImages(
  parseQuestions(JSON.parse(readFileSync(questionsFile, "utf8"))),
  dirname(questionsFile),
);
const quiz = new Quiz(questions);
if (existsSync(dataFile)) quiz.restore(JSON.parse(readFileSync(dataFile, "utf8")));

// Write to a temporary file and rename, so a crash mid-write never leaves a truncated snapshot.
function save(): void {
  mkdirSync(dirname(dataFile), { recursive: true });
  writeFileSync(`${dataFile}.tmp`, JSON.stringify(quiz.snapshot()));
  renameSync(`${dataFile}.tmp`, dataFile);
}

let saveTimer: NodeJS.Timeout | undefined;
const app = createQuizServer({
  quiz,
  adminToken,
  publicDir: new URL("../public", import.meta.url).pathname,
  images,
  onChange: () => {
    saveTimer ??= setTimeout(() => {
      saveTimer = undefined;
      save();
    }, SAVE_INTERVAL_MS);
  },
});

app.server.listen(port, () => console.log(`listening on :${port}`));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    clearTimeout(saveTimer);
    save();
    app.close();
    process.exit(0);
  });
}
