import { resolve } from "node:path";
import type { Question } from "./quiz.ts";
import { loadFile, type StaticFile } from "./static-file.ts";

// Loads the images the questions name, relative to dir, and points the questions at their URLs.
// A URL is the hash of the content: every client receives it, and a file name could give the answer away.
export function loadImages(questions: Question[], dir: string) {
  const images = new Map<string, StaticFile>();
  const load = (path: string | null): string | null => {
    if (path === null) return null;
    const file = loadFile(resolve(dir, path));
    // Browsers cannot show every image format, e.g. the HEIC photos iPhones take.
    if (!file.type.startsWith("image/")) throw new Error(`unsupported image format: ${path}`);
    const url = `/images/${file.hash}`;
    images.set(url, file);
    return url;
  };
  return {
    questions: questions.map((q) => ({
      ...q,
      image: load(q.image),
      choices: q.choices.map((c) => ({ ...c, image: load(c.image) })),
    })),
    images,
  };
}
