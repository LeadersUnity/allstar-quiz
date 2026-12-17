// Helpers shared by the participant, screen and admin pages.

export const $ = (id) => document.getElementById(id);

export const label = (i) => String.fromCharCode(65 + i);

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

// Counts down to the server's deadline, corrected for the gap between the server's and this device's clocks.
let countdownTimer;
export function startCountdown(el, state) {
  clearInterval(countdownTimer);
  if (state.closesAt === null) {
    el.textContent = "";
    return;
  }
  const offset = state.serverNow - Date.now();
  const tick = () => {
    const sec = Math.max(0, Math.ceil((state.closesAt - Date.now() - offset) / 1000));
    el.textContent = String(sec);
    if (sec === 0) clearInterval(countdownTimer);
  };
  tick();
  countdownTimer = setInterval(tick, 200);
}

export const phaseLabels = {
  lobby: "開始前",
  open: "回答受付中",
  closed: "締め切り",
  revealed: "正解発表",
  ranking: "結果発表",
};
