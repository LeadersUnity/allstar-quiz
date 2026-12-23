// Helpers shared by the participant, screen and admin pages.

export const $ = (id) => document.getElementById(id);

const letter = (i) => String.fromCharCode(65 + i);

// "A. text", or just "A" for a choice that is only an image.
export const choiceLabel = (choice, i) => [letter(i), choice.text].filter(Boolean).join(". ");

const RAYS = Array.from({ length: 12 }, (_, i) => `<rect x="58" y="1" width="4" height="9" rx="2" transform="rotate(${i * 30} 60 60)"/>`);

// A dome push button. The stylesheet colours it, and presses, lights or greys it.
const pushButton = (i) => `
  <svg viewBox="0 0 120 120" role="img" aria-label="${letter(i)}">
    <g class="rays">${RAYS.join("")}</g>
    <circle class="ring" cx="60" cy="60" r="45"/>
    <circle class="base" cx="60" cy="64" r="35"/>
    <g class="cap">
      <circle cx="60" cy="56" r="35"/>
      <path d="M36 46a28 28 0 0 1 34-15"/>
      <text x="60" y="69" text-anchor="middle">${letter(i)}</text>
    </g>
  </svg>`;

// The same as a push button and a text, inside an element with choiceColor(i) as its class.
export const choiceParts = (choice, i) => [
  h("span", { className: "push", innerHTML: pushButton(i) }),
  h("span", { className: "text", textContent: choice.text }),
];

// The stylesheet has four colours; further choices start over.
export const choiceColor = (i) => `color-${i % 4}`;

// Builds an element. Text is always set as textContent, so user-supplied names cannot inject HTML.
export function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((c) => c !== null && c !== undefined));
  return el;
}

// Subscribes to server events. EventSource reconnects on network errors by itself, but gives up
// after a non-200 response (e.g. a 502 during a deploy), so retry that case by hand with jitter.
export function connect(url, handlers) {
  let es;
  const open = () => {
    es = new EventSource(url);
    for (const [event, fn] of Object.entries(handlers)) {
      es.addEventListener(event, (e) => fn(JSON.parse(e.data)));
    }
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) setTimeout(open, 1000 + Math.random() * 2000);
    };
  };
  open();
  return { close: () => es.close() };
}

export async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

// Converts the server's deadline to this device's clock. Call it as the state arrives: the gap between
// the clocks is measured against the state's serverNow, which goes stale once time passes.
export function localDeadline(state) {
  return state.closesAt === null ? null : state.closesAt - state.serverNow + Date.now();
}

// The seven segments of a digit, and which of them light up for 0 to 9.
const SEGMENTS = {
  a: "M8 4h24l-5 6h-14z",
  b: "M36 7v27l-6-4v-17z",
  c: "M36 38v27l-6-6v-17z",
  d: "M8 68h24l-5-6h-14z",
  e: "M4 38v27l6-6v-17z",
  f: "M4 7v27l6-4v-17z",
  g: "M9 36l4-3h14l4 3l-4 3h-14z",
};
const LIT = ["abcdef", "bc", "abdeg", "abcdg", "bcfg", "acdfg", "acdefg", "abc", "abcdefg", "abcdfg"];

function digits(n) {
  const glyphs = [...String(n)].map((digit, i) => {
    const paths = Object.entries(SEGMENTS).map(([s, d]) => `<path${LIT[digit].includes(s) ? ' class="lit"' : ""} d="${d}"/>`);
    return `<g transform="translate(${i * 46})">${paths.join("")}</g>`;
  });
  return `<svg viewBox="0 0 ${glyphs.length * 46 - 6} 72" role="img" aria-label="残り${n}秒">${glyphs.join("")}</svg>`;
}

// Counts down to a deadline from localDeadline().
let countdownTimer;
export function startCountdown(el, deadline) {
  clearInterval(countdownTimer);
  if (deadline === null) {
    el.textContent = "";
    return;
  }
  let shown;
  const tick = () => {
    const sec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (sec !== shown) el.innerHTML = digits(sec);
    shown = sec;
    if (sec === 0) clearInterval(countdownTimer);
  };
  tick();
  countdownTimer = setInterval(tick, 200);
}

export const seconds = (ms) => `${(ms / 1000).toFixed(2)}秒`;

export const phaseLabels = {
  lobby: "開始前",
  open: "回答受付中",
  closed: "締め切り",
  revealed: "正解発表",
};
