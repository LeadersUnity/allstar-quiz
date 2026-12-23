import { randomUUID } from "node:crypto";

export type Choice = { text: string; image: string | null };

export type Question = {
  text: string;
  image: string | null;
  choices: Choice[];
  answer: number;
  timeLimitSec: number;
};

export type Phase = "lobby" | "open" | "closed" | "revealed";

export type Answer = { choice: number; ms: number };

export type Player = {
  id: number;
  name: string;
  token: string;
  answers: Record<number, Answer>;
};

export type Standing = { id: number; name: string; score: number; timeMs: number; rank: number };

export type Snapshot = {
  phase: Phase;
  rankingShown: boolean;
  index: number;
  openedAt: number;
  closesAt: number;
  players: Player[];
};

export class QuizError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_NAME_LENGTH = 20;
const RANKING_SIZE = 10;

// A choice is written as its text alone, or as an object with an image, a text or both.
function parseChoice(c: any): Choice {
  return typeof c === "string" ? { text: c, image: null } : { text: c?.text ?? "", image: c?.image ?? null };
}

const isImage = (value: unknown) => value === null || typeof value === "string";

export function parseQuestions(data: unknown): Question[] {
  if (!Array.isArray(data) || data.length === 0) throw new Error("questions must be a non-empty array");
  return data.map((q, i) => {
    const image = q?.image ?? null;
    const choices: Choice[] = Array.isArray(q?.choices) ? q.choices.map(parseChoice) : [];
    const valid =
      typeof q?.text === "string" &&
      isImage(image) &&
      choices.length >= 2 &&
      choices.every((c) => typeof c.text === "string" && isImage(c.image) && (c.text || c.image)) &&
      Number.isInteger(q.answer) &&
      q.answer >= 0 &&
      q.answer < choices.length &&
      typeof q.timeLimitSec === "number" &&
      q.timeLimitSec > 0;
    if (!valid) throw new Error(`invalid question #${i + 1}`);
    return { text: q.text, image, choices, answer: q.answer, timeLimitSec: q.timeLimitSec };
  });
}

export class Quiz {
  readonly questions: Question[];
  phase: Phase = "lobby";
  // The screen shows the ranking over the current phase, which players' devices keep showing.
  rankingShown = false;
  index = -1;
  openedAt = 0;
  closesAt = 0;
  readonly players = new Map<string, Player>();
  // Per-choice answer counts for the current question, kept incrementally so progress is O(1).
  tally: number[] = [];

  constructor(questions: Question[]) {
    this.questions = questions;
  }

  current(): Question | undefined {
    return this.questions[this.index];
  }

  join(rawName: string): Player {
    const name = rawName.trim();
    if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
      throw new QuizError(400, `name must be 1-${MAX_NAME_LENGTH} characters`);
    }
    const player: Player = { id: this.players.size + 1, name, token: randomUUID(), answers: {} };
    this.players.set(player.token, player);
    return player;
  }

  open(now: number): void {
    if (this.phase === "open") throw new QuizError(409, "question is already open");
    const next = this.questions[this.index + 1];
    if (!next) throw new QuizError(409, "no more questions");
    this.index++;
    this.phase = "open";
    this.rankingShown = false;
    this.openedAt = now;
    this.closesAt = now + next.timeLimitSec * 1000;
    this.tally = next.choices.map(() => 0);
  }

  close(): void {
    if (this.phase !== "open") throw new QuizError(409, "question is not open");
    this.phase = "closed";
  }

  reveal(): void {
    if (this.phase !== "closed") throw new QuizError(409, "question is not closed");
    this.phase = "revealed";
  }

  toggleRanking(): void {
    if (this.phase === "open") throw new QuizError(409, "question is still open");
    this.rankingShown = !this.rankingShown;
  }

  answer(player: Player, index: number, choice: number, now: number): Answer {
    if (this.phase !== "open" || index !== this.index || now > this.closesAt) {
      throw new QuizError(409, "question is not open");
    }
    if (!Number.isInteger(choice) || choice < 0 || choice >= this.tally.length) {
      throw new QuizError(400, "invalid choice");
    }
    if (player.answers[index]) throw new QuizError(409, "already answered");
    const answer = { choice, ms: now - this.openedAt };
    player.answers[index] = answer;
    this.tally[choice]++;
    return answer;
  }

  answeredCount(): number {
    return this.tally.reduce((sum, n) => sum + n, 0);
  }

  // Score is the number of correct answers; ties are broken by the total time of those answers.
  // The current question counts only once revealed, so scores do not give its answer away.
  standings(): Standing[] {
    const scored = this.phase === "revealed" ? this.index + 1 : this.index;
    const rows = [...this.players.values()].map((p) => {
      let score = 0;
      let timeMs = 0;
      for (const [i, a] of Object.entries(p.answers)) {
        if (Number(i) < scored && this.questions[Number(i)].answer === a.choice) {
          score++;
          timeMs += a.ms;
        }
      }
      return { id: p.id, name: p.name, score, timeMs, rank: 0 };
    });
    rows.sort((a, b) => b.score - a.score || a.timeMs - b.timeMs);
    rows.forEach((row, i) => {
      const prev = rows[i - 1];
      row.rank = prev && prev.score === row.score && prev.timeMs === row.timeMs ? prev.rank : i + 1;
    });
    return rows;
  }

  // What every client may see. The correct answer and the tally stay hidden until their phase.
  publicState(now: number) {
    const q = this.current();
    return {
      phase: this.phase,
      index: this.index,
      total: this.questions.length,
      question: q ? { text: q.text, image: q.image, choices: q.choices } : null,
      serverNow: now,
      closesAt: this.phase === "open" ? this.closesAt : null,
      tally: this.phase === "closed" || this.phase === "revealed" ? this.tally : null,
      answer: this.phase === "revealed" ? q?.answer : null,
      players: this.players.size,
      answered: this.answeredCount(),
      ranking: this.rankingShown ? this.standings().slice(0, RANKING_SIZE) : null,
    };
  }

  // What only the given player may see.
  playerState(player: Player, standing: Standing | undefined) {
    const answer = player.answers[this.index];
    const q = this.current();
    return {
      id: player.id,
      name: player.name,
      choice: answer?.choice ?? null,
      ms: answer?.ms ?? null,
      correct: this.phase === "revealed" && q ? answer?.choice === q.answer : null,
      score: standing?.score ?? 0,
      rank: standing?.rank ?? null,
    };
  }

  snapshot(): Snapshot {
    return {
      phase: this.phase,
      rankingShown: this.rankingShown,
      index: this.index,
      openedAt: this.openedAt,
      closesAt: this.closesAt,
      players: [...this.players.values()],
    };
  }

  restore(s: Snapshot): void {
    this.phase = s.phase;
    this.rankingShown = s.rankingShown;
    this.index = s.index;
    this.openedAt = s.openedAt;
    this.closesAt = s.closesAt;
    this.players.clear();
    for (const p of s.players) this.players.set(p.token, p);
    this.tally = (this.current()?.choices ?? []).map(() => 0);
    for (const p of s.players) {
      const a = p.answers[this.index];
      if (a) this.tally[a.choice]++;
    }
  }

  reset(): void {
    this.restore({ phase: "lobby", rankingShown: false, index: -1, openedAt: 0, closesAt: 0, players: [] });
  }
}
