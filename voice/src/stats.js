// Counts what the app is used for. Numbers only: no questions, answers, notes or names.
// Counts made offline wait on this device and are sent the next time there is internet.
const MOST_AT_ONCE = 200; // the same limit as api/stats.js
const SEND_AFTER_MS = 3000;

const read = (key) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; }
};
const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const add = (key, name, n) => {
  const counts = read(key);
  counts[name] = (counts[name] ?? 0) + n;
  if (counts[name] <= 0) delete counts[name];
  write(key, counts);
};

export const sharing = () => localStorage.getItem('stats-off') === null;
export const mine = () => read('stats-mine');
export const waiting = () => Object.values(read('stats-unsent')).reduce((sum, n) => sum + n, 0);

let timer;
let sending = null;

export function count(name) {
  add('stats-mine', name, 1);
  if (!sharing()) return;
  add('stats-unsent', name, 1);
  clearTimeout(timer);
  timer = setTimeout(send, SEND_AFTER_MS);
}

/** One download per browser, however many times the models are loaded. */
export function countDownload() {
  if (!mine().downloads) count('downloads');
}

export function setSharing(on) {
  if (on) localStorage.removeItem('stats-off');
  else {
    localStorage.setItem('stats-off', '1');
    localStorage.removeItem('stats-unsent');
  }
}

export function send() {
  sending ??= sendNow().catch(() => {}).finally(() => { sending = null; }); // anything unsent is tried again later
  return sending;
}

async function sendNow() {
  const batch = Object.fromEntries(Object.entries(read('stats-unsent')).map(([name, n]) => [name, Math.min(n, MOST_AT_ONCE)]));
  if (!navigator.onLine || !sharing() || !Object.keys(batch).length) return;
  const response = await fetch('/api/stats', { method: 'POST', body: JSON.stringify(batch), keepalive: true });
  if (!response.ok) return;
  for (const [name, n] of Object.entries(batch)) add('stats-unsent', name, -n);
}

/**
 * Everyone's totals. Without internet they are the ones seen last plus this device's waiting counts,
 * and `savedAt` says when they were last seen.
 */
export async function everyone() {
  try {
    const response = await fetch('/api/stats');
    if (!response.ok) throw new Error(response.status);
    const totals = await response.json();
    write('stats-everyone', { totals, savedAt: Date.now() });
    return { totals, fresh: true };
  } catch {
    const { totals, savedAt } = read('stats-everyone');
    if (!totals) return { totals: null, fresh: false };
    for (const [name, n] of Object.entries(read('stats-unsent'))) totals[name] = (totals[name] ?? 0) + n;
    return { totals, savedAt, fresh: false };
  }
}
