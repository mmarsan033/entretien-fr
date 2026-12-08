/* Entretien personnel en français – 3º ESO
   Front-end estático (GitHub Pages). Graba, convierte a WAV 16 kHz mono y envía a Apps Script. */
(() => {
  "use strict";
  const CFG = Object.assign(
    { SCRIPT_URL: "", GROUPS: ["3º A", "3º B", "3º C", "3º D"], MAX_SECONDS: 90, MIN_SECONDS: 2, SHOW_MODEL_AFTER_SEND: true, ONLY_QUESTIONS: [] },
    window.CONFIG || {}
  );
  const URL_OK = /^https:\/\/script\.google\.com\/.+\/exec$/.test(String(CFG.SCRIPT_URL || "").trim());
  const TEST_MODE = !URL_OK && /[?&]demo=1/.test(location.search);   // solo con ?demo=1; nunca por defecto
  const LS_KEY = "fr3eso-entretien-v1";
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const S = {
    Q: [], i: 0, user: null, sent: {},
    state: "idle",            // idle | recording | processing | recorded | sending
    stream: null, mr: null, chunks: [], t0: 0, timerId: 0, raf: 0,
    actx: null, analyser: null, wav: null, dur: 0, previewUrl: null, reqId: null,
  };

  /* ---------- utilidades ---------- */
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const show = (id, on) => { $(id).hidden = !on; };
  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify({ user: S.user, sent: S.sent, i: S.i })); } catch (e) {} }
  function load() { try { return JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch (e) { return null; } }
  function status(msg, kind) {
    const el = $("#status");
    el.innerHTML = "";
    if (!msg) return;
    const d = document.createElement("div");
    d.className = kind || "";
    d.textContent = msg;
    el.appendChild(d);
  }

  const ERR = {
    bad_code: "Le code de la classe n'est pas correct.",
    closed: "L'activité est fermée pour le moment.",
    max_attempts: "Tu as déjà utilisé tous tes essais pour cette question.",
    too_big: "L'enregistrement est trop long. Réponds en moins de temps.",
    bad_data: "Il y a un problème avec tes données. Vérifie ton nom et ton groupe.",
    bad_question: "Cette question n'existe pas.",
    busy: "Le serveur est occupé. Essaie encore dans quelques secondes.",
    server: "Erreur du serveur. Essaie encore ou préviens ta professeure.",
  };

  /* ---------- servidor ---------- */
  async function api(params, body) {
    if (TEST_MODE) { await sleep(500); return { ok: true, sent: {}, attempt: 1, test: true }; }
    let last;
    for (let a = 0; a < 3; a++) {
      try {
        let r;
        if (body) {
          r = await fetch(CFG.SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) });
        } else {
          r = await fetch(CFG.SCRIPT_URL + "?" + new URLSearchParams(params).toString());
        }
        return JSON.parse(await r.text());
      } catch (e) { last = e; await sleep(1500 * (a + 1)); }
    }
    throw last;
  }

  /* ---------- login ---------- */
  function initLogin() {
    const sel = $("#in-group");
    sel.innerHTML = '<option value="">— Choisis ton groupe —</option>' + CFG.GROUPS.map((g) => `<option>${g}</option>`).join("");
    const saved = load();
    if (saved && saved.user) {
      $("#in-name").value = saved.user.name || "";
      sel.value = saved.user.group || "";
      $("#in-code").value = saved.user.code || "";
    }
    $("#form-login").addEventListener("submit", onLogin);
  }
  async function onLogin(ev) {
    ev.preventDefault();
    const err = $("#login-err"); err.hidden = true;
    const name = $("#in-name").value.trim().replace(/\s+/g, " ");
    const group = $("#in-group").value;
    const code = $("#in-code").value.trim();
    if (name.length < 3 || !name.includes(" ")) return fail("Écris ton prénom ET ton nom.");
    if (!group) return fail("Choisis ton groupe.");
    if (!code) return fail("Écris le code de la classe.");
    $("#btn-start").disabled = true; $("#btn-start").textContent = "Vérification…";
    try {
      const r = await api({ action: "status", code, name, group });
      if (!r.ok) throw new Error(r.error);
      const saved = load();
      const sameUser = saved && saved.user && saved.user.name === name && saved.user.group === group;
      S.sent = Object.assign({}, sameUser ? saved.sent : {}, r.sent || {});
      S.user = { name, group, code };
      S.i = sameUser && saved.i ? Math.min(saved.i, S.Q.length - 1) : 0;
      save(); enterQuiz();
    } catch (e) {
      fail(ERR[e.message] || (navigator.onLine ? ERR.server : "Pas de connexion Internet."));
    } finally { $("#btn-start").disabled = !URL_OK && !TEST_MODE; $("#btn-start").textContent = "Commencer →"; }
    function fail(m) { err.textContent = m; err.hidden = false; }
  }

  /* ---------- navegación ---------- */
  function enterQuiz() {
    show("#screen-login", false); show("#screen-end", false); show("#screen-quiz", true);
    $("#who").textContent = `${S.user.name} · ${S.user.group}`;
    buildChips(); renderQuestion(true);
  }
  function buildChips() {
    const box = $("#chips"); box.innerHTML = "";
    S.Q.forEach((q, k) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = q.id; b.setAttribute("aria-label", `Question ${q.id}`);
      b.addEventListener("click", () => goTo(k));
      box.appendChild(b);
    });
  }
  function refreshChips() {
    [...$("#chips").children].forEach((b, k) => {
      b.classList.toggle("cur", k === S.i);
      b.classList.toggle("done", !!S.sent[S.Q[k].id]);
    });
    const n = Object.keys(S.sent).length;
    $("#prog").style.width = (100 * n / S.Q.length) + "%";
    $("#prog-txt").textContent = `${n} / ${S.Q.length} réponses envoyées`;
  }
  function goTo(k) {
    if (S.state === "recording" || S.state === "processing" || S.state === "sending") return;
    S.i = Math.max(0, Math.min(S.Q.length - 1, k)); save(); renderQuestion(true);
  }
  function renderQuestion(autoplay) {
    const q = S.Q[S.i];
    resetRecorder();
    $("#bloc").textContent = `${q.id}/${S.Q.length} · ${q.bloc}`;
    $("#qtext").textContent = q.q;
    $("#hint").textContent = q.hint;
    $("#hint").parentElement.open = false;
    $("#btn-prev").disabled = S.i === 0;
    $("#btn-next").textContent = S.i === S.Q.length - 1 ? "Terminer 🏁" : "Suivante →";
    const done = !!S.sent[q.id];
    if (done) status("✅ Réponse déjà envoyée. Tu peux la refaire si tu veux (nombre d'essais limité).", "ok");
    else status("");
    renderModel(done);
    refreshChips();
    stopPlayer();
    if (autoplay && $("#chk-auto").checked) playSrc(`audio/q${String(q.id).padStart(2, "0")}.mp3`, true);
  }
  function renderModel(done) {
    const q = S.Q[S.i];
    const allow = done || !CFG.SHOW_MODEL_AFTER_SEND;
    show("#model-box", allow);
    $("#model-txt").hidden = true;
    $("#model-txt").textContent = (q.script ? "🎧 Texte de l'audio :\n" + q.script + "\n\n" : "") + "Réponse modèle :\n" + q.m; $("#btn-model-txt").textContent = "👁️ Voir le texte";
  }

  /* ---------- audio de referencia ---------- */
  const player = () => $("#player");
  function playSrc(src, quiet) {
    const p = player(); p.pause(); p.src = src; p.currentTime = 0;
    const pr = p.play(); if (pr && pr.catch) pr.catch(() => { if (!quiet) status("Appuie sur le bouton 🔊 pour écouter.", "err"); });
  }
  function stopPlayer() { const p = player(); try { p.pause(); } catch (e) {} }

  /* ---------- grabación ---------- */
  function pickMime() {
    if (!window.MediaRecorder) return "";
    return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  }
  function setState(s) {
    S.state = s;
    const rec = $("#btn-rec");
    rec.classList.toggle("on", s === "recording");
    rec.textContent = s === "recording" ? "⏹️" : "🎙️";
    rec.disabled = s === "processing" || s === "sending";
    rec.setAttribute("aria-label", s === "recording" ? "Arrêter" : "Enregistrer");
    show("#preview-box", s === "recorded" || s === "sending");
    $("#btn-send").disabled = s !== "recorded";
    $("#btn-retry").disabled = s !== "recorded";
    $("#btn-prev").disabled = S.i === 0 || ["recording", "processing", "sending"].includes(s);
    $("#btn-next").disabled = ["recording", "processing", "sending"].includes(s);
    $("#rec-help").textContent = s === "recording" ? "Je t'écoute… Appuie sur ⏹️ quand tu as fini." :
      s === "processing" ? "Un instant…" : "Appuie sur le micro pour commencer. Appuie encore pour arrêter.";
  }
  function resetRecorder() {
    cleanupStream();
    if (S.previewUrl) { URL.revokeObjectURL(S.previewUrl); S.previewUrl = null; }
    S.wav = null; S.dur = 0; S.reqId = null;
    $("#timer").textContent = "0:00"; $("#meter").style.width = "0";
    setState("idle");
  }
  function cleanupStream() {
    clearInterval(S.timerId); cancelAnimationFrame(S.raf);
    if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
    S.stream = null;
    if (S.actx) { try { S.actx.close(); } catch (e) {} S.actx = null; }
  }
  async function startRec() {
    stopPlayer(); status("");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      return status("Ton navigateur ne peut pas enregistrer. Ouvre ce lien avec Chrome ou Safari (pas dans une application).", "err");
    }
    try {
      S.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      const m = e && e.name === "NotFoundError" ? "Je ne trouve pas de microphone."
        : "Le microphone est bloqué. Clique sur le cadenas 🔒 à côté de l'adresse, autorise le micro et recharge la page.";
      return status(m, "err");
    }
    const mime = pickMime();
    S.chunks = [];
    S.mr = new MediaRecorder(S.stream, mime ? { mimeType: mime } : undefined);
    S.mr.ondataavailable = (e) => { if (e.data && e.data.size) S.chunks.push(e.data); };
    S.mr.onstop = onStopped;
    S.mr.start(250);
    S.t0 = performance.now();
    // vúmetro
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      S.actx = new AC(); const src = S.actx.createMediaStreamSource(S.stream);
      S.analyser = S.actx.createAnalyser(); S.analyser.fftSize = 512; src.connect(S.analyser);
      const buf = new Uint8Array(S.analyser.fftSize);
      const loop = () => {
        S.analyser.getByteTimeDomainData(buf);
        let peak = 0; for (let k = 0; k < buf.length; k++) peak = Math.max(peak, Math.abs(buf[k] - 128) / 128);
        $("#meter").style.width = Math.min(100, peak * 140) + "%";
        S.raf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) {}
    S.timerId = setInterval(() => {
      const t = (performance.now() - S.t0) / 1000;
      $("#timer").textContent = fmt(t) + " / " + fmt(CFG.MAX_SECONDS);
      if (t >= CFG.MAX_SECONDS) stopRec();
    }, 200);
    setState("recording");
  }
  function stopRec() {
    if (S.mr && S.mr.state !== "inactive") { setState("processing"); S.mr.stop(); }
  }
  async function onStopped() {
    const secs = (performance.now() - S.t0) / 1000;
    const type = (S.mr && S.mr.mimeType) || "audio/webm";
    cleanupStream();
    if (secs < CFG.MIN_SECONDS) { setState("idle"); return status("Trop court ! Essaie encore et réponds avec une phrase complète.", "err"); }
    try {
      const out = await blobToWav(new Blob(S.chunks, { type }), 16000);
      if (out.peak < 0.01) { setState("idle"); return status("Je n'entends rien 😕 Vérifie ton micro et parle plus fort.", "err"); }
      S.wav = out.blob; S.dur = out.duration; S.reqId = uuid();
      if (S.previewUrl) URL.revokeObjectURL(S.previewUrl);
      S.previewUrl = URL.createObjectURL(out.blob); $("#preview").src = S.previewUrl;
      $("#timer").textContent = fmt(S.dur);
      setState("recorded"); status("Réécoute ta réponse. Si elle te plaît, envoie-la !", "");
    } catch (e) {
      console.error(e); setState("idle");
      status("Je n'ai pas pu traiter l'enregistrement. Essaie encore avec Chrome ou Safari.", "err");
    }
  }

  /* ---------- conversión a WAV 16 kHz mono ---------- */
  async function blobToWav(blob, rate) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const buf = await blob.arrayBuffer();
    const audio = await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p && p.catch) p.catch(rej); });
    try { ctx.close(); } catch (e) {}
    const n = audio.length, ch = audio.numberOfChannels, ratio = audio.sampleRate / rate;
    const mono = new Float32Array(n);
    for (let c = 0; c < ch; c++) { const d = audio.getChannelData(c); for (let k = 0; k < n; k++) mono[k] += d[k] / ch; }
    const outLen = Math.floor(n / ratio), out = new Float32Array(outLen);
    for (let k = 0; k < outLen; k++) {
      const a = Math.floor(k * ratio), b = Math.max(a + 1, Math.min(n, Math.floor((k + 1) * ratio)));
      let s = 0; for (let j = a; j < b; j++) s += mono[j];
      out[k] = s / (b - a);
    }
    let peak = 0; for (let k = 0; k < outLen; k++) peak = Math.max(peak, Math.abs(out[k]));
    const gain = peak > 0 && peak < 0.8 ? Math.min(4, 0.9 / peak) : 1;
    const wav = new DataView(new ArrayBuffer(44 + outLen * 2));
    const w4 = (o, s) => { for (let k = 0; k < 4; k++) wav.setUint8(o + k, s.charCodeAt(k)); };
    w4(0, "RIFF"); wav.setUint32(4, 36 + outLen * 2, true); w4(8, "WAVE"); w4(12, "fmt ");
    wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
    w4(36, "data"); wav.setUint32(40, outLen * 2, true);
    for (let k = 0; k < outLen; k++) { const v = Math.max(-1, Math.min(1, out[k] * gain)); wav.setInt16(44 + k * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return { blob: new Blob([wav], { type: "audio/wav" }), duration: outLen / rate, peak };
  }
  const toB64 = (blob) => new Promise((res, rej) => {
    const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.onerror = rej; fr.readAsDataURL(blob);
  });

  /* ---------- envío ---------- */
  async function sendAnswer() {
    if (S.state !== "recorded") return;
    const q = S.Q[S.i];
    setState("sending"); $("#btn-send").disabled = true; $("#btn-retry").disabled = true;
    status("Envoi en cours… ne ferme pas la page ⏳");
    try {
      const audio = await toB64(S.wav);
      const r = await api(null, {
        action: "submit", reqId: S.reqId, code: S.user.code, name: S.user.name, group: S.user.group,
        qid: q.id, mime: "audio/wav", duration: Math.round(S.dur * 10) / 10, audio,
      });
      if (!r.ok) throw new Error(r.error);
      S.sent[q.id] = { t: Date.now(), n: r.attempt || 1 }; save();
      setState("recorded"); setState("idle");
      refreshChips();
      status("✅ Réponse envoyée ! Bravo.", "ok");
      renderModel(true);
      show("#preview-box", true); $("#btn-send").disabled = true; $("#btn-retry").disabled = false;
    } catch (e) {
      setState("recorded");
      status((ERR[e.message] || (navigator.onLine ? ERR.server : "Pas de connexion Internet.")) + " Tu peux réessayer.", "err");
    }
  }

  function finish() {
    const n = Object.keys(S.sent).length;
    show("#screen-quiz", false); show("#screen-end", true);
    $("#end-txt").textContent = n === S.Q.length
      ? `Tu as répondu à toutes les questions (${n}/${S.Q.length}). Merci et félicitations !`
      : `Tu as envoyé ${n} réponses sur ${S.Q.length}. Tu peux revenir pour répondre aux autres questions.`;
  }

  /* ---------- diálogo modelo ---------- */
  function buildScript() {
    const box = $("#dlg-script"); let last = "";
    S.Q.forEach((q) => {
      if (q.bloc !== last) { const h = document.createElement("h3"); h.className = "bl"; h.textContent = q.bloc; box.appendChild(h); last = q.bloc; }
      [["i", "Madame", q.q], ...(q.script ? [["i", "Audio", q.script]] : []), ["s", "Lucas", q.m]].forEach(([c, who, t]) => {
        const d = document.createElement("div"); d.className = "line " + c;
        const b = document.createElement("b"); b.textContent = who; const p = document.createElement("span"); p.textContent = t;
        d.append(b, p); box.appendChild(d);
      });
    });
  }

  /* ---------- arranque ---------- */
  async function init() {
    show("#banner-test", TEST_MODE);
    if (!URL_OK && !TEST_MODE) { $("#login-err").textContent = "⚠️ Activité non configurée : la professeure doit renseigner SCRIPT_URL dans config.js."; show("#login-err", true); $("#btn-start").disabled = true; }
    try {
      S.Q = await (await fetch("questions.json", { cache: "no-cache" })).json();
      if (CFG.ONLY_QUESTIONS && CFG.ONLY_QUESTIONS.length) S.Q = S.Q.filter((q) => CFG.ONLY_QUESTIONS.includes(q.id));
    }
    catch (e) { return void ($("#login-err").textContent = "Impossible de charger les questions.", show("#login-err", true)); }
    $("#nq").textContent = S.Q.length;
    buildScript(); initLogin();
    $("#btn-rec").addEventListener("click", () => (S.state === "recording" ? stopRec() : S.state === "idle" ? startRec() : null));
    $("#btn-retry").addEventListener("click", () => { resetRecorder(); status(""); });
    $("#btn-send").addEventListener("click", sendAnswer);
    $("#btn-listen").addEventListener("click", () => playSrc(`audio/q${String(S.Q[S.i].id).padStart(2, "0")}.mp3`));
    $("#btn-model").addEventListener("click", () => playSrc(`audio/m${String(S.Q[S.i].id).padStart(2, "0")}.mp3`));
    $("#btn-model-txt").addEventListener("click", () => {
      const t = $("#model-txt"); t.hidden = !t.hidden; $("#btn-model-txt").textContent = t.hidden ? "👁️ Voir le texte" : "🙈 Cacher le texte";
    });
    $("#btn-prev").addEventListener("click", () => goTo(S.i - 1));
    $("#btn-next").addEventListener("click", () => (S.i === S.Q.length - 1 ? finish() : goTo(S.i + 1)));
    $("#btn-back").addEventListener("click", () => { show("#screen-end", false); show("#screen-quiz", true); renderQuestion(false); });
    $("#btn-dialog").addEventListener("click", () => $("#dlg").showModal());
    $("#dlg-close").addEventListener("click", () => { $("#dlg-audio").pause(); $("#dlg").close(); });
    window.addEventListener("beforeunload", (e) => { if (S.state === "sending") { e.preventDefault(); e.returnValue = ""; } });
  }
  init();
})();
