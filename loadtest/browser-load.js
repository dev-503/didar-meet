#!/usr/bin/env node
// MeetLite end-to-end tester: N real Chromium participants (fake camera + mic) join one room and
// run scenarios that match real-life problems. Everything is written as PLAIN TEXT (printed and saved
// to a .txt file) so the report can simply be pasted/sent for diagnosis.
//
//   cd loadtest && npm install && npm run setup && cd ..
//   node loadtest/browser-load.js --url https://YOUR_DOMAIN --users 6
//
// Scenarios (all on by default, switch off with --no-screen / --no-reconnect / --no-refresh):
//   1. baseline      everybody talks/streams; audio + video flow, RTT, jitter, loss, fps, freezes
//   2. screen        user1 shares a screen (twice): do the others see it and does it keep flowing?
//   3. reconnect     user2 loses the network for a few seconds; user1 (the presenter) too, while sharing
//   4. refresh       user2 reloads the page and rejoins: do the others hear / see them again?
// Options: --url --users (default 6) --room --duration (baseline seconds, default 30) --offline (seconds, default 8)
//          --out report.txt   --headed
const fs = require('fs');
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes('--' + k);
const URL_BASE = arg('url', 'https://localhost').replace(/\/$/, '');
const USERS = Math.max(2, +arg('users', 6));
const BASE_SECONDS = +arg('duration', 30);
const OFFLINE_SECONDS = +arg('offline', 8);
const ROOM = arg('room', 'test-' + Math.random().toString(36).slice(2, 7));
const OUT = arg('out', `loadtest-report-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`);
const RUN = { screen: !flag('no-screen'), reconnect: !flag('no-reconnect'), refresh: !flag('no-refresh') };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const tnow = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6) + 's';
const events = [];
const ev = (msg) => { const l = `[${tnow()}] ${msg}`; events.push(l); console.log(l); };
const problems = [];   // things that failed (-> verdict)
const findings = [];   // diagnostic notes
const problem = (m) => { problems.push(m); ev('PROBLEM: ' + m); };
const consoleIssues = new Map();

async function waitFor(fn, timeoutMs, stepMs = 500) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let v = null;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(stepMs);
  }
}

// ------------------------------------------------------------------ in-page probe
function probeInPage() {
  return (async () => {
    const m = window.__meet && window.__meet.st;
    if (!m) return null;
    const idOf = {};
    const tag = (map, role) => Object.entries(map || {}).forEach(([pid, s]) => {
      const el = s && (s.getTracks ? s : s.srcObject);
      const stream = el && el.getTracks ? el : null;
      if (stream) stream.getTracks().forEach((t) => { idOf[t.id] = { peerId: pid, role }; });
    });
    const aud = {};
    Object.entries(m.peerAudio || {}).forEach(([pid, el]) => { aud[pid] = el.srcObject; });
    tag(aud, 'audio'); tag(m.peerCam, 'cam'); tag(m.peerScreen, 'screen');
    const out = {
      me: m.peerId, name: m.name, host: !!m.isHost, left: !!m.left,
      conn: m.pc ? m.pc.connectionState : 'none', ice: m.pc ? m.pc.iceConnectionState : 'none',
      ws: m.ws ? m.ws.readyState : -1,
      rxLevel: m.rxLevel, remoteLevel: m.remoteLevel, videoPaused: !!m.videoPaused, lowTier: !!m.lowTier,
      sharing: !!m.sharing, muted: !!m.muted, camOff: !!m.camOff, audJb: m.audJb || 60,
      peers: Object.fromEntries(Object.entries(m.peers || {}).map(([k, p]) => [k, { name: p.name, sharing: !!p.sharing }])),
      hasScreen: Object.keys(m.peerScreen || {}), rtt: null, up: [], inb: [],
    };
    if (m.pc) {
      (await m.pc.getStats()).forEach((r) => {
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) out.rtt = r.currentRoundTripTime * 1000;
        if (r.type === 'outbound-rtp') out.up.push({ kind: r.kind, bytes: r.bytesSent || 0, packets: r.packetsSent || 0, frames: r.framesEncoded || 0, w: r.frameWidth || 0, fps: r.framesPerSecond || 0 });
        if (r.type === 'inbound-rtp') {
          const who = idOf[r.trackIdentifier] || { peerId: '?', role: r.kind === 'audio' ? 'audio' : 'cam' };
          out.inb.push({
            kind: r.kind, peerId: who.peerId, role: who.role,
            recv: r.packetsReceived || 0, lost: Math.max(0, r.packetsLost || 0), jitter: (r.jitter || 0) * 1000,
            jb: r.jitterBufferEmittedCount ? (r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000 : 0,
            fps: r.framesPerSecond || 0, freeze: r.freezeCount || 0, decoded: r.framesDecoded || 0, dropped: r.framesDropped || 0,
            conc: r.concealedSamples || 0, samples: r.totalSamplesReceived || 0, w: r.frameWidth || 0,
          });
        }
      });
    }
    return out;
  })();
}
const probe = (page) => page.evaluate(probeInPage).catch(() => null);

// ------------------------------------------------------------------ users
const users = [];   // {i, name, ctx, page, probes: []}

async function openUser(browser, i) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['camera', 'microphone'] });
  const page = await ctx.newPage();
  const u = { i, name: 'user' + (i + 1), ctx, page, probes: [] };
  page.on('console', (msg) => {
    if (!['error', 'warning'].includes(msg.type())) return;
    const text = msg.text().slice(0, 200);
    const k = `${msg.type()}: ${text}`;
    const e = consoleIssues.get(k) || { n: 0, who: new Set() };
    e.n++; e.who.add(u.name); consoleIssues.set(k, e);
  });
  page.on('pageerror', (err) => {
    const k = 'pageerror: ' + String(err.message).slice(0, 200);
    const e = consoleIssues.get(k) || { n: 0, who: new Set() };
    e.n++; e.who.add(u.name); consoleIssues.set(k, e);
  });
  users.push(u);
  return u;
}

async function joinUser(u) {
  await u.page.goto(`${URL_BASE}/?room=${ROOM}&debug=1`);
  await u.page.fill('#nameInput', u.name);
  await u.page.click('#preCamBtn');
  await u.page.click('#joinBtn');
  const ok = await waitFor(async () => {
    const p = await probe(u.page);
    return p && p.me && p.conn === 'connected';
  }, 25000);
  if (!ok) { problem(`${u.name}: did not reach "connected" within 25 s (join failed or media blocked)`); return false; }
  return true;
}

// ------------------------------------------------------------------ measurement helpers
const sumRole = (p, peerId, role, key) => (p ? p.inb.filter((r) => r.peerId === peerId && r.role === role).reduce((a, r) => a + r[key], 0) : 0);

// Does `viewer` receive media of `role` from `senderId` right now? (counters must grow between two probes)
async function flowing(viewer, senderId, role, key, windowMs = 3000) {
  const a = await probe(viewer.page);
  await sleep(windowMs);
  const b = await probe(viewer.page);
  if (!a || !b) return { ok: false, why: 'no stats' };
  const d = sumRole(b, senderId, role, key) - sumRole(a, senderId, role, key);
  return { ok: d > 0, delta: d, why: d > 0 ? '' : `no ${role} ${key} growth from ${senderId} in ${windowMs / 1000}s` };
}

async function sampleAll() {
  for (const u of users) {
    const p = await probe(u.page);
    if (p) u.probes.push({ t: (Date.now() - T0) / 1000, p });
  }
}

async function offline(u, seconds, label) {
  ev(`${u.name}: network OFF for ${seconds}s (${label})`);
  await u.ctx.setOffline(true);
  await sleep(seconds * 1000);
  await u.ctx.setOffline(false);
  ev(`${u.name}: network back ON`);
}

// ------------------------------------------------------------------ scenarios
async function scenarioBaseline() {
  ev(`BASELINE: ${USERS} users in room ${ROOM}, collecting ${BASE_SECONDS}s`);
  const end = Date.now() + BASE_SECONDS * 1000;
  while (Date.now() < end) { await sleep(3000); await sampleAll(); }
}

async function scenarioScreen() {
  const host = users[0];
  const viewers = users.slice(1);
  for (const round of [1, 2]) {
    ev(`SCREEN round ${round}: ${host.name} starts sharing`);
    try {
      await host.page.click('#moreBtn');
      await host.page.click('#mShareBtn');
    } catch (e) { problem(`screen: could not start share (${e.message.split('\n')[0]})`); return; }
    const started = await waitFor(async () => (await probe(host.page))?.sharing, 8000);
    if (!started) { problem('screen: sharing did not start (getDisplayMedia refused in this browser)'); return; }
    const hp = await probe(host.page);
    const hostId = hp.me;
    const t0 = Date.now();
    // 1) time until every viewer has a screen stream at all
    for (const v of viewers) {
      const got = await waitFor(async () => (await probe(v.page))?.hasScreen.includes(hostId), 15000, 300);
      if (!got) problem(`screen round ${round}: ${v.name} NEVER received the screen of ${host.name} within 15 s`);
      else ev(`  ${v.name}: screen stream arrived after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    // 2) does it keep flowing? check at +5s, +20s, +35s (the old bug: visible a few seconds, then gone)
    for (const wait of [5, 15, 15]) {
      await sleep(wait * 1000);
      const at = ((Date.now() - t0) / 1000).toFixed(0);
      for (const v of viewers) {
        const p = await probe(v.page);
        if (!p) continue;
        const has = p.hasScreen.includes(hostId);
        // still screens send almost nothing: also look at the state flags that used to kill the share
        const flags = `paused=${p.videoPaused} rxLevel=${p.rxLevel}`;
        if (!has) problem(`screen round ${round}: ${v.name} LOST the screen stream at +${at}s (${flags})`);
        else if (p.videoPaused) problem(`screen round ${round}: ${v.name} went AUDIO-ONLY at +${at}s while a screen was shared (${flags})`);
        else ev(`  ${v.name}: screen ok at +${at}s (${flags})`);
      }
      await sampleAll();
    }
    // 3) make the screen change (the page title animation is not enough) - just verify frames were decoded at all
    for (const v of viewers) {
      const p = await probe(v.page);
      const decoded = sumRole(p, hostId, 'screen', 'decoded');
      if (decoded === 0) findings.push(`screen round ${round}: ${v.name} decoded 0 screen frames (static content may send none; check visually)`);
      else ev(`  ${v.name}: decoded ${decoded} screen frames`);
    }
    ev(`SCREEN round ${round}: ${host.name} stops sharing`);
    await host.page.click('#moreBtn').catch(() => {});
    await host.page.click('#mShareBtn').catch(() => {});
    await sleep(4000);
    for (const v of viewers) {
      const p = await probe(v.page);
      if (p && p.hasScreen.includes(hostId)) problem(`screen round ${round}: ${v.name} still shows a screen after the share ended (stale stage)`);
    }
  }
}

async function checkMediaFrom(sender, label, windowMs = 3000) {
  const sp = await probe(sender.page);
  if (!sp || !sp.me) { problem(`${label}: ${sender.name} has no peer id / state`); return; }
  for (const v of users) {
    if (v === sender) continue;
    const a = await flowing(v, sp.me, 'audio', 'recv', windowMs);
    if (!a.ok) problem(`${label}: ${v.name} does NOT hear ${sender.name} (${a.why})`);
    else ev(`  ${v.name} hears ${sender.name} (+${a.delta} audio packets/${windowMs / 1000}s)`);
  }
}

async function scenarioReconnect() {
  const a = users[1];
  ev(`RECONNECT 1: ${a.name} (normal participant) loses the network`);
  await offline(a, OFFLINE_SECONDS, 'participant');
  const t0 = Date.now();
  const back = await waitFor(async () => { const p = await probe(a.page); return p && p.conn === 'connected' && p.ws === 1; }, 40000, 500);
  if (!back) problem(`reconnect: ${a.name} did not get back to connected within 40 s`);
  else ev(`  ${a.name} reconnected after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await sleep(4000);
  await checkMediaFrom(a, 'after reconnect');

  if (!RUN.screen) return;
  const host = users[0];
  ev(`RECONNECT 2: ${host.name} shares the screen and then loses the network (presenter case)`);
  try { await host.page.click('#moreBtn'); await host.page.click('#mShareBtn'); } catch { problem('reconnect: could not start share'); return; }
  await sleep(6000);
  await offline(host, OFFLINE_SECONDS, 'presenter while sharing');
  const t1 = Date.now();
  const back2 = await waitFor(async () => { const p = await probe(host.page); return p && p.conn === 'connected' && p.ws === 1; }, 40000, 500);
  if (!back2) problem(`reconnect: presenter ${host.name} did not get back to connected within 40 s`);
  else ev(`  ${host.name} reconnected after ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  await sleep(5000);
  await checkMediaFrom(host, 'presenter after reconnect');
  const hp = await probe(host.page);
  for (const v of users.slice(1)) {
    const p = await probe(v.page);
    if (hp && p && hp.sharing && !p.hasScreen.includes(hp.me)) problem(`presenter after reconnect: ${v.name} has NO screen of ${host.name} although the share is still active`);
    else if (p) ev(`  ${v.name}: screen of ${host.name} present after reconnect`);
  }
  await host.page.click('#moreBtn').catch(() => {});
  await host.page.click('#mShareBtn').catch(() => {});
  await sleep(2000);
}

async function scenarioRefresh() {
  const a = users[1];
  ev(`REFRESH: ${a.name} reloads the page and rejoins`);
  await a.page.reload();
  const ok = await joinUser(a);
  if (!ok) return;
  await sleep(6000);
  await checkMediaFrom(a, 'after refresh');
  // and can the refreshed user hear the others?
  const ap = await probe(a.page);
  for (const other of users) {
    if (other === a) continue;
    const op = await probe(other.page);
    if (!op || !ap) continue;
    const f = await flowing(a, op.me, 'audio', 'recv', 3000);
    if (!f.ok) problem(`after refresh: ${a.name} does NOT hear ${other.name} (${f.why})`);
  }
}

// ------------------------------------------------------------------ report
const pad = (s, n) => String(s).padEnd(n);
const num = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '-');

function perUserRows() {
  const rows = [];
  for (const u of users) {
    const ps = u.probes.map((x) => x.p);
    if (!ps.length) { rows.push(`${pad(u.name, 8)} no stats collected`); continue; }
    const last = ps[ps.length - 1];
    const warm = ps.slice(Math.min(2, ps.length - 1));
    const rtt = Math.max(...warm.map((p) => p.rtt || 0));
    const aj = Math.max(...warm.flatMap((p) => p.inb.filter((r) => r.kind === 'audio').map((r) => r.jitter)), 0);
    const jb = Math.max(...warm.flatMap((p) => p.inb.map((r) => r.jb)), 0);
    const all = last.inb;
    const recv = all.reduce((a, r) => a + r.recv, 0), lost = all.reduce((a, r) => a + r.lost, 0);
    const loss = recv + lost ? (lost / (recv + lost)) * 100 : 0;
    const cams = last.inb.filter((r) => r.kind === 'video' && r.role !== 'screen');
    const fps = cams.length ? Math.min(...cams.map((r) => r.fps)) : 0;
    const freezes = cams.reduce((a, r) => a + r.freeze, 0);
    const conc = last.inb.filter((r) => r.kind === 'audio').reduce((a, r) => ({ c: a.c + r.conc, s: a.s + r.samples }), { c: 0, s: 0 });
    const concPct = conc.s ? (conc.c / conc.s) * 100 : 0;
    // video stall: decoded frames of a camera track not growing across consecutive samples
    let stall = 0, cur = 0;
    for (let k = 1; k < ps.length; k++) {
      const grow = ps[k].inb.filter((r) => r.role === 'cam' && r.kind === 'video').some((r) => {
        const prev = ps[k - 1].inb.find((q) => q.peerId === r.peerId && q.role === 'cam' && q.kind === 'video');
        return prev && r.decoded > prev.decoded;
      });
      const hasCam = ps[k].inb.some((r) => r.role === 'cam' && r.kind === 'video');
      if (hasCam && !grow) { cur++; stall = Math.max(stall, cur); } else cur = 0;
    }
    rows.push([pad(u.name, 8), pad(last.inb.filter((r) => r.kind === 'audio').length, 6), pad(cams.length, 6), pad(num(rtt), 7), pad(num(aj, 1), 8),
      pad(num(jb), 6), pad(num(loss, 2), 7), pad(num(concPct, 1), 8), pad(num(fps), 5), pad(freezes, 8), pad(stall * 3 + 's', 7),
      `${last.videoPaused ? 'AUDIO-ONLY ' : ''}rx${last.rxLevel}/tx${last.remoteLevel}${last.lowTier ? ' low' : ''}`].join(' '));
  }
  return rows;
}

function buildReport(durationS) {
  const L = [];
  L.push('MeetLite test report');
  L.push('====================');
  L.push(`date      : ${new Date().toISOString()}`);
  L.push(`url       : ${URL_BASE}   room: ${ROOM}   users: ${USERS}   total time: ${durationS.toFixed(0)}s`);
  L.push(`scenarios : baseline${RUN.screen ? ', screen' : ''}${RUN.reconnect ? ', reconnect' : ''}${RUN.refresh ? ', refresh' : ''}   offline=${OFFLINE_SECONDS}s`);
  L.push(`app       : ${(users[0] && users[0].version) || 'n/a'}`);
  L.push('');
  L.push(problems.length ? `VERDICT: FAIL (${problems.length} problem${problems.length > 1 ? 's' : ''})` : 'VERDICT: PASS');
  if (problems.length) { L.push(''); L.push('PROBLEMS'); problems.forEach((p) => L.push(' - ' + p)); }
  if (findings.length) { L.push(''); L.push('NOTES'); findings.forEach((p) => L.push(' - ' + p)); }
  L.push('');
  L.push('PER USER (what each user RECEIVED; baseline + later samples)');
  L.push(['user    ', 'aud-in', 'vid-in', 'rtt ms ', 'a-jit ms', 'jb ms ', 'loss %', 'conceal%', 'minfps', 'freezes ', 'stall  ', 'app state'].join(' '));
  perUserRows().forEach((r) => L.push(r));
  L.push('  (a-jit = audio jitter, jb = jitter-buffer delay, conceal% = audio the decoder had to invent,');
  L.push('   stall = longest time camera frames stopped growing, rx/tx = app quality levels 0..3)');
  L.push('');
  L.push('TIMELINE');
  events.forEach((e) => L.push(e));
  if (consoleIssues.size) {
    L.push('');
    L.push('BROWSER CONSOLE ERRORS/WARNINGS (count, users)');
    [...consoleIssues.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 25)
      .forEach(([k, v]) => L.push(` ${String(v.n).padStart(4)}x [${[...v.who].slice(0, 4).join(',')}] ${k}`));
  }
  return L.join('\n');
}

// ------------------------------------------------------------------ main
(async () => {
  const browser = await chromium.launch({
    headless: !flag('headed'),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors',
      '--autoplay-policy=no-user-gesture-required', '--auto-select-desktop-capture-source=Entire screen'],
  });
  let fatal = null;
  try {
    ev(`joining ${USERS} users ...`);
    for (let i = 0; i < USERS; i++) {
      const u = await openUser(browser, i);
      await joinUser(u);
      await sleep(600);
    }
    try { users[0].version = await users[0].page.evaluate(() => (document.querySelector('.app-version') || {}).textContent || ''); } catch {}
    await sleep(4000);
    // everybody should now receive USERS-1 audio streams
    for (const u of users) {
      const p = await probe(u.page);
      if (!p) continue;
      const a = new Set(p.inb.filter((r) => r.kind === 'audio').map((r) => r.peerId)).size;
      if (a < USERS - 1) problem(`${u.name}: receives audio from ${a}/${USERS - 1} participants after joining`);
    }
    await scenarioBaseline();
    if (RUN.screen) await scenarioScreen();
    if (RUN.reconnect) await scenarioReconnect();
    if (RUN.refresh) await scenarioRefresh();
    await sleep(3000);
    await sampleAll();
  } catch (e) {
    fatal = e;
    problem('test aborted by an exception: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
  }
  const report = buildReport((Date.now() - T0) / 1000);
  fs.writeFileSync(OUT, report + '\n');
  console.log('\n' + report);
  console.log(`\n(report saved to ${OUT})`);
  await browser.close().catch(() => {});
  process.exit(problems.length || fatal ? 1 : 0);
})();
