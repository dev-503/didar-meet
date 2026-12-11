(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const ICO = {
    mic: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3M8 22h8"/></svg>',
    micOff: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23M12 19v3M8 22h8"/></svg>',
    cam: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 10l4.553-2.276A1 1 0 0 1 21 8.618v6.764a1 1 0 0 1-1.447.894L15 14v-4z"/><rect x="3" y="6" width="12" height="12" rx="2.5"/></svg>',
    camOff: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10M1 1l22 22"/></svg>',
    flip: '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-3.5L15 5H9L7.5 7H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1z"/><path d="M9 13a3 3 0 0 1 5.2-2M15 13a3 3 0 0 1-5.2 2"/><path d="M14.5 9.5v1.6h-1.6M9.5 16.5v-1.6h1.6"/></svg>',
    pin: '<svg class="ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
    handSm: '<svg class="ico-sm" viewBox="0 0 24 24" fill="none" stroke="var(--warn)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10V6a2 2 0 0 0-4 0v8a6 6 0 0 0 12 0v-3a2 2 0 0 0-4 0"/></svg>',
    micSm: '<svg class="ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/></svg>',
    micOffSm: '<svg class="ico-sm" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2M5 10v2a7 7 0 0 0 12 5M15 9.34V5a3 3 0 0 0-5.68-1.33M12 19v3"/></svg>',
  };

  const st = {
    iceServers: [], // the SFU has a public address: no STUN/TURN round-trips needed
    maxPeers: 10,
    room: '',
    name: '',
    peerId: '',
    isHost: false,
    locked: false,
    left: false,

    ws: null,
    pc: null,
    makingOffer: false,
    pendingCandidates: [],
    reconnectAttempt: 0,
    pingTimer: null,
    statsTimer: null,
    timerInterval: null,
    startedAt: 0,

    // Local media
    audioStream: null,
    camStream: null,
    screenStream: null,
    audioSender: null,
    camSender: null,
    screenSender: null,
    muted: false,
    camOff: true,
    sharing: false,
    handRaised: false,
    quality: 'auto', // auto = decided continuously from device, room size and measured network
    maxVideo: 0,
    videoSet: null,   // null = receive everyone's camera; Set = only these (big rooms)
    bgPaused: false,
    bgTimer: null,
    lastSpeakSent: 0,

    // Resilience / adaptation
    lastRx: 0,
    reconnectTimer: null,
    wakeLock: null,
    keepAudio: null,
    lockHeld: false,
    remoteLevel: 0,   // how degraded our weakest subscriber is (server hint, 0..3)
    rxLevel: 0,       // how badly we receive video (reported to server, 0..3)
    rxGood: 0,
    rxPrev: null,
    ensuring: false,
    uplink: 0,         // measured available upstream bitrate (bps)
    videoPaused: false,
    badWindows: 0,
    okWindows: 0,
    pausedAt: 0,
    pauseMs: 30000,
    hardTimer: null,

    // Remote state
    peers: {},        // peerId -> PeerState
    trackMeta: {},    // streamId -> { peerId, kind }
    peerAudio: {},    // peerId -> HTMLAudioElement
    peerCam: {},      // peerId -> MediaStream
    peerScreen: {},   // peerId -> MediaStream
    pinnedId: null,
    layout: 'auto',   // 'auto' | 'grid' | 'spotlight'
    sideTab: 'chat',
    unreadChat: 0,
  };

  const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || !!(navigator.userAgentData && navigator.userAgentData.mobile);

  const CAM_LEVELS = [
    { f: 1, fps: 0, scale: 1 },
    { f: 0.65, fps: 0, scale: 1 },
    { f: 0.4, fps: 0, scale: 1.5 },
    { f: 0.2, fps: 20, scale: 2 },
  ]; // camera keeps its frame-rate; resolution/bitrate absorb congestion
  const SCREEN_LEVELS = [
    { f: 1, fps: 0, scale: 1 },
    { f: 0.6, fps: 15, scale: 1 },
    { f: 0.35, fps: 10, scale: 1 },
    { f: 0.2, fps: 6, scale: 1.5 },
  ];

  // Test hook for loadtest/ (only with ?debug=1 in the URL).
  if (/[?&]debug=1/.test(location.search)) window.__meet = { st };

  // ---------- Utilities ----------
  function rnd(n) {
    const a = 'abcdefghjkmnpqrstuvwxyz23456789';
    let s = '';
    for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)];
    return s;
  }
  function genRoom() { return `${rnd(3)}-${rnd(4)}-${rnd(3)}`; }
  function validRoom(r) { return /^[a-z0-9-]{3,48}$/.test(r); }
  function initial(name) { return (name || '?').trim().charAt(0).toUpperCase(); }

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  let chimeCtx = null;
  function chime(freq = 520, dur = 0.09) {
    try {
      chimeCtx = chimeCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (chimeCtx.state === 'suspended') chimeCtx.resume();
      const osc = chimeCtx.createOscillator();
      const gain = chimeCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.05, chimeCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, chimeCtx.currentTime + dur);
      osc.connect(gain);
      gain.connect(chimeCtx.destination);
      osc.start();
      osc.stop(chimeCtx.currentTime + dur);
    } catch {}
  }

  // ---------- Speaking Detector ----------
  let ac = null;
  const meters = {};
  let meterTimer = null;

  function watchAudio(stream, id, onLevel) {
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      const src = ac.createMediaStreamSource(stream);
      const an = ac.createAnalyser();
      an.fftSize = 128;
      src.connect(an);
      meters[id] = { an, buf: new Uint8Array(an.fftSize), onLevel };
      if (!meterTimer) meterTimer = setInterval(tickMeters, 130);
    } catch {}
  }
  function unwatchAudio(id) { delete meters[id]; }
  function tickMeters() {
    if (document.hidden) return;
    for (const id of Object.keys(meters)) {
      const m = meters[id];
      m.an.getByteTimeDomainData(m.buf);
      let sum = 0;
      for (let i = 0; i < m.buf.length; i++) {
        const v = (m.buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / m.buf.length);
      if (m.onLevel) m.onLevel(rms);
      const tile = document.getElementById('tile-' + id);
      if (tile) {
        const isMuted = id === 'me' ? st.muted : st.peers[id]?.muted;
        const talking = rms > 0.025 && !isMuted;
        tile.classList.toggle('speaking', talking);
        noteTalking(id, talking);
        if (id === 'me' && talking) {
          const now = Date.now();
          if (now - st.lastSpeakSent > 1500) { st.lastSpeakSent = now; sendWS('speaking', {}); }
        }
      }
    }
  }

  // ---------- Home & Lobby Initialization ----------
  function extractRoomCode(raw) {
    if (!raw) return '';
    const s = raw.trim();
    try {
      if (s.includes('://') || s.startsWith('/')) {
        const u = new URL(s, location.origin);
        const q = u.searchParams.get('room');
        if (q) return q.toLowerCase();
        if (u.hash) return u.hash.replace('#', '').toLowerCase();
      }
    } catch {}
    return s.replace(/^#/, '').toLowerCase();
  }

  function getRoomFromURL() {
    const q = new URLSearchParams(location.search).get('room');
    if (q && validRoom(q.toLowerCase())) return q.toLowerCase();
    const h = location.hash.replace('#', '').toLowerCase();
    if (validRoom(h)) return h;
    return '';
  }

  function buildShareLink(code) {
    return `${location.origin}/?room=${encodeURIComponent(code)}`;
  }

  async function initApp() {
    try { $('#nameInput').value = localStorage.getItem('ml_name') || ''; } catch {}
    updatePreviewAvatar();
    try { $('#qualitySelect').value = st.quality; } catch {}

    try {
      const cfg = await fetch('/api/config').then((r) => r.json());
      if (Array.isArray(cfg.iceServers)) st.iceServers = cfg.iceServers;
      if (cfg.maxPeers) st.maxPeers = cfg.maxPeers;
      if (cfg.maxVideo) st.maxVideo = cfg.maxVideo;
    } catch {}

    // Wire Home events
    $('#createMeetBtn').onclick = () => {
      const code = genRoom();
      st.room = code;
      const link = buildShareLink(code);
      history.replaceState(null, '', '/?room=' + encodeURIComponent(code));
      $('#shareLinkInput').value = link;
      $('#createBox').classList.add('hidden');
      $('#createdBox').classList.remove('hidden');
      if (navigator.share) $('#nativeShareBtn').classList.remove('hidden');
    };

    $('#copyCreatedBtn').onclick = () => copyInviteLink(st.room);
    $('#nativeShareBtn').onclick = () => {
      navigator.share?.({ title: 'رویداد دیدار', text: 'برای ورود به جلسه روی لینک زیر کلیک کنید:', url: buildShareLink(st.room) }).catch(() => {});
    };
    $('#enterCreatedBtn').onclick = () => openLobby(st.room);
    $('#backHomeBtn').onclick = () => {
      st.room = '';
      history.replaceState(null, '', '/');
      $('#createdBox').classList.add('hidden');
      $('#createBox').classList.remove('hidden');
    };

    const goHomeJoin = () => {
      const code = extractRoomCode($('#homeCodeInput').value);
      if (!validRoom(code)) {
        $('#homeErr').textContent = 'کد یا لینک جلسه نامعتبر است (حداقل ۳ کاراکتر انگلیسی/عدد).';
        return;
      }
      $('#homeErr').textContent = '';
      history.replaceState(null, '', '/?room=' + encodeURIComponent(code));
      openLobby(code);
    };
    $('#homeJoinBtn').onclick = goHomeJoin;
    $('#homeCodeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') goHomeJoin(); });

    // Wire Lobby events
    $('#nameInput').addEventListener('input', updatePreviewAvatar);
    $('#preCopyBtn').onclick = () => copyInviteLink(st.room);
    $('#preMicBtn').onclick = togglePreMic;
    $('#preCamBtn').onclick = togglePreCam;
    $('#preMicSelect').onchange = () => startPreAudio($('#preMicSelect').value);
    $('#preCamSelect').onchange = () => { if (!st.camOff) startPreCam($('#preCamSelect').value); };
    $('#joinBtn').onclick = joinCall;
    $('#nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinCall(); });
    $('#lobbyBackBtn').onclick = () => {
      unwatchAudio('lobby');
      if (st.audioStream) { st.audioStream.getTracks().forEach((t) => t.stop()); st.audioStream = null; }
      if (st.camStream) { st.camStream.getTracks().forEach((t) => t.stop()); st.camStream = null; }
      st.camOff = true;
      st.room = '';
      history.replaceState(null, '', '/');
      $('#lobby').classList.add('hidden');
      $('#homeView').classList.remove('hidden');
      $('#createdBox').classList.add('hidden');
      $('#createBox').classList.remove('hidden');
    };

    // Thank-you screen after the user ended the meeting (see leaveCall).
    if (new URLSearchParams(location.search).get('bye') === '1') {
      let last = '';
      try { last = sessionStorage.getItem('ml_last_room') || ''; } catch {}
      history.replaceState(null, '', '/');
      $('#homeView').classList.add('hidden');
      $('#lobby').classList.add('hidden');
      $('#byeView').classList.remove('hidden');
      if (last) {
        $('#byeRejoin').classList.remove('hidden');
        $('#byeRejoin').onclick = () => { location.href = buildShareLink(last); };
      }
      $('#byeHome').onclick = () => { location.href = '/'; };
      return;
    }

    const urlRoom = getRoomFromURL();
    if (urlRoom) {
      openLobby(urlRoom);
    } else {
      $('#homeView').classList.remove('hidden');
      $('#lobby').classList.add('hidden');
    }
  }

  async function openLobby(roomCode) {
    st.room = roomCode;
    $('#homeView').classList.add('hidden');
    $('#lobby').classList.remove('hidden');
    $('#lobbyRoomCode').textContent = roomCode;
    $('#lobbyErr').textContent = '';
    await checkRoomInfo();
    await initPreDevices();
    setTimeout(() => $('#nameInput').focus(), 50);
  }

  function updatePreviewAvatar() {
    $('#previewAvatar').textContent = initial($('#nameInput').value || 'د');
  }

  async function checkRoomInfo() {
    const room = st.room;
    if (!validRoom(room)) {
      $('#roomStatus').textContent = 'کد اتاق نامعتبر است';
      return;
    }
    try {
      const info = await fetch('/api/room-info?room=' + encodeURIComponent(room)).then((r) => r.json());
      if (info.full) $('#roomStatus').textContent = `ظرفیت اتاق تکمیل است (${info.count}/${st.maxPeers})`;
      else if (info.locked) $('#roomStatus').textContent = `🔒 این اتاق قفل شده است (${info.count} نفر)`;
      else if (info.exists) $('#roomStatus').textContent = `🟢 ${info.count} نفر در حال حاضر در جلسه هستند`;
      else $('#roomStatus').textContent = '✨ جلسه آماده است — نام خود را وارد کنید';
    } catch {
      $('#roomStatus').textContent = '';
    }
  }

  async function initPreDevices() {
    await startPreAudio();
    await refreshDeviceLists();
  }

  async function startPreAudio(deviceId) {
    if (st.audioStream) st.audioStream.getTracks().forEach((t) => t.stop());
    try {
      st.audioStream = tuneMic(await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(deviceId) }));
      st.audioStream.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
      watchAudio(st.audioStream, 'lobby', (rms) => {
        const pct = st.muted ? 0 : Math.min(100, Math.round(rms * 400));
        $('#preMicBar').style.width = pct + '%';
      });
    } catch {
      $('#lobbyErr').textContent = 'دسترسی به میکروفون داده نشد. لطفاً مجوز را تایید کنید.';
    }
  }

  // Tell the browser this is speech: it tunes Opus (and its noise handling) for voice.
  function tuneMic(stream) {
    try { stream.getAudioTracks().forEach((t) => { t.contentHint = 'speech'; }); } catch {}
    return stream;
  }

  function audioConstraints(deviceId) {
    return {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
    };
  }

  function getVideoConstraints(deviceId) {
    const presets = {
      auto: IS_MOBILE
        ? { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 24 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      fhd: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      hd: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      balanced: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } },
      low: { width: { ideal: 854 }, height: { ideal: 480 }, frameRate: { ideal: 20 } },
    };
    const p = presets[st.quality] || presets.auto;
    return { ...p, deviceId: deviceId ? { exact: deviceId } : undefined };
  }

  async function startPreCam(deviceId) {
    if (st.camStream) st.camStream.getTracks().forEach((t) => t.stop());
    try {
      st.camStream = await navigator.mediaDevices.getUserMedia({ video: getVideoConstraints(deviceId) });
      $('#previewVideo').srcObject = st.camStream;
      $('#previewOff').classList.add('hidden');
      st.camOff = false;
      $('#preCamBtn').innerHTML = ICO.cam;
      $('#preCamBtn').classList.remove('off');
    } catch {
      st.camOff = true;
      $('#preCamBtn').innerHTML = ICO.camOff;
      $('#preCamBtn').classList.add('off');
      toast('دوربین در دسترس نیست');
    }
  }

  function togglePreMic() {
    st.muted = !st.muted;
    if (st.audioStream) st.audioStream.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
    $('#preMicBtn').innerHTML = st.muted ? ICO.micOff : ICO.mic;
    $('#preMicBtn').classList.toggle('off', st.muted);
  }

  async function togglePreCam() {
    if (st.camOff) {
      await startPreCam($('#preCamSelect').value);
      await refreshDeviceLists();
    } else {
      st.camOff = true;
      if (st.camStream) {
        st.camStream.getTracks().forEach((t) => t.stop());
        st.camStream = null;
      }
      $('#previewVideo').srcObject = null;
      $('#previewOff').classList.remove('hidden');
      $('#preCamBtn').innerHTML = ICO.camOff;
      $('#preCamBtn').classList.add('off');
    }
  }

  async function refreshDeviceLists() {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const mics = devs.filter((d) => d.kind === 'audioinput');
      const cams = devs.filter((d) => d.kind === 'videoinput');
      for (const sel of [$('#preMicSelect'), $('#callMicSelect')]) {
        const cur = sel.value;
        sel.innerHTML = '';
        mics.forEach((d, i) => {
          const o = document.createElement('option');
          o.value = d.deviceId;
          o.textContent = d.label || `میکروفون ${i + 1}`;
          sel.appendChild(o);
        });
        if (cur) sel.value = cur;
      }
      for (const sel of [$('#preCamSelect'), $('#callCamSelect')]) {
        const cur = sel.value;
        sel.innerHTML = '';
        cams.forEach((d, i) => {
          const o = document.createElement('option');
          o.value = d.deviceId;
          o.textContent = d.label || `دوربین ${i + 1}`;
          sel.appendChild(o);
        });
        if (cur) sel.value = cur;
      }
      st.camCount = cams.length;
      syncControlButtons();
    } catch {}
  }

  // ---------- Join Call ----------
  async function joinCall() {
    const name = $('#nameInput').value.trim();
    if (!name) {
      $('#lobbyErr').textContent = 'لطفاً نام خود را وارد کنید.';
      $('#nameInput').focus();
      return;
    }
    const room = st.room;
    if (!validRoom(room)) {
      $('#lobbyErr').textContent = 'کد اتاق نامعتبر است.';
      return;
    }
    $('#lobbyErr').textContent = '';
    if (!st.audioStream) {
      await startPreAudio($('#preMicSelect').value);
      if (!st.audioStream) return;
    }

    st.name = name;
    try {
      st.peerId = sessionStorage.getItem('ml_pid_' + room) || rnd(10);
      sessionStorage.setItem('ml_pid_' + room, st.peerId);
    } catch {
      st.peerId = rnd(10);
    }
    st.left = false;
    try { localStorage.setItem('ml_name', name); } catch {}
    history.replaceState(null, '', '/?room=' + encodeURIComponent(room));

    unwatchAudio('lobby');
    $('#lobby').classList.add('hidden');
    $('#callView').classList.remove('hidden');

    syncControlButtons();
    renderSelfTile();
    startTimer();
    connectWS();
    startKeepAlive();
    requestWakeLock();
    ensurePipCard();
    if (IS_MOBILE) setTimeout(() => toast('برای ادامه‌ی صحبت و شنیدن صدا هنگام رفتن به برنامه‌های دیگر، از منوی ⋯ «حالت شناور» را بزنید'), 4000);
  }

  function syncControlButtons() {
    $('#micBtn').innerHTML = st.muted ? ICO.micOff : ICO.mic;
    $('#micBtn').classList.toggle('off', st.muted);
    $('#camBtn').innerHTML = st.camOff ? ICO.camOff : ICO.cam;
    $('#camBtn').classList.toggle('off', st.camOff);
    const fb = $('#flipBtn');
    if (fb) {
      fb.innerHTML = ICO.flip;
      fb.classList.toggle('hidden', st.camOff || !(IS_MOBILE || (st.camCount | 0) > 1));
    }
    $('#mShareBtn').classList.toggle('on', st.sharing);
    $('#handBtn').classList.toggle('on', st.handRaised);
  }

  function startTimer() {
    st.startedAt = Date.now();
    clearInterval(st.timerInterval);
    st.timerInterval = setInterval(() => {
      const sec = Math.floor((Date.now() - st.startedAt) / 1000);
      const m = String(Math.floor(sec / 60)).padStart(2, '0');
      const s = String(sec % 60).padStart(2, '0');
      $('#timerLbl').textContent = `${m}:${s}`;
    }, 1000);
  }

  // ---------- WebSocket Signaling + Auto Reconnect ----------
  function connectWS(isResume = false) {
    if (st.left) return;
    clearTimeout(st.reconnectTimer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const resumeQ = isResume ? '&resume=1' : '';
    let ht = '';
    try { ht = sessionStorage.getItem('ml_ht_' + st.room) || ''; } catch {}
    const htQ = ht ? `&ht=${encodeURIComponent(ht)}` : '';
    const url = `${proto}//${location.host}/ws?room=${encodeURIComponent(st.room)}&name=${encodeURIComponent(st.name)}&id=${encodeURIComponent(st.peerId)}${resumeQ}${htQ}`;
    const ws = new WebSocket(url);
    st.ws = ws;

    // A socket stuck in CONNECTING (bad mobile network) must not block recovery.
    const openTimeout = setTimeout(() => {
      if (ws.readyState === WebSocket.CONNECTING) { try { ws.close(); } catch {} }
    }, 8000);

    ws.onopen = () => {
      clearTimeout(openTimeout);
      st.reconnectAttempt = 0;
      st.lastRx = Date.now();
      setNetStatus('ok', 'متصل');
      startHeartbeat();
    };

    let wsChain = Promise.resolve();
    ws.onmessage = (ev) => {
      st.lastRx = Date.now();
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      wsChain = wsChain.then(() => handleWSMessage(msg)).catch((err) => {
        console.warn('ws msg err:', err);
      });
    };

    ws.onclose = () => {
      clearTimeout(openTimeout);
      if (st.ws !== ws) return; // superseded by a newer socket
      clearInterval(st.pingTimer);
      if (st.left) return;
      setNetStatus('warn', 'اتصال مجدد...');
      // Jitter avoids every client hammering a restarting server at the same instant.
      let delay = Math.min(4000, 400 * Math.pow(1.6, st.reconnectAttempt++)) * (0.7 + Math.random() * 0.6);
      if (st.restartDelay) { delay = st.restartDelay; st.restartDelay = 0; }
      st.reconnectTimer = setTimeout(() => connectWS(!!st.pc), delay);
    };
  }

  function startHeartbeat() {
    clearInterval(st.pingTimer);
    st.pingTimer = setInterval(() => {
      sendWS('ping', {});
      // Server answers every ping; silence for 25s means the socket is dead (NAT drop, sleep).
      if (Date.now() - st.lastRx > (document.hidden ? 120000 : 25000)) forceReconnect();
    }, 8000);
  }

  // ICE could not be repaired: rebuild the whole session from scratch. The server keeps the
  // room and the host role for a returning participant, so this is invisible to the host.
  function hardReset() {
    if (st.left) return;
    const old = st.ws;
    if (old) {
      old.onopen = old.onmessage = old.onclose = null;
      try { old.close(); } catch {}
    }
    st.ws = null;
    clearInterval(st.pingTimer);
    clearTimeout(st.reconnectTimer);
    st.reconnectAttempt = 0;
    setNetStatus('warn', 'اتصال مجدد...');
    connectWS(false); // not a resume: a fresh PeerConnection is negotiated on 'joined'
  }

  function forceReconnect() {
    if (st.left) return;
    const old = st.ws;
    if (old) {
      old.onopen = old.onmessage = old.onclose = null;
      try { old.close(); } catch {}
    }
    st.ws = null;
    clearInterval(st.pingTimer);
    clearTimeout(st.reconnectTimer);
    st.reconnectAttempt = 0;
    setNetStatus('warn', 'اتصال مجدد...');
    connectWS(!!st.pc);
  }

  function sendWS(type, payload) {
    if (st.ws && st.ws.readyState === WebSocket.OPEN) {
      st.ws.send(JSON.stringify({ type, payload }));
    }
  }

  async function handleWSMessage(msg) {
    const p = msg.payload || {};
    switch (msg.type) {
      case 'error':
        toast('خطا: ' + (p.message || p.code));
        if (p.code === 'room_full' || p.code === 'room_locked') {
          leaveCall(false);
        }
        break;

      case 'pong':
      case 'hb':
        break;

      case 'host_token':
        try { sessionStorage.setItem('ml_ht_' + st.room, p.token || ''); } catch {}
        break;

      case 'server_restart':
        st.restartDelay = (p.retryMs || 1500) + Math.random() * 2500;
        toast('سرور در حال به‌روزرسانی است؛ اتصال خودکار برقرار می‌شود');
        break;

      case 'resumed': {
        st.isHost = !!p.isHost;
        if (Array.isArray(p.peers)) {
          st.peers = {};
          p.peers.forEach((peer) => { st.peers[peer.id] = peer; });
          st.locked = !!p.locked;
          $('#lockBadge').classList.toggle('hidden', !st.locked);
          $('#hostControls').classList.toggle('hidden', !st.isHost);
          updateLockBtn();
          Object.keys(st.peerAudio).forEach((id) => {
            if (!st.peers[id]) {
              st.peerAudio[id].srcObject = null;
              st.peerAudio[id].remove();
              delete st.peerAudio[id];
              delete st.peerCam[id];
              delete st.peerScreen[id];
              unwatchAudio(id);
            }
          });
          renderAllTiles();
          renderPeopleList();
          updateStage();
        }
        setNetStatus('ok', 'متصل');
        // If our own offer was lost with the old socket, send it again.
        if (st.pc && st.pc.signalingState === 'have-local-offer' && st.pc.localDescription) {
          sendWS('offer', st.pc.localDescription);
        }
        if (st.rxLevel) sendWS('recv_quality', { level: st.rxLevel });
        sendState();
        sendWS('pli', {});
        sendWS('slide_sync', {});
        if (IS_MOBILE) sendWS('video_cap', { n: 4 });
        break;
      }

      case 'slide_state': onSlideState(p); break;
      case 'slide_ready': onSlideReady(p); break;
      case 'slide_denied':
        st.pendingPdf = null;
        toast(p.reason === 'busy' ? 'شخص دیگری در حال ارائه است' : 'شروع ارائه ممکن نشد');
        break;

      case 'video_set':
        st.videoSet = p.limited ? new Set(p.ids || []) : null;
        Object.keys(st.peers).forEach(updatePeerTile);
        break;

      case 'quality_hint':
        st.remoteLevel = Math.max(0, Math.min(3, p.level | 0));
        st.lowTier = !!p.low;
        applyAdaptive();
        break;

      case 'joined':
        if (IS_MOBILE) sendWS('video_cap', { n: 4 });
        st.peerId = p.peerId;
        st.isHost = !!p.isHost;
        st.locked = !!p.locked;
        $('#lockBadge').classList.toggle('hidden', !st.locked);
        $('#hostControls').classList.toggle('hidden', !st.isHost);
        updateLockBtn();

        st.peers = {};
        (p.peers || []).forEach((peer) => { st.peers[peer.id] = peer; });
        if (p.chat && p.chat.length) {
          $('#chatList').innerHTML = '';
          p.chat.forEach(appendChat);
        }
        st.videoPaused = false;
        st.badWindows = st.okWindows = 0;
        st.videoSet = null;
        await refreshDeadMic();   // never (re)publish a dead microphone after a reconnect
        if (st.bgPaused) syncVideoSub();
        initPeerConnection();
        applyAdaptive();
        renderAllTiles();
        renderPeopleList();
        sendState();
        if (st.rxLevel) sendWS('recv_quality', { level: st.rxLevel });
        break;

      case 'peer_joined':
        st.peers[p.id] = p;
        applyAdaptive();
        chime(580, 0.08);
        toast(`${p.name} وارد جلسه شد`);
        renderAllTiles();
        renderPeopleList();
        break;

      case 'peer_left':
        if (st.peers[p.peerId]) {
          toast(`${st.peers[p.peerId].name} از جلسه خارج شد`);
          delete st.peers[p.peerId];
          applyAdaptive();
        }
        if (st.peerAudio[p.peerId]) {
          st.peerAudio[p.peerId].srcObject = null;
          st.peerAudio[p.peerId].remove();
          delete st.peerAudio[p.peerId];
        }
        delete st.peerCam[p.peerId];
        delete st.peerScreen[p.peerId];
        unwatchAudio(p.peerId);
        if (st.pinnedId === p.peerId) st.pinnedId = null;
        chime(360, 0.08);
        renderAllTiles();
        renderPeopleList();
        updateStage();
        break;

      case 'host_changed':
        st.isHost = (p.hostId === st.peerId);
        Object.values(st.peers).forEach((peer) => { peer.isHost = (peer.id === p.hostId); });
        $('#hostControls').classList.toggle('hidden', !st.isHost);
        if (st.isHost) toast('شما میزبان جدید جلسه هستید');
        updatePdfBtn();
        renderPeopleList();
        break;

      case 'room_locked':
        st.locked = !!p.locked;
        $('#lockBadge').classList.toggle('hidden', !st.locked);
        updateLockBtn();
        toast(st.locked ? '🔒 اتاق توسط میزبان قفل شد' : '🔓 قفل اتاق باز شد');
        break;

      case 'peer_state':
        if (st.peers[p.id]) {
          const prevHand = st.peers[p.id].handRaised;
          st.peers[p.id] = p;
          if (!prevHand && p.handRaised) {
            chime(660, 0.1);
            toast(`✋ ${p.name} دست خود را بلند کرد`);
          }
          if (!p.sharing && st.peerScreen[p.id]) {
            delete st.peerScreen[p.id];
          }
          updatePeerTile(p.id);
          renderPeopleList();
          updateStage();
        }
        break;

      case 'track_meta':
        st.trackMeta[p.streamId] = { peerId: p.peerId, kind: p.kind };
        break;

      case 'offer':
        await handleRemoteOffer(p);
        break;

      case 'answer':
        await handleRemoteAnswer(p);
        break;

      case 'candidate':
        if (st.pc && st.pc.remoteDescription) {
          try { await st.pc.addIceCandidate(p); } catch {}
        } else {
          st.pendingCandidates.push(p);
        }
        break;

      case 'chat':
        appendChat(p);
        if ($('#sidePanel').classList.contains('hidden') || st.sideTab !== 'chat') {
          st.unreadChat++;
          $('#chatBadge').textContent = st.unreadChat;
          $('#chatBadge').classList.remove('hidden');
          $('#mChatCount').textContent = st.unreadChat;
          $('#mChatCount').classList.remove('hidden');
          if (p.peerId !== st.peerId) chime(740, 0.07);
        }
        break;

      case 'reaction':
        spawnReaction(p.emoji, p.name);
        break;

      case 'force_mute':
        if (!st.muted) {
          toggleMic();
          toast(`🔇 میکروفون شما توسط میزبان (${p.by}) بسته شد`);
        }
        break;

      case 'kicked':
        toast(`شما توسط میزبان (${p.by}) از جلسه خارج شدید`);
        leaveCall(false);
        break;
    }
  }

  // ---------- WebRTC PeerConnection ----------
  function initPeerConnection() {
    if (st.pc) {
      try { st.pc.close(); } catch {}
    }
    const pc = new RTCPeerConnection({
      iceServers: st.iceServers,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    st.pc = pc;
    st.pendingCandidates = [];

    // Publish local audio
    if (st.audioStream) {
      const at = st.audioStream.getAudioTracks()[0];
      if (at) {
        if ('contentHint' in at) at.contentHint = 'speech';
        watchMicTrack(at);
        sendWS('track_hint', { streamId: st.audioStream.id, kind: 'audio' });
        st.audioSender = pc.addTrack(at, st.audioStream);
        applyBitrateCap(st.audioSender, 48000);
      }
    }
    // Publish local camera if on
    if (!st.camOff && st.camStream) {
      const vt = st.camStream.getVideoTracks()[0];
      if (vt) {
        if ('contentHint' in vt) vt.contentHint = 'motion';
        sendWS('track_hint', { streamId: st.camStream.id, kind: 'cam' });
        st.camSender = pc.addTrack(vt, st.camStream);
        applyAdaptive();
      }
    }
    // Publish screen if sharing
    if (st.sharing && st.screenStream) {
      const svt = st.screenStream.getVideoTracks()[0];
      if (svt) {
        if ('contentHint' in svt) svt.contentHint = 'detail';
        sendWS('track_hint', { streamId: st.screenStream.id, kind: 'screen' });
        st.screenSender = pc.addTrack(svt, st.screenStream);
        applyAdaptive();
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) sendWS('candidate', e.candidate.toJSON());
    };

    pc.onnegotiationneeded = async () => {
      try {
        st.makingOffer = true;
        await pc.setLocalDescription();
        sendWS('offer', pc.localDescription);
      } catch (err) {
        console.warn('negotiation err:', err);
      } finally {
        st.makingOffer = false;
      }
    };

    pc.ontrack = (e) => {
      if (e.receiver) {
        // Small, bounded jitter buffer: low latency while still absorbing normal network jitter.
        try {
          const isAud = e.track.kind === 'audio';
          const at = st.audJb || 60;
          if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = isAud ? at : 90;
          else if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = (isAud ? at : 90) / 1000;
        } catch {}
      }
      const stream = e.streams[0] || new MediaStream([e.track]);
      let meta = st.trackMeta[stream.id];
      if (!meta && stream.id && stream.id.includes('-')) {
        const parts = stream.id.split('-');
        if (parts.length >= 2) meta = { peerId: parts[0], kind: parts[1] };
      }
      const peerId = meta?.peerId;
      const kind = meta?.kind || (e.track.kind === 'audio' ? 'audio' : 'cam');
      if (!peerId) return;

      if (kind === 'audio') {
        let audio = st.peerAudio[peerId];
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.playsInline = true;
          audio.style.display = 'none';
          document.body.appendChild(audio);
          st.peerAudio[peerId] = audio;
        }
        audio.srcObject = stream;
        audio.play().catch(() => {
          toast('برای شنیدن صدای شرکت‌کنندگان یک‌بار روی صفحه کلیک کنید');
          const unlock = () => {
            Object.values(st.peerAudio).forEach((a) => a.play().catch(() => {}));
            document.removeEventListener('click', unlock);
          };
          document.addEventListener('click', unlock, { once: true });
        });
        e.track.onunmute = () => { audio.play().catch(() => {}); };
        watchAudio(stream, peerId);
      } else if (kind === 'screen') {
        st.peerScreen[peerId] = stream;
        const clearScreen = () => {
          if (st.peerScreen[peerId] === stream) {
            delete st.peerScreen[peerId];
            updateStage();
          }
        };
        e.track.onended = clearScreen;
        e.track.onmute = () => {
          if (!st.peers[peerId]?.sharing) clearScreen();
        };
        e.track.onunmute = () => {
          updateStage();
          sendWS('pli', {});
        };
        updateStage();
        sendWS('pli', {});
      } else {
        st.peerCam[peerId] = stream;
        e.track.onunmute = () => {
          updatePeerTile(peerId);
          sendWS('pli', {});
        };
        updatePeerTile(peerId);
        sendWS('pli', {});
      }
    };

    let iceDiscTimer = null;
    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      clearTimeout(iceDiscTimer);
      if (s === 'connected' || s === 'completed') {
        setNetStatus('ok', 'متصل');
      } else if (s === 'disconnected') {
        setNetStatus('warn', 'نوسان شبکه...');
        iceDiscTimer = setTimeout(() => {
          if (pc.iceConnectionState === 'disconnected') {
            try { pc.restartIce(); } catch {}
          }
        }, 3000);
      } else if (s === 'failed') {
        setNetStatus('bad', 'بازیابی اتصال...');
        try { pc.restartIce(); } catch {}
      }
    };

    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      clearTimeout(st.hardTimer);
      if (s === 'connected') {
        setNetStatus('ok', 'متصل');
        setTimeout(() => { if (st.pc === pc && !st.muted) ensureLocalMedia(true); }, 1500);   // mic alive after a reconnect
      } else if (s === 'failed') {
        setNetStatus('bad', 'بازیابی اتصال...');
        try { pc.restartIce(); } catch {}
        st.hardTimer = setTimeout(() => { if (st.pc === pc && pc.connectionState !== 'connected') hardReset(); }, 12000);
      } else if (s === 'disconnected') {
        st.hardTimer = setTimeout(() => { if (st.pc === pc && pc.connectionState !== 'connected') hardReset(); }, 25000);
      }
    };

    clearInterval(st.statsTimer);
    st.statsTimer = setInterval(pollStats, 4000);
    if (pc.getSenders().length === 0) {
      sendWS('ready', {});
    }
  }

  // Chrome starts video at ~300kbps and takes many seconds to ramp up. Telling it a
  // start/min/max bitrate through the remote codec parameters gets sharp video within
  // a second or two. Works for every video codec (the old regex only matched some H264 lines).
  function boostSDP(desc) {
    if (!desc || !desc.sdp) return desc;
    const nl = desc.sdp.includes('\r\n') ? '\r\n' : '\n';
    const lines = desc.sdp.split(nl);
    const boost = 'x-google-min-bitrate=100;x-google-start-bitrate=1200;x-google-max-bitrate=4000';
    const pts = [];
    lines.forEach((l) => {
      const m = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1|AV1X)\/90000/i.exec(l);
      if (m) pts.push(m[1]);
    });
    // Opus voice: in-band FEC always on (hides packet loss), mono 48 kHz, ~40 kbps average
    // (clearly better than the 32 kbps default); DTX (silence = no packets) in bigger rooms.
    const opusPts = [];
    lines.forEach((l) => { const m = /^a=rtpmap:(\d+) opus\/48000/i.exec(l); if (m) opusPts.push(m[1]); });
    const dtx = Object.keys(st.peers).length >= 5 ? 1 : 0;
    const opusParams = { useinbandfec: 1, usedtx: dtx, stereo: 0, 'sprop-stereo': 0, maxplaybackrate: 48000, maxaveragebitrate: 40000, minptime: 10 };
    const tuneOpus = (params) => {
      const kv = {};
      params.split(';').forEach((x) => { const i = x.indexOf('='); if (i > 0) kv[x.slice(0, i).trim()] = x.slice(i + 1).trim(); });
      Object.assign(kv, opusParams);
      return Object.keys(kv).map((k) => k + '=' + kv[k]).join(';');
    };
    const out = [];
    const done = new Set();
    for (const l of lines) {
      const ofm = /^a=fmtp:(\d+) (.*)$/.exec(l);
      if (ofm && opusPts.includes(ofm[1])) { done.add('o' + ofm[1]); out.push(`a=fmtp:${ofm[1]} ${tuneOpus(ofm[2])}`); continue; }
      const fm = /^a=fmtp:(\d+) (.*)$/.exec(l);
      if (fm && pts.includes(fm[1])) {
        done.add(fm[1]);
        out.push(fm[2].includes('x-google-start-bitrate') ? l : `${l};${boost}`);
        continue;
      }
      out.push(l);
      const om = /^a=rtpmap:(\d+) opus\/48000/i.exec(l);
      if (om && !lines.some((x) => x.startsWith(`a=fmtp:${om[1]} `))) out.push(`a=fmtp:${om[1]} ${tuneOpus('')}`);
      const rm = /^a=rtpmap:(\d+) (VP8|VP9|H264|AV1|AV1X)\/90000/i.exec(l);
      if (rm && !lines.some((x) => x.startsWith(`a=fmtp:${rm[1]} `))) {
        out.push(`a=fmtp:${rm[1]} ${boost}`);
      }
    }
    return { type: desc.type, sdp: out.join(nl) };
  }

  async function safeSetRemote(pc, desc) {
    try {
      await pc.setRemoteDescription(boostSDP(desc));
    } catch {
      await pc.setRemoteDescription(desc);
    }
  }

  async function handleRemoteOffer(offer) {
    const pc = st.pc;
    if (!pc) return;
    if (st.makingOffer || pc.signalingState !== 'stable') {
      // Client is impolite during glare; server is polite and will roll back and re-send
      return;
    }
    await safeSetRemote(pc, offer);
    await pc.setLocalDescription();
    sendWS('answer', pc.localDescription);
    flushCandidates();
  }

  async function handleRemoteAnswer(answer) {
    if (!st.pc) return;
    await safeSetRemote(st.pc, answer);
    flushCandidates();
    // Encoding parameters only stick once negotiation has produced real encodings.
    if (st.audioSender) applyBitrateCap(st.audioSender, 48000);
    applyAdaptive();
  }

  function flushCandidates() {
    while (st.pendingCandidates.length && st.pc && st.pc.remoteDescription) {
      const c = st.pendingCandidates.shift();
      st.pc.addIceCandidate(c).catch(() => {});
    }
  }

  async function pollStats() {
    if (document.hidden || !st.pc || st.pc.connectionState !== 'connected') return;
    try {
      const stats = await st.pc.getStats();
      let recv = 0, lost = 0, freeze = 0, hasVideo = false;
      let rttNow = null, aRecv = 0, aLost = 0, outAvail = 0, aConc = 0, aSamp = 0, aJit = 0;
      // A shared screen is often perfectly still: "no new frame" there is not a network problem.
      const screenIds = new Set();
      Object.values(st.peerScreen).forEach((s) => s.getVideoTracks().forEach((t) => screenIds.add(t.id)));
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) {
          const rtt = Math.round(r.currentRoundTripTime * 1000);
          rttNow = rtt;
          st.rtt = rtt;
          st.rttMin = st.rttMin ? Math.min(st.rttMin + 0.5, rtt) : rtt;   // slowly-forgetting baseline
          if (r.availableOutgoingBitrate) outAvail = r.availableOutgoingBitrate;
          const quality = rtt < 120 ? 'ok' : rtt < 280 ? 'warn' : 'bad';
          setNetStatus(quality, st.videoPaused ? `${rtt}ms · صدا` : `${rtt}ms`);
        } else if (r.type === 'inbound-rtp' && r.kind === 'audio') {
          aRecv += r.packetsReceived || 0;
          aLost += Math.max(0, r.packetsLost || 0);
          aConc += r.concealedSamples || 0;
          aSamp += r.totalSamplesReceived || 0;
          if (r.jitter > aJit) aJit = r.jitter;
        } else if (r.type === 'inbound-rtp' && (r.kind === 'video' || r.mediaType === 'video')) {
          hasVideo = true;
          recv += r.packetsReceived || 0;
          lost += Math.max(0, r.packetsLost || 0);
          if (!screenIds.has(r.trackIdentifier)) freeze += r.freezeCount || 0;
        }
      });
      updateRecvQuality(hasVideo, recv, lost, freeze);

      // Keep our own sending rate inside what the uplink can really carry.
      if (outAvail > 0 && (!st.uplink || Math.abs(outAvail - st.uplink) / st.uplink > 0.25)) {
        st.uplink = outAvail;
        applyAdaptive();
      }
      const pa = st.audPrev; st.audPrev = { aRecv, aLost };
      const aTot = pa ? (aRecv - pa.aRecv) + (aLost - pa.aLost) : 0;
      const aLoss = pa && aTot > 20 ? Math.max(0, aLost - pa.aLost) / aTot : 0;
      evalVideoPause(rttNow, aLoss);
      adaptAudioJitter(aConc, aSamp, aJit);
    } catch {}
  }

  // Safety net: somebody is sharing their screen but we have no stream for it (it was dropped
  // while negotiating, or video was paused). Ask the server to re-send it.
  let screenMissingSince = 0;
  setInterval(() => {
    if (st.left || !st.pc || document.hidden) return;
    const sharer = Object.values(st.peers).find((p) => p.sharing && !st.peerScreen[p.id]);
    if (!sharer) { screenMissingSince = 0; return; }
    const now = Date.now();
    if (!screenMissingSince) { screenMissingSince = now; return; }
    if (now - screenMissingSince < 5000) return;
    screenMissingSince = now;
    if (st.videoPaused) setVideoPaused(false);   // a screen share is worth the bandwidth
    sendWS('screen_resync', {});
  }, 2500);

  // Audio jitter buffer follows the real network: small (low delay) while the link is clean,
  // larger (no robotic/choppy voice) when audio is being concealed or jitter is high.
  function adaptAudioJitter(conc, samp, jitterSec) {
    const pc = st.pc;
    if (!pc) return;
    const prev = st.audConc; st.audConc = { conc, samp };
    if (!prev || samp - prev.samp < 4800) return;
    const ratio = Math.max(0, conc - prev.conc) / (samp - prev.samp);
    let t = st.audJb || 60;
    if (ratio > 0.03 || jitterSec > 0.035) { t = Math.min(160, t + 30); st.audGood = 0; }
    else if (ratio < 0.005 && jitterSec < 0.015) { st.audGood = (st.audGood || 0) + 1; if (st.audGood >= 6) { t = Math.max(60, t - 10); st.audGood = 0; } }
    else st.audGood = 0;
    if (t === (st.audJb || 60)) return;
    st.audJb = t;
    try {
      pc.getReceivers().forEach((r) => {
        if (!r.track || r.track.kind !== 'audio') return;
        if ('jitterBufferTarget' in r) r.jitterBufferTarget = t;
        else if ('playoutDelayHint' in r) r.playoutDelayHint = t / 1000;
      });
    } catch {}
  }

  // Last resort for a very weak connection: audio-only. Voice stays smooth; video returns
  // automatically (with growing back-off) once the link recovers.
  function evalVideoPause(rtt, aLoss) {
    if (!st.videoPaused) {
      st.badWindows = st.rxLevel >= 3 ? st.badWindows + 1 : 0;
      if (st.rxLevel === 0) st.goodRun = (st.goodRun || 0) + 1; else st.goodRun = 0;
      if (st.goodRun >= 30) st.pauseMs = 30000;
      if (st.badWindows >= 4) setVideoPaused(true);
    } else {
      const ok = aLoss < 0.02 && rtt != null && rtt < 300;
      st.okWindows = ok ? st.okWindows + 1 : 0;
      if (Date.now() - st.pausedAt > st.pauseMs && st.okWindows >= 5) setVideoPaused(false);
    }
  }

  // Server-side video subscription = NOT (weak network pause OR page in background).
  // In the background only audio is needed: no video decoding, far less data and battery.
  function syncVideoSub() {
    sendWS('recv_video', { enabled: !(st.videoPaused || st.bgPaused) });
  }

  function setVideoPaused(paused) {
    st.videoPaused = paused;
    st.badWindows = st.okWindows = 0;
    st.rxLevel = 0;
    st.rxPrev = null;
    st.pausedAt = Date.now();
    if (paused) st.pauseMs = Math.min(st.pauseMs * 2, 240000);
    syncVideoSub();
    toast(paused ? 'اینترنت ضعیف است؛ موقتاً فقط صدا دریافت می‌شود تا ارتباط قطع نشود' : 'اتصال بهتر شد؛ تصویر دوباره فعال شد');
    renderAllTiles();
    updateStage();
    if (!paused) sendWS('pli', {});
  }

  // Measures how well we receive video and tells the server, which relays the worst
  // value to publishers so they lower resolution / fps / bitrate instead of freezing us.
  function updateRecvQuality(hasVideo, recv, lost, freeze) {
    const prev = st.rxPrev;
    st.rxPrev = { recv, lost, freeze };
    if (!hasVideo || !prev) return;
    const dR = recv - prev.recv, dL = lost - prev.lost, dF = freeze - prev.freeze;
    if (dR < 0 || dL < 0 || dF < 0) return; // a stream appeared/disappeared; skip this window
    const total = dR + dL;
    const loss = total > 20 ? dL / total : 0;
    const before = st.rxLevel;
    if (loss > 0.06 || dF > 0) {
      st.rxGood = 0;
      if (loss > 0.06) st.rxLevel = Math.min(3, st.rxLevel + (loss > 0.15 ? 2 : 1));
      else st.rxLevel = Math.max(st.rxLevel, Math.min(2, st.rxLevel + 1));   // freezes alone: reduce quality, never pause
    } else if (loss < 0.015) {
      if (++st.rxGood >= 3 && st.rxLevel > 0) { st.rxLevel--; st.rxGood = 0; }
    } else {
      st.rxGood = 0;
    }
    if (st.rxLevel !== before) sendWS('recv_quality', { level: st.rxLevel });
  }

  function setNetStatus(cls, text) {
    const b = $('#netBadge');
    b.className = 'net-badge ' + (cls === 'ok' ? '' : cls);
    $('#netText').textContent = text;
  }

  function getCamBitrate() {
    if (st.quality === 'auto') return IS_MOBILE ? 1200000 : 2200000;
    if (st.quality === 'fhd') return 3200000;
    if (st.quality === 'hd') return 2200000;
    if (st.quality === 'low') return 600000;
    return 1400000;
  }

  function applyBitrateCap(sender, maxBitrate, degradationPreference) {
    if (!sender) return;
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = maxBitrate;
      p.encodings[0].priority = 'high';
      p.encodings[0].networkPriority = 'high';
      if (degradationPreference) p.degradationPreference = degradationPreference;
      sender.setParameters(p).catch(() => {});
    } catch {}
  }

  function baseFps() {
    if (st.quality === 'auto') return IS_MOBILE ? 24 : 30;
    return st.quality === 'low' ? 20 : st.quality === 'balanced' ? 24 : 30;
  }

  // Every published stream is forwarded to all other participants, so in a bigger room each
  // receiver's downlink is (n-1) x bitrate. Budget it, otherwise 10 people saturate phones.
  function roomBitrateCap(kind) {
    const subs = Math.max(1, Math.min(Object.keys(st.peers).length, st.maxVideo || 99));
    const budget = kind === 'screen' ? 4000000 : 3000000;
    return Math.max(kind === 'screen' ? 400000 : 150000, Math.round(budget / subs));
  }

  function applyLevel(sender, baseBitrate, levels, basefps, degradation, kind, share) {
    if (!sender) return;
    const lv = levels[Math.max(0, Math.min(levels.length - 1, st.remoteLevel))];
    const crowd = Object.keys(st.peers).length + 1;
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      const e = p.encodings[0];
      let bitrate = Math.min(baseBitrate * lv.f, roomBitrateCap(kind));
      if (st.uplink > 0) bitrate = Math.min(bitrate, Math.max(100000, (st.uplink * 0.8 - 40000) * share));
      e.maxBitrate = Math.round(bitrate);
      let fps = lv.fps ? Math.min(lv.fps, basefps) : basefps;
      let scale = lv.scale;
      if (kind === 'cam' && crowd >= 7) { fps = Math.min(fps, 20); scale = Math.max(scale, 1.5); }
      // Big room, not currently a featured speaker: send a small, cheap picture (~240p).
      if (kind === 'cam' && st.lowTier) { bitrate = Math.min(bitrate, 130000); fps = Math.min(fps, 12); scale = Math.max(scale, 3); }
      e.maxFramerate = fps;
      e.scaleResolutionDownBy = scale;
      e.priority = 'high';
      e.networkPriority = 'high';
      if (degradation) p.degradationPreference = degradation;
      sender.setParameters(p).catch(() => {});
    } catch {}
  }

  // Applies the preset bitrate/fps for the current quality setting, scaled down by the
  // degradation level reported by the weakest subscriber.
  function applyAdaptive() {
    // Voice is sacred: under heavy congestion trim it to a still-clear 32 kbps (FEC stays on).
    if (st.audioSender) applyBitrateCap(st.audioSender, (st.videoPaused || st.remoteLevel >= 3) ? 32000 : 48000);
    const both = !!(st.camSender && st.screenSender);
    applyLevel(st.camSender, getCamBitrate(), CAM_LEVELS, baseFps(), 'maintain-framerate', 'cam', both ? 0.4 : 1);
    applyLevel(st.screenSender, 3000000, SCREEN_LEVELS, 24, 'maintain-resolution', 'screen', both ? 0.6 : 1);
  }

  // ---------- Tiles & Stage ----------
  // ---------- PDF presentation (pages rendered on the presenter's device) ----------
  // The PDF never leaves the presenter's browser: it is rendered to small JPEG pages that
  // the server only keeps in RAM while the presentation is live.
  const SL = { deck: '', total: 0, page: 1, by: '', name: '', key: '', mine: false, pdf: null, local: {}, want: 1, run: 0, shown: 0 };
  const SL_MAX_PAGES = 120, SL_MAX_FILE = 80 * 1024 * 1024;
  let pdfjsLib = null;

  async function loadPdfJs() {
    if (pdfjsLib) return pdfjsLib;
    const m = await import('/pdfjs/pdf.min.mjs');
    m.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
    pdfjsLib = m;
    return m;
  }

  function slideUrl(page) {
    return '/api/slide?room=' + encodeURIComponent(st.room) + '&deck=' + encodeURIComponent(SL.deck) + '&page=' + page;
  }

  function resetSlides() {
    SL.run++;                       // stops any running upload loop
    Object.values(SL.local).forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
    try { SL.pdf && SL.pdf.destroy && SL.pdf.destroy(); } catch {}
    Object.assign(SL, { deck: '', total: 0, page: 1, by: '', name: '', key: '', mine: false, pdf: null, local: {}, want: 1 });
  }

  function pickPdf() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/pdf,.pdf';
    inp.onchange = () => { const f = inp.files && inp.files[0]; if (f) startPresentation(f); };
    inp.click();
  }

  async function startPresentation(file) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('فقط فایل PDF پذیرفته می‌شود'); return; }
    if (file.size > SL_MAX_FILE) { toast('حجم فایل بیش از حد است'); return; }
    toast('در حال آماده‌سازی فایل...');
    try {
      const lib = await loadPdfJs();
      const buf = await file.arrayBuffer();
      const pdf = await lib.getDocument({ data: buf, isEvalSupported: false }).promise;
      if (pdf.numPages > SL_MAX_PAGES) { toast('حداکثر ' + SL_MAX_PAGES + ' صفحه مجاز است'); try { pdf.destroy(); } catch {} return; }
      st.pendingPdf = pdf;
      sendWS('slide_start', { total: pdf.numPages });
    } catch (e) {
      console.warn('pdf open failed', e);
      toast('باز کردن فایل PDF ممکن نشد');
    }
  }

  async function renderPageBlob(pdf, n) {
    const page = await pdf.getPage(n);
    const v1 = page.getViewport({ scale: 1 });
    const base = Math.max(0.5, Math.min(3, Math.min(1280 / v1.width, 1800 / v1.height)));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    const enc = (q) => new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
    let blob = null;
    // Keep every page small (RAM/disk on the server, bandwidth for everyone): shrink until <= ~250 KB.
    for (const [k, q] of [[1, 0.8], [1, 0.62], [0.75, 0.62], [0.55, 0.6]]) {
      const viewport = page.getViewport({ scale: base * k });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      blob = await enc(q);
      if (blob && blob.size <= 250 * 1024) break;
    }
    canvas.width = canvas.height = 0;
    try { page.cleanup(); } catch {}
    return blob;
  }

  async function uploadPage(deck, key, n, blob) {
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch('/api/slide?room=' + encodeURIComponent(st.room) + '&deck=' + deck + '&page=' + n,
          { method: 'PUT', headers: { 'X-Slide-Key': key }, body: blob });
        if (r.ok) return true;
        if (r.status === 403 || r.status === 413) return false;
      } catch {}
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
    return false;
  }

  // Renders pages in order (the page the presenter is looking at first) and uploads them.
  async function slidePipeline(run) {
    const pdf = SL.pdf, deck = SL.deck, key = SL.key, total = SL.total;
    const done = new Set();
    const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 400 }) : setTimeout(r, 40)));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    while (done.size < total && SL.run === run) {
      // Next page = the one being viewed, then the following ones, then wrap to the start.
      let n = 0;
      for (let i = 0; i < total && !n; i++) {
        const c = ((Math.max(1, SL.want) - 1 + i) % total) + 1;
        if (!done.has(c)) n = c;
      }
      if (!n) break;
      done.add(n);
      const near = n >= SL.want && n <= SL.want + 2;   // pages the audience needs right now
      // Never compete with the call: far-away pages wait while the network is struggling or the
      // round-trip time is rising (our uploads share the uplink with audio/video).
      while (SL.run === run && !near && ((st.remoteLevel | 0) >= 2 || (st.rxLevel | 0) >= 2 || st.videoPaused ||
             (st.rtt && st.rttMin && st.rtt > st.rttMin + 60))) {
        await sleep(1500);
      }
      if (SL.run !== run) return;
      try {
        await idle();                                  // render only when the page/audio thread is idle
        const blob = await renderPageBlob(pdf, n);
        if (SL.run !== run) return;
        if (!blob) continue;
        SL.local[n] = URL.createObjectURL(blob);
        if (SL.page === n) renderSlide();
        const ok = await uploadPage(deck, key, n, blob);
        if (!ok && SL.run === run) { toast('ارسال صفحه ' + n + ' ناموفق بود (حجم یا اتصال)'); }
        // Pace the uplink: ~60 KB/s for background pages (a ~20 KB page every ~350 ms at most).
        await sleep(near ? 120 : Math.max(500, Math.round(blob.size / 60)));
      } catch (e) { console.warn('slide page', n, e); }
    }
  }

  function preloadSlide(n) {
    if (SL.mine || n < 1 || n > SL.total) return;
    if (st.videoPaused || (st.rxLevel | 0) >= 2) return;   // weak network: only the page being viewed
    fetchSlide(n, SL.deck, () => false);
  }

  // Loads a page with retries (the presenter may still be uploading it).
  function fetchSlide(n, deck, cancelled) {
    return new Promise((resolve) => {
      let tries = 0;
      const attempt = () => {
        if (cancelled() || SL.deck !== deck) return resolve(null);
        const img = new Image();
        img.onload = () => resolve(img.src);
        img.onerror = () => { if (++tries > 45) return resolve(null); setTimeout(attempt, Math.min(2500, 500 + tries * 200)); };
        img.src = slideUrl(n);
      };
      attempt();
    });
  }

  function setSlideLoading(on) {
    const v = $('#slideView');
    if (v) v.classList.toggle('loading', !!on);
  }

  // Swap in the new page only once it is decoded, then lift the frosted glass.
  async function showSlideImg(src, ticket) {
    const img = $('#slideImg');
    $('#slideMsg').textContent = '';
    if (img.getAttribute('src') !== src) {
      img.src = src;
      try { await img.decode(); } catch {}
    }
    if (ticket === SL.shown) { img.dataset.key = SL.deck + ':' + SL.page; setSlideLoading(false); }
  }

  async function renderSlide() {
    const img = $('#slideImg'), msg = $('#slideMsg');
    if (!img) return;
    const n = SL.page, deck = SL.deck, ticket = ++SL.shown;
    $('#slidePos').textContent = n + ' / ' + SL.total;
    const ctl = $('#slideCtl');
    ctl.classList.toggle('viewer', !SL.mine);
    $('#slideStop').classList.toggle('hidden', !(SL.mine || st.isHost));
    $('#stageLabel').textContent = 'ارائه ' + (SL.name || '') + ' — صفحه ' + n + ' از ' + SL.total;
    if (SL.mine) SL.want = n;
    if (img.dataset.key === deck + ':' + n && img.getAttribute('src')) { setSlideLoading(false); return; }   // already showing it
    if (SL.mine) {
      if (SL.local[n]) showSlideImg(SL.local[n], ticket);
      else setSlideLoading(true);
      return;
    }
    msg.textContent = '';
    setSlideLoading(true);
    const src = await fetchSlide(n, deck, () => ticket !== SL.shown);
    if (ticket !== SL.shown || SL.deck !== deck) return;
    if (src) { showSlideImg(src, ticket); preloadSlide(n + 1); preloadSlide(n + 2); preloadSlide(n - 1); }
    else { setSlideLoading(false); msg.textContent = 'صفحه در دسترس نیست'; }
  }

  function gotoSlide(n) {
    if (!SL.mine || n < 1 || n > SL.total || n === SL.page) return;
    SL.page = n;
    sendWS('slide_page', { page: n });
    renderSlide();
  }

  function onSlideState(p) {
    const was = SL.deck;
    if (!p.deck) {
      if (was) toast('ارائه پایان یافت');
      resetSlides();
      updatePdfBtn();
      updateStage();
      return;
    }
    const isNew = p.deck !== was;
    if (isNew) { resetSlides(); SL.deck = p.deck; }
    SL.total = p.total | 0;
    SL.page = p.page | 0 || 1;
    SL.by = p.by || '';
    SL.name = p.name || '';
    if (SL.by !== st.peerId) SL.mine = false;
    if (isNew && SL.by !== st.peerId) toast((SL.name || 'یک شرکت‌کننده') + ' ارائه‌ای را شروع کرد');
    updatePdfBtn();
    updateStage();
  }

  function onSlideReady(p) {
    const pdf = st.pendingPdf;
    st.pendingPdf = null;
    if (!pdf || !p.deck) return;
    // slide_state (broadcast right before/after) already created SL.deck; make sure it is ours.
    if (SL.deck !== p.deck) { resetSlides(); SL.deck = p.deck; SL.total = pdf.numPages; SL.page = 1; SL.by = st.peerId; SL.name = st.name; }
    SL.key = p.key; SL.pdf = pdf; SL.mine = true; SL.want = SL.page || 1;
    updatePdfBtn();
    updateStage();
    slidePipeline(++SL.run);
  }

  function updatePdfBtn() {
    const b = $('#mPdfBtn');
    if (b) b.textContent = (SL.deck && (SL.mine || st.isHost)) ? 'پایان ارائه PDF' : 'ارائه فایل PDF';
  }

  $('#mPdfBtn').onclick = () => {
    $('#moreMenu').classList.add('hidden');
    if (SL.deck && (SL.mine || st.isHost)) sendWS('slide_stop', {});
    else if (SL.deck) toast('شخص دیگری در حال ارائه است');
    else pickPdf();
  };
  $('#slidePrev').onclick = () => gotoSlide(SL.page - 1);
  $('#slideNext').onclick = () => gotoSlide(SL.page + 1);
  $('#slideStop').onclick = () => sendWS('slide_stop', {});
  document.addEventListener('keydown', (e) => {
    if (!SL.mine || /INPUT|TEXTAREA/.test((e.target && e.target.tagName) || '')) return;
    if (e.key === 'ArrowLeft' || e.key === 'PageDown') gotoSlide(SL.page + 1);
    else if (e.key === 'ArrowRight' || e.key === 'PageUp') gotoSlide(SL.page - 1);
  });

  // Speaker ordering: someone who talks for 2+ s moves to the front (after you); it stays
  // there at least 5 s so tiles never jump around. Uses CSS `order`, so videos are not
  // re-attached and keep playing.
  const talkSince = {};
  let lastPromote = 0;
  const tileOrder = [];
  function noteTalking(id, talking) {
    if (id === 'me') return;
    const now = Date.now();
    if (!talking) { delete talkSince[id]; return; }
    const t0 = talkSince[id] || (talkSince[id] = now);
    if (now - t0 < 2000 || now - lastPromote < 5000) return;
    const idx = tileOrder.indexOf(id);
    if (idx !== -1 && idx < 2) return;               // already at the front
    if (idx !== -1) tileOrder.splice(idx, 1);
    tileOrder.unshift(id);
    lastPromote = now;
    applyTileOrder();
  }
  function applyTileOrder() {
    const g = document.getElementById('grid');
    if (!g) return;
    g.querySelectorAll('.tile').forEach((t) => {
      const id = t.id.replace('tile-', '');
      if (id === 'me') { t.style.order = -1; return; }
      let i = tileOrder.indexOf(id);
      if (i === -1) { tileOrder.push(id); i = tileOrder.length - 1; }
      t.style.order = i;
    });
    for (let i = tileOrder.length - 1; i >= 0; i--) if (!st.peers[tileOrder[i]]) tileOrder.splice(i, 1);
  }

  // Google-Meet-like tile layout: equal rectangles that fill the area; on phones two per
  // row (a single/pair stacks full width) and the rest scrolls downward.
  function layoutGrid() {
    const g = document.getElementById('grid');
    if (!g) return;
    applyTileOrder();
    const staged = !!g.closest('.has-stage');   // presentation / shared screen on top, people below
    const n = g.children.length;
    if (!n) return;
    const gap = 10;
    const W = g.clientWidth, H = g.clientHeight;
    if (W < 50 || H < 50) return;
    let cols, tw, th;
    if (staged) {
      const R = 16 / 9;
      if (W < 560) {                           // phone: two per row, scroll down
        cols = n === 1 ? 1 : 2;
        tw = (W - gap * (cols - 1)) / cols;
        if (n === 1) tw = Math.min(W, H * R);
        th = Math.max(80, Math.min(H, tw / R));
      } else {
        let best = null;
        for (let c = 1; c <= n; c++) {
          const r = Math.ceil(n / c);
          let w = (W - gap * (c - 1)) / c, h = (H - gap * (r - 1)) / r;
          if (w / h > R) w = h * R; else h = w / R;
          if (!best || w * h > best.w * best.h) best = { c, w, h };
        }
        if (best.w < 130) {                    // too many: fixed size, scroll
          const c = Math.max(1, Math.floor((W + gap) / (130 + gap)));
          const w = (W - gap * (c - 1)) / c;
          best = { c, w, h: w / R };
        }
        cols = best.c; tw = best.w; th = best.h;
      }
    } else if (H > W * 1.05 || W < 560) {     // portrait / phone
      if (n === 1) { cols = 1; tw = W; th = Math.min(H, W * 1.2); }
      else if (n === 2) { cols = 1; tw = W; th = Math.max(120, (H - gap) / 2); th = Math.min(th, W * 0.75); }
      else {
        cols = 2; tw = (W - gap) / 2;
        const rows = Math.ceil(n / 2);
        const fit = (H - gap * (rows - 1)) / rows;
        th = Math.min(Math.max(fit, 120), tw * 1.1);
      }
    } else {                                   // desktop / landscape: best 16:9 fit
      const R = 16 / 9, MINW = 200;
      let best = null;
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        let w = (W - gap * (c - 1)) / c, h = (H - gap * (r - 1)) / r;
        if (w / h > R) w = h * R; else h = w / R;
        if (!best || w * h > best.w * best.h) best = { c, w, h };
      }
      if (best.w < MINW) {                     // too many: fixed min size, scroll down
        const c = Math.max(1, Math.floor((W + gap) / (MINW + gap)));
        const w = (W - gap * (c - 1)) / c;
        best = { c, w, h: w / R };
      }
      cols = best.c; tw = best.w; th = best.h;
    }
    g.style.setProperty('--cols', cols);
    g.style.setProperty('--tw', Math.floor(tw) + 'px');
    g.style.setProperty('--th', Math.floor(th) + 'px');
  }
  (function initGridLayout() {
    const g = document.getElementById('grid');
    if (!g) return;
    let raf = 0;
    const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layoutGrid(); }); };
    try { new ResizeObserver(sched).observe(g); } catch (_) { window.addEventListener('resize', sched); }
    try { new MutationObserver(sched).observe(g, { childList: true }); } catch (_) {}
    try { new MutationObserver(sched).observe(document.getElementById('mediaArea'), { attributes: true, attributeFilter: ['class'] }); } catch (_) {}
    window.addEventListener('orientationchange', () => setTimeout(sched, 250));
    // Scrolled-out tiles (many users on a phone) stop rendering: less CPU/battery, same audio.
    try {
      const io = new IntersectionObserver((es) => {
        es.forEach((e) => {
          const t = e.target, v = t.querySelector('video');
          if (!v) return;
          if (e.isIntersecting) { delete t.dataset.off; if (v.srcObject && v.paused) v.play().catch(() => {}); }
          else { t.dataset.off = '1'; if (!document.hidden) v.pause(); }
        });
      }, { root: g, threshold: 0.01 });
      new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && n.classList.contains('tile') && io.observe(n)))).observe(g, { childList: true });
      g.querySelectorAll('.tile').forEach((n) => io.observe(n));
    } catch (_) {}
  })();

  function renderSelfTile() {
    let tile = document.getElementById('tile-me');
    if (!tile) {
      tile = createTileEl('me', st.name + ' (شما)', true);
      $('#grid').prepend(tile);
    }
    updateSelfTile();
    if (st.audioStream) watchAudio(st.audioStream, 'me');
  }

  function updateSelfTile() {
    const tile = document.getElementById('tile-me');
    if (!tile) return;
    const video = tile.querySelector('video');
    const av = tile.querySelector('.tile-avatar');
    if (!st.camOff && st.camStream) {
      if (video.srcObject !== st.camStream) video.srcObject = st.camStream;
      video.classList.toggle('no-mirror', st.facing === 'environment');   // back camera is not mirrored
      av.classList.add('hidden');
    } else {
      video.srcObject = null;
      av.classList.remove('hidden');
    }
    tile.querySelector('.mut-badge').classList.toggle('hidden', !st.muted);
    tile.querySelector('.hand-badge').classList.toggle('hidden', !st.handRaised);
  }

  function renderAllTiles() {
    // Remove stale tiles
    $$('.tile').forEach((el) => {
      const id = el.id.replace('tile-', '');
      if (id !== 'me' && !st.peers[id]) el.remove();
    });
    renderSelfTile();
    Object.keys(st.peers).forEach((id) => {
      if (!document.getElementById('tile-' + id)) {
        const p = st.peers[id];
        $('#grid').appendChild(createTileEl(id, p.name, false));
      }
      updatePeerTile(id);
    });
  }

  function updatePeerTile(id) {
    const p = st.peers[id];
    const tile = document.getElementById('tile-' + id);
    if (!p || !tile) return;
    const video = tile.querySelector('video');
    const av = tile.querySelector('.tile-avatar');
    const stream = st.peerCam[id];
    const hasVid = !st.videoSet || st.videoSet.has(id);
    if (!p.camOff && stream && !st.videoPaused && hasVid) {
      if (video.srcObject !== stream) video.srcObject = stream;
      if (tile.dataset.off !== '1') video.play().catch(() => {});
      av.classList.add('hidden');
    } else {
      video.srcObject = null;
      av.classList.remove('hidden');
    }
    tile.querySelector('.mut-badge').classList.toggle('hidden', !p.muted);
    tile.querySelector('.hand-badge').classList.toggle('hidden', !p.handRaised);
  }

  function createTileEl(id, name, isSelf) {
    const tile = document.createElement('div');
    tile.className = 'tile' + (isSelf ? ' self' : '');
    tile.id = 'tile-' + id;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    if (isSelf) {
      video.muted = true;
      video.className = 'cam-video';
    }

    const avWrap = document.createElement('div');
    avWrap.className = 'tile-avatar';
    const av = document.createElement('div');
    av.className = 'av';
    av.textContent = initial(name);
    avWrap.appendChild(av);

    const pinBtn = document.createElement('button');
    pinBtn.className = 'tile-pin';
    pinBtn.innerHTML = ICO.pin;
    pinBtn.title = 'پین کردن در صفحه اصلی';
    pinBtn.onclick = () => {
      st.pinnedId = st.pinnedId === id ? null : id;
      sendWS('pin', { peerId: st.pinnedId && st.pinnedId !== 'me' ? st.pinnedId : '' });
      updateStage();
    };

    const footer = document.createElement('div');
    footer.className = 'tile-footer';
    const nm = document.createElement('span');
    nm.className = 'tile-name';
    nm.textContent = name;

    const badges = document.createElement('div');
    badges.className = 'tile-badges';
    const hand = document.createElement('span');
    hand.className = 'tile-badge hand-badge hidden';
    hand.innerHTML = ICO.handSm;
    const mut = document.createElement('span');
    mut.className = 'tile-badge mut-badge hidden';
    mut.innerHTML = ICO.micOffSm;
    badges.append(hand, mut);
    footer.append(nm, badges);

    tile.append(video, avWrap, pinBtn, footer);
    return tile;
  }

  function updateStage() {
    const mediaArea = $('#mediaArea');
    const stageWrap = $('#stageWrap');
    const stageVideo = $('#stageVideo');

    if (SL.deck) {
      mediaArea.classList.add('has-stage');
      stageWrap.classList.remove('hidden');
      stageWrap.classList.add('slide-mode');
      stageVideo.srcObject = null;
      $('#unpinBtn').classList.add('hidden');
      renderSlide();
      return;
    }
    stageWrap.classList.remove('slide-mode');

    if (st.layout === 'grid' && !st.pinnedId) {
      mediaArea.classList.remove('has-stage');
      stageWrap.classList.add('hidden');
      stageVideo.srcObject = null;
      return;
    }

    // Priority 1: Remote screen share
    const screenPeerId = Object.keys(st.peerScreen)[0];
    if (screenPeerId) {   // someone is sharing: always show it, whatever layout/pin the viewer had
      mediaArea.classList.add('has-stage');
      stageWrap.classList.remove('hidden');
      if (stageVideo.srcObject !== st.peerScreen[screenPeerId]) {
        stageVideo.srcObject = st.peerScreen[screenPeerId];
        stageVideo.muted = true;
        stageVideo.play().catch(() => {});
      }
      $('#stageLabel').textContent = `صفحه ${st.peers[screenPeerId]?.name || ''}`;
      $('#unpinBtn').classList.add('hidden');
      return;
    }

    // Priority 2: Local screen share preview
    if (st.sharing && st.screenStream && !st.pinnedId && st.layout !== 'grid') {
      mediaArea.classList.add('has-stage');
      stageWrap.classList.remove('hidden');
      if (stageVideo.srcObject !== st.screenStream) {
        stageVideo.srcObject = st.screenStream;
        stageVideo.muted = true;
        stageVideo.play().catch(() => {});
      }
      $('#stageLabel').textContent = 'شما در حال اشتراک صفحه هستید';
      $('#unpinBtn').classList.add('hidden');
      return;
    }

    // Priority 3: Pinned participant
    if (st.pinnedId) {
      const isMe = st.pinnedId === 'me';
      const stream = isMe ? st.camStream : st.peerCam[st.pinnedId];
      const name = isMe ? st.name + ' (شما)' : (st.peers[st.pinnedId]?.name || '');
      if (stream) {
        mediaArea.classList.add('has-stage');
        stageWrap.classList.remove('hidden');
        stageVideo.srcObject = stream;
        $('#stageLabel').textContent = `پین‌شده: ${name}`;
        $('#unpinBtn').classList.remove('hidden');
        return;
      }
    }

    mediaArea.classList.remove('has-stage');
    stageWrap.classList.add('hidden');
    stageVideo.srcObject = null;
  }

  // ---------- Controls ----------
  function sendState() {
    sendWS('state', {
      muted: st.muted,
      camOff: st.camOff,
      sharing: st.sharing,
      handRaised: st.handRaised,
    });
  }

  function toggleMic() {
    st.muted = !st.muted;
    if (!st.muted) ensureLocalMedia(); // coming back from the background: make sure the mic is alive
    try { if (navigator.mediaSession && navigator.mediaSession.setMicrophoneActive) navigator.mediaSession.setMicrophoneActive(!st.muted); } catch {}
    if (st.pipDraw) st.pipDraw();
    if (st.audioStream) st.audioStream.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
    syncControlButtons();
    updateSelfTile();
    sendState();
  }

  async function toggleCam() {
    if (st.camOff) {
      try {
        st.camStream = await navigator.mediaDevices.getUserMedia({
          video: getVideoConstraints($('#callCamSelect').value),
        });
        st.camOff = false;
        const vt = st.camStream.getVideoTracks()[0];
        if ('contentHint' in vt) vt.contentHint = 'motion';
        if (st.pc) {
          sendWS('track_hint', { streamId: st.camStream.id, kind: 'cam' });
          st.camSender = st.pc.addTrack(vt, st.camStream);
          applyAdaptive();
        }
      } catch {
        toast('دوربین در دسترس نیست');
        return;
      }
    } else {
      st.camOff = true;
      if (st.pc && st.camSender) {
        try { st.pc.removeTrack(st.camSender); } catch {}
        st.camSender = null;
      }
      if (st.camStream) {
        st.camStream.getTracks().forEach((t) => t.stop());
        st.camStream = null;
      }
    }
    syncControlButtons();
    updateSelfTile();
    sendState();
  }

  // Front/back (or next) camera. Phones usually cannot open two cameras at once, so the old one
  // is released first; if the new one fails the old one is restored.
  async function flipCamera() {
    if (st.camOff || !st.camStream || st.flipping) return;
    st.flipping = true;
    const btn = $('#flipBtn');
    btn.classList.add('spin');
    const oldTrack = st.camStream.getVideoTracks()[0];
    const oldSet = (oldTrack && oldTrack.getSettings && oldTrack.getSettings()) || {};
    const base = getVideoConstraints('');
    delete base.deviceId;
    const open = async (extra) => (await navigator.mediaDevices.getUserMedia({ video: { ...base, ...extra } })).getVideoTracks()[0];
    let nt = null, facing = st.facing || 'user';
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      if (oldTrack) oldTrack.stop();
      const want = (oldSet.facingMode === 'environment' || facing === 'environment') ? 'user' : 'environment';
      if (IS_MOBILE || oldSet.facingMode) {
        try { nt = await open({ facingMode: { exact: want } }); facing = want; } catch {}
      }
      if (!nt && devs.length > 1) {
        const i = devs.findIndex((d) => d.deviceId === oldSet.deviceId);
        const nd = devs[(i + 1) % devs.length];
        nt = await open({ deviceId: { exact: nd.deviceId } });
        facing = /back|rear|environment|پشت/i.test(nd.label || '') ? 'environment' : 'user';
        try { $('#callCamSelect').value = nd.deviceId; } catch {}
      }
      if (!nt) throw new Error('no other camera');
    } catch (e) {
      try { nt = await open({ deviceId: oldSet.deviceId ? { exact: oldSet.deviceId } : undefined }); } catch {}
      if (nt) toast('دوربین دیگری در دسترس نیست'); else toast('خطا در تعویض دوربین');
      facing = st.facing || 'user';
    }
    if (nt) {
      if ('contentHint' in nt) nt.contentHint = 'motion';
      try { if (st.camSender) await st.camSender.replaceTrack(nt); } catch {}
      st.camStream = new MediaStream([nt]);
      st.facing = facing;
      updateSelfTile();
      applyAdaptive();
    }
    setTimeout(() => btn.classList.remove('spin'), 400);
    st.flipping = false;
  }
  $('#flipBtn').onclick = flipCamera;

  async function toggleShare() {
    if (st.sharing) {
      stopShare();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      toast('مرورگر این دستگاه از اشتراک صفحه پشتیبانی نمی‌کند');
      return;
    }
    try {
      st.screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 } },
        audio: false,
      });
    } catch {
      return;
    }
    st.sharing = true;
    const vt = st.screenStream.getVideoTracks()[0];
    if ('contentHint' in vt) vt.contentHint = 'detail';
    vt.onended = stopShare;
    if (st.pc) {
      sendWS('track_hint', { streamId: st.screenStream.id, kind: 'screen' });
      st.screenSender = st.pc.addTrack(vt, st.screenStream);
      applyAdaptive();
    }
    syncControlButtons();
    sendState();
    updateStage();
  }

  function stopShare() {
    if (!st.sharing) return;
    st.sharing = false;
    if (st.pc && st.screenSender) {
      try { st.pc.removeTrack(st.screenSender); } catch {}
      st.screenSender = null;
    }
    if (st.screenStream) {
      st.screenStream.getTracks().forEach((t) => t.stop());
      st.screenStream = null;
    }
    syncControlButtons();
    sendState();
    updateStage();
  }

  function toggleHand() {
    st.handRaised = !st.handRaised;
    syncControlButtons();
    updateSelfTile();
    sendState();
  }

  // ---------- Side Panel: Chat & People ----------
  function openSide(tab) {
    const panel = $('#sidePanel');
    if (!panel.classList.contains('hidden') && st.sideTab === tab) {
      panel.classList.add('hidden');
      return;
    }
    st.sideTab = tab;
    panel.classList.remove('hidden');
    $$('.side-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#chatTab').classList.toggle('hidden', tab !== 'chat');
    $('#peopleTab').classList.toggle('hidden', tab !== 'people');
    if (tab === 'chat') {
      st.unreadChat = 0;
      $('#chatBadge').classList.add('hidden');
      $('#mChatCount').classList.add('hidden');
      $('#chatInput').focus();
    }
  }

  function appendChat(m) {
    const item = document.createElement('div');
    item.className = 'chat-item';
    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    const who = document.createElement('span');
    who.textContent = m.peerId === st.peerId ? `${m.name} (شما)` : m.name;
    const tm = document.createElement('span');
    tm.textContent = new Date(m.ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    meta.append(who, tm);
    const body = document.createElement('div');
    body.textContent = m.text;
    item.append(meta, body);
    $('#chatList').appendChild(item);
    $('#chatList').scrollTop = $('#chatList').scrollHeight;
  }

  function renderPeopleList() {
    const all = [
      { id: st.peerId, name: st.name + ' (شما)', isHost: st.isHost, muted: st.muted, handRaised: st.handRaised, self: true },
      ...Object.values(st.peers),
    ];
    $('#peopleCount').textContent = all.length;
    $('#peopleBadge').textContent = all.length;

    const list = $('#peopleList');
    list.innerHTML = '';
    all.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'person-row';
      const info = document.createElement('div');
      info.className = 'person-info';
      const av = document.createElement('div');
      av.className = 'person-av';
      av.textContent = initial(p.name);
      const nm = document.createElement('span');
      nm.textContent = p.name + (p.isHost ? ' (میزبان)' : '');
      info.append(av, nm);

      const acts = document.createElement('div');
      acts.className = 'person-actions';
      if (p.handRaised) {
        const hs = document.createElement('span');
        hs.innerHTML = ICO.handSm;
        acts.appendChild(hs);
      }
      const ms = document.createElement('span');
      ms.innerHTML = p.muted ? ICO.micOffSm : ICO.micSm;
      acts.appendChild(ms);

      if (st.isHost && !p.self) {
        const mBtn = document.createElement('button');
        mBtn.className = 'p-act';
        mBtn.textContent = 'بی‌صدا';
        mBtn.onclick = () => sendWS('host_mute', { targetId: p.id });

        const kBtn = document.createElement('button');
        kBtn.className = 'p-act danger';
        kBtn.textContent = 'اخراج';
        kBtn.onclick = () => sendWS('host_kick', { targetId: p.id });
        acts.append(mBtn, kBtn);
      }

      row.append(info, acts);
      list.appendChild(row);
    });
  }

  function updateLockBtn() {
    $('#lockRoomBtn').textContent = st.locked ? 'باز کردن قفل اتاق' : 'قفل کردن اتاق';
  }

  function spawnReaction(emoji, name) {
    const el = document.createElement('div');
    el.className = 'float-react';
    el.style.left = (10 + Math.random() * 75) + '%';
    el.innerHTML = `<div class="em">${emoji}</div><div class="nm"></div>`;
    el.querySelector('.nm').textContent = name;
    $('#reactionsLayer').appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  function copyInviteLink(roomCode) {
    const link = buildShareLink(roomCode || st.room);
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject())
      .then(() => toast('لینک دعوت کپی شد ✓'))
      .catch(() => prompt('لینک دعوت:', link));
  }

  function leaveCall(reload = true) {
    st.left = true;
    try { sessionStorage.removeItem('ml_ht_' + st.room); } catch {}
    clearTimeout(st.reconnectTimer);
    stopKeepAlive();
    clearInterval(st.pingTimer);
    clearInterval(st.statsTimer);
    clearInterval(st.timerInterval);
    sendWS('leave', {});
    if (st.ws) try { st.ws.close(); } catch {}
    if (st.pc) try { st.pc.close(); } catch {}
    if (st.audioStream) st.audioStream.getTracks().forEach((t) => t.stop());
    if (st.camStream) st.camStream.getTracks().forEach((t) => t.stop());
    if (st.screenStream) st.screenStream.getTracks().forEach((t) => t.stop());
    if (reload) {
      try { sessionStorage.setItem('ml_last_room', st.room || ''); } catch {}
      location.href = '/?bye=1';
    } else {
      $('#callView').classList.add('hidden');
      $('#lobby').classList.remove('hidden');
    }
  }

  // ---------- Background survival (mobile) ----------
  function makeSilentWavUrl() {
    const rate = 8000, n = rate; // 1 second of 8-bit mono silence
    const buf = new ArrayBuffer(44 + n);
    const v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    w(36, 'data'); v.setUint32(40, n, true);
    new Uint8Array(buf, 44).fill(128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  // Keeps the page "alive" while in the background: an active (silent) media session,
  // a held Web Lock (Chrome does not freeze such pages) and the screen wake lock.
  function startKeepAlive() {
    try {
      if (!st.keepAudio) {
        st.keepAudio = new Audio(makeSilentWavUrl());
        st.keepAudio.loop = true;
        st.keepAudio.setAttribute('playsinline', '');
      }
      st.keepAudio.play().catch(() => {});
    } catch {}
    try {
      if (!st.lockHeld && navigator.locks && navigator.locks.request) {
        st.lockHeld = true;
        navigator.locks.request('meetlite-keepalive-' + st.peerId, () => new Promise((resolve) => { st.releaseLock = resolve; })).catch(() => {});
      }
    } catch {}
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'جلسه ' + st.room, artist: 'دیدار' });
        navigator.mediaSession.playbackState = 'playing';
        try { navigator.mediaSession.setActionHandler('hangup', () => leaveCall(true)); } catch {}
        try { navigator.mediaSession.setActionHandler('enterpictureinpicture', () => tryPiP().catch(() => {})); } catch {}
        try { if (navigator.mediaSession.setMicrophoneActive) navigator.mediaSession.setMicrophoneActive(!st.muted); } catch {}
        try { navigator.mediaSession.setActionHandler('togglemicrophone', () => toggleMic()); } catch {}
      }
    } catch {}
  }

  // Picture-in-picture keeps the call "in the foreground" for the browser, so on a phone the
  // microphone keeps capturing after the user leaves the page (like Meet/Zoom on the web).
  // The PiP window shows a small call card rendered on a canvas (works even without video).
  function ensurePipCard() {
    if (st.pipVideo) return st.pipVideo;
    const c = document.createElement('canvas');
    c.width = 480; c.height = 270;
    const ctx = c.getContext('2d');
    st.pipDraw = () => {
      ctx.fillStyle = '#0b1f24'; ctx.fillRect(0, 0, 480, 270);
      ctx.fillStyle = st.muted ? '#e5484d' : '#2dd4bf';
      ctx.beginPath(); ctx.arc(240, 105, 46, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText(st.muted ? 'میکروفون خاموش' : 'میکروفون روشن', 240, 195);
      ctx.font = '16px sans-serif'; ctx.fillStyle = '#9fb3b8';
      ctx.fillText('جلسه ' + st.room, 240, 228);
    };
    st.pipDraw();
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true;
    v.srcObject = c.captureStream(2);
    v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0';
    document.body.appendChild(v);
    v.addEventListener('enterpictureinpicture', () => {
      clearInterval(st.pipTimer);
      st.pipTimer = setInterval(() => st.pipDraw && st.pipDraw(), 1000); // only while the window is open
    });
    v.addEventListener('leavepictureinpicture', () => { clearInterval(st.pipTimer); resumeSession(); });
    v.play().catch(() => {});
    st.pipVideo = v;
    return v;
  }

  async function tryPiP() {
    const v = ensurePipCard();
    if (st.pipDraw) st.pipDraw();
    try { await v.play(); } catch {}
    if (document.pictureInPictureElement) return true;
    if (document.pictureInPictureEnabled && v.requestPictureInPicture) {
      await v.requestPictureInPicture();
      return true;
    }
    if (v.webkitSupportsPresentationMode && v.webkitSupportsPresentationMode('picture-in-picture')) {
      v.webkitSetPresentationMode('picture-in-picture'); // iOS Safari
      return true;
    }
    return false;
  }

  function stopKeepAlive() {
    try { clearInterval(st.pipTimer); if (document.pictureInPictureElement) document.exitPictureInPicture(); } catch {}
    try { if (st.pipVideo) { st.pipVideo.remove(); st.pipVideo = null; } } catch {}
    try { if (st.keepAudio) st.keepAudio.pause(); } catch {}
    try { if (st.releaseLock) st.releaseLock(); st.lockHeld = false; } catch {}
    try { if (st.wakeLock) st.wakeLock.release(); st.wakeLock = null; } catch {}
    try { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none'; } catch {}
  }

  async function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator) || st.wakeLock || document.hidden || st.left) return;
      st.wakeLock = await navigator.wakeLock.request('screen');
      st.wakeLock.addEventListener('release', () => { st.wakeLock = null; });
    } catch {}
  }

  // Mobile browsers end camera/mic tracks while in the background; get them back.
  function watchMicTrack(track) {
    track.addEventListener('mute', () => { if (document.hidden) st.micCut = true; });
  }

  async function refreshDeadMic() {
    const at = st.audioStream && st.audioStream.getAudioTracks()[0];
    if (at && at.readyState === 'live') { at.enabled = !st.muted; return; }
    try {
      const ns = tuneMic(await Promise.race([
        navigator.mediaDevices.getUserMedia({ audio: audioConstraints($('#callMicSelect').value) }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('mic timeout')), 4000)),
      ]));
      ns.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
      st.audioStream = ns;
      watchAudio(ns, 'me');
    } catch {}
  }

  async function ensureLocalMedia(force) {
    if (st.ensuring || st.left || !st.pc) return;
    st.ensuring = true;
    try {
      const at = st.audioStream && st.audioStream.getAudioTracks()[0];
      if (!at || at.readyState === 'ended' || (force && at.muted)) {
        const ns = tuneMic(await navigator.mediaDevices.getUserMedia({ audio: audioConstraints($('#callMicSelect').value) }));
        const nt = ns.getAudioTracks()[0];
        nt.enabled = !st.muted;
        if ('contentHint' in nt) nt.contentHint = 'speech';
        watchMicTrack(nt);
        if (st.audioSender) await st.audioSender.replaceTrack(nt);
        st.audioStream = ns;
        watchAudio(ns, 'me');
      }
      // The sender must carry the live microphone track (a reconnect can leave an old one).
      const cur = st.audioStream && st.audioStream.getAudioTracks()[0];
      if (cur && st.audioSender && st.audioSender.track !== cur) await st.audioSender.replaceTrack(cur);
    } catch {}
    try {
      if (!st.camOff && st.camSender) {
        const vt = st.camStream && st.camStream.getVideoTracks()[0];
        if (!vt || vt.readyState === 'ended') {
          const ns = await navigator.mediaDevices.getUserMedia({ video: getVideoConstraints($('#callCamSelect').value) });
          const nt = ns.getVideoTracks()[0];
          if ('contentHint' in nt) nt.contentHint = 'motion';
          await st.camSender.replaceTrack(nt);
          st.camStream = ns;
          updateSelfTile();
        }
      }
    } catch {}
    st.ensuring = false;
  }

  // Called whenever the page comes back (tab switch, app switch, unlock, network change).
  function resumeSession() {
    if (st.left || $('#callView').classList.contains('hidden')) return;
    try { if (ac && ac.state === 'suspended') ac.resume(); } catch {}
    try { if (chimeCtx && chimeCtx.state === 'suspended') chimeCtx.resume(); } catch {}
    Object.values(st.peerAudio).forEach((a) => a.play().catch(() => {}));
    try { if (st.keepAudio && st.keepAudio.paused) st.keepAudio.play().catch(() => {}); } catch {}
    requestWakeLock();
    ensureLocalMedia();
    // The OS may have silenced the mic while we were away: bring it back and tell the user.
    setTimeout(() => {
      const t = st.audioStream && st.audioStream.getAudioTracks()[0];
      if (!document.hidden && t && t.muted) ensureLocalMedia(true);
      if (st.micCut) {
        st.micCut = false;
        toast('مرورگر میکروفون را در پس‌زمینه قطع کرده بود و دوباره فعال شد. برای صحبت در پس‌زمینه «حالت شناور» را بزنید');
      }
    }, 900);

    if (!st.ws || st.ws.readyState > 1) {
      st.reconnectAttempt = 0;
      clearTimeout(st.reconnectTimer);
      connectWS(!!st.pc);
    } else if (st.ws.readyState === WebSocket.OPEN) {
      const seen = st.lastRx;
      sendWS('ping', {});
      setTimeout(() => {
        if (!st.left && st.ws && st.ws.readyState === WebSocket.OPEN && st.lastRx === seen) forceReconnect();
      }, 4000);
    }
    const pc = st.pc;
    if (pc && (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')) {
      try { pc.restartIce(); } catch {}
    }
    sendWS('pli', {});
  }

  // ---------- Event Wiring ----------
  $('#micBtn').onclick = toggleMic;
  $('#camBtn').onclick = toggleCam;
  $('#handBtn').onclick = toggleHand;
  $('#closeSideBtn').onclick = () => $('#sidePanel').classList.add('hidden');
  $$('.side-tab').forEach((b) => { b.onclick = () => openSide(b.dataset.tab); });

  $('#chatForm').onsubmit = (e) => {
    e.preventDefault();
    const text = $('#chatInput').value.trim();
    if (!text) return;
    sendWS('chat', { text });
    $('#chatInput').value = '';
  };

  $('#reactBtn').onclick = (e) => {
    e.stopPropagation();
    $('#moreMenu').classList.add('hidden');
    $('#reactMenu').classList.toggle('hidden');
  };
  $$('#reactMenu button').forEach((b) => {
    b.onclick = () => {
      sendWS('reaction', { emoji: b.dataset.emoji });
      $('#reactMenu').classList.add('hidden');
    };
  });

  $('#moreBtn').onclick = (e) => {
    e.stopPropagation();
    $('#reactMenu').classList.add('hidden');
    $('#moreMenu').classList.toggle('hidden');
  };
  $('#mChatBtn').onclick = () => { $('#moreMenu').classList.add('hidden'); openSide('chat'); };
  $('#mPeopleBtn').onclick = () => { $('#moreMenu').classList.add('hidden'); openSide('people'); };
  $('#mShareBtn').onclick = () => { $('#moreMenu').classList.add('hidden'); toggleShare(); };
  $('#mPipBtn').onclick = async () => {
    try {
      const ok = await tryPiP();
      toast(ok ? 'حالت شناور فعال شد؛ می‌توانید به برنامه‌های دیگر بروید و جلسه ادامه دارد' : 'مرورگر شما حالت شناور را پشتیبانی نمی‌کند');
    } catch { toast('فعال‌سازی حالت شناور ممکن نشد'); }
  };

  $('#mSettingsBtn').onclick = () => {
    $('#moreMenu').classList.add('hidden');
    refreshDeviceLists();
    $('#settingsModal').classList.remove('hidden');
  };

  document.addEventListener('click', () => {
    $('#reactMenu').classList.add('hidden');
    $('#moreMenu').classList.add('hidden');
  });

  $('#lockRoomBtn').onclick = () => sendWS('host_lock', { locked: !st.locked });
  $('#copyLinkBtn').onclick = () => copyInviteLink(st.room);
  $('#unpinBtn').onclick = () => { st.pinnedId = null; updateStage(); };
  $('#fullscreenBtn').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('#stageWrap').requestFullscreen?.();
  };

  $('#layoutSelect').onchange = () => {
    st.layout = $('#layoutSelect').value;
    updateStage();
  };

  $('#closeSettingsBtn').onclick = () => $('#settingsModal').classList.add('hidden');
  $('#qualitySelect').onchange = () => {
    st.quality = $('#qualitySelect').value;
    applyAdaptive();
    try {
      const vt = st.camStream && st.camStream.getVideoTracks()[0];
      if (vt) vt.applyConstraints(getVideoConstraints()).catch(() => {});
    } catch {}
    toast('کیفیت تصویر به‌روزرسانی شد');
  };
  $('#callMicSelect').onchange = async () => {
    try {
      const ns = tuneMic(await navigator.mediaDevices.getUserMedia({ audio: audioConstraints($('#callMicSelect').value) }));
      const nt = ns.getAudioTracks()[0];
      nt.enabled = !st.muted;
      if (st.audioSender) await st.audioSender.replaceTrack(nt);
      if (st.audioStream) st.audioStream.getTracks().forEach((t) => t.stop());
      st.audioStream = ns;
    } catch { toast('خطا در تغییر میکروفون'); }
  };
  $('#callCamSelect').onchange = async () => {
    if (st.camOff) return;
    try {
      const ns = await navigator.mediaDevices.getUserMedia({ video: getVideoConstraints($('#callCamSelect').value) });
      const nt = ns.getVideoTracks()[0];
      if (st.camSender) await st.camSender.replaceTrack(nt);
      if (st.camStream) st.camStream.getTracks().forEach((t) => t.stop());
      st.camStream = ns;
      updateSelfTile();
    } catch { toast('خطا در تغییر دوربین'); }
  };

  $('#leaveBtn').onclick = () => leaveCall(true);
  // Switching tabs/apps on a phone must NOT end the call. Only a real unload (not a
  // bfcache freeze) says goodbye; everything else is recovered by resumeSession().
  window.addEventListener('pagehide', (e) => {
    // On phones pagehide can fire when the user only switches apps: never leave there; the
    // server drops dead participants by itself (connection check after the grace period).
    if (IS_MOBILE || e.persisted || st.left || $('#callView').classList.contains('hidden')) return;
    sendWS('leave', { soft: true });
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) resumeSession(); });
  document.addEventListener('visibilitychange', () => {
    clearTimeout(st.bgTimer);
    if (document.hidden) {
      // Phone user went to another app/page: stay in the call, keep audio, drop video after a moment.
      st.bgTimer = setTimeout(() => {
        if (document.hidden && !st.left && !st.bgPaused) { st.bgPaused = true; syncVideoSub(); }
      }, 3000);
      tryPiP().catch(() => {}); // works when the browser allows auto-PiP; the menu button always works
    } else {
      if (st.bgPaused) {
        st.bgPaused = false;
        syncVideoSub();
        sendWS('pli', {});
      }
      resumeSession();
    }
  });
  document.addEventListener('resume', () => resumeSession());
  window.addEventListener('online', () => {
    setTimeout(() => {
      try { if (st.pc) st.pc.restartIce(); } catch {}
      resumeSession();
    }, 300);
  });
  if (navigator.connection && navigator.connection.addEventListener) {
    let netTimer = null;
    navigator.connection.addEventListener('change', () => {
      clearTimeout(netTimer);
      netTimer = setTimeout(() => {
        if (st.left || !st.pc) return;
        try { st.pc.restartIce(); } catch {}
        resumeSession();
      }, 1000);
    });
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ($('#callView').classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'm') toggleMic();
    else if (k === 'v') toggleCam();
    else if (k === 'h') toggleHand();
    else if (k === 'c') openSide('chat');
    else if (k === 'p') openSide('people');
  });

  initApp();
})();
