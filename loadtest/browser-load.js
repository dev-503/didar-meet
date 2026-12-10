#!/usr/bin/env node
// N real Chromium participants (fake camera + mic) join one room; every 5 s we read
// getStats() from each and finally print a pass/fail report.
//   npm i playwright && npx playwright install chromium
//   node loadtest/browser-load.js --url https://YOUR_IP --users 10 --duration 120
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const URL_BASE = arg('url', 'https://localhost').replace(/\/$/, '');
const USERS = +arg('users', 10);
const DURATION = +arg('duration', 120);
const ROOM = arg('room', 'load-' + Math.random().toString(36).slice(2, 7));
const LIMITS = { // pass/fail thresholds (tune for your target network)
  audioJitterMs: +arg('max-audio-jitter', 30),
  rttMs: +arg('max-rtt', 250),
  lossPct: +arg('max-loss', 3),
  minFps: +arg('min-fps', 18),
  freezesPerUser: +arg('max-freezes', 2),
  jbDelayMs: +arg('max-jb-delay', 200),
};

async function sample(page) {
  return page.evaluate(async () => {
    const pc = window.__meet && window.__meet.st.pc;
    if (!pc) return null;
    const out = { rtt: null, aud: [], vid: [] };
    (await pc.getStats()).forEach((r) => {
      if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) out.rtt = r.currentRoundTripTime * 1000;
      if (r.type !== 'inbound-rtp') return;
      const row = {
        recv: r.packetsReceived || 0, lost: Math.max(0, r.packetsLost || 0), jitter: (r.jitter || 0) * 1000,
        jb: r.jitterBufferEmittedCount ? (r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000 : 0,
        fps: r.framesPerSecond || 0, freeze: r.freezeCount || 0, dropped: r.framesDropped || 0,
        decoded: r.framesDecoded || 0,
      };
      (r.kind === 'audio' ? out.aud : out.vid).push(row);
    });
    return out;
  });
}

(async () => {
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors',
      '--autoplay-policy=no-user-gesture-required'],
  });
  const pages = [];
  for (let i = 0; i < USERS; i++) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['camera', 'microphone'] });
    const page = await ctx.newPage();
    await page.goto(`${URL_BASE}/?room=${ROOM}&debug=1`);
    await page.fill('#nameInput', 'user' + (i + 1));
    await page.click('#preCamBtn');
    await page.click('#joinBtn');
    pages.push(page);
    await new Promise((r) => setTimeout(r, 700));
  }
  console.log(`room=${ROOM} users=${USERS}; collecting for ${DURATION}s ...`);

  const hist = pages.map(() => []);
  const end = Date.now() + DURATION * 1000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 5000));
    for (let i = 0; i < pages.length; i++) {
      const s = await sample(pages[i]).catch(() => null);
      if (s) hist[i].push(s);
    }
  }

  const failures = [];
  const rows = [];
  hist.forEach((h, i) => {
    const warm = h.slice(Math.min(3, h.length - 1)); // skip ramp-up samples
    const last = h[h.length - 1];
    if (!last) { failures.push(`user${i + 1}: no stats (never connected)`); return; }
    const rttMax = Math.max(...warm.map((s) => s.rtt || 0));
    const ajit = Math.max(...warm.flatMap((s) => s.aud.map((a) => a.jitter)), 0);
    const jb = Math.max(...warm.flatMap((s) => [...s.aud, ...s.vid].map((a) => a.jb)), 0);
    const recv = last.vid.concat(last.aud).reduce((a, r) => a + r.recv, 0);
    const lost = last.vid.concat(last.aud).reduce((a, r) => a + r.lost, 0);
    const loss = recv + lost ? (lost / (recv + lost)) * 100 : 0;
    const fpsMin = Math.min(...last.vid.map((v) => v.fps), 99);
    const freezes = last.vid.reduce((a, v) => a + v.freeze, 0);
    rows.push({ user: 'user' + (i + 1), audioIn: last.aud.length, videoIn: last.vid.length, rttMs: +rttMax.toFixed(0),
      audioJitterMs: +ajit.toFixed(1), jbDelayMs: +jb.toFixed(0), lossPct: +loss.toFixed(2), minFps: +fpsMin.toFixed(0), freezes });
    if (last.aud.length < USERS - 1) failures.push(`user${i + 1}: audio streams ${last.aud.length}/${USERS - 1}`);
    if (last.vid.length < USERS - 1) failures.push(`user${i + 1}: video streams ${last.vid.length}/${USERS - 1}`);
    if (rttMax > LIMITS.rttMs) failures.push(`user${i + 1}: RTT ${rttMax.toFixed(0)}ms`);
    if (ajit > LIMITS.audioJitterMs) failures.push(`user${i + 1}: audio jitter ${ajit.toFixed(1)}ms`);
    if (jb > LIMITS.jbDelayMs) failures.push(`user${i + 1}: jitter-buffer delay ${jb.toFixed(0)}ms`);
    if (loss > LIMITS.lossPct) failures.push(`user${i + 1}: packet loss ${loss.toFixed(2)}%`);
    if (fpsMin < LIMITS.minFps) failures.push(`user${i + 1}: fps ${fpsMin.toFixed(0)}`);
    if (freezes > LIMITS.freezesPerUser) failures.push(`user${i + 1}: ${freezes} video freezes`);
  });
  console.table(rows);
  await browser.close();
  if (failures.length) { console.log('\nFAIL\n - ' + failures.join('\n - ')); process.exit(1); }
  console.log('\nPASS: all participants within limits');
})().catch((e) => { console.error(e); process.exit(2); });
