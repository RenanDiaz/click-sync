import "./style.css";
import {
  BPM_MAX,
  BPM_MIN,
  NUM_MAX,
  NUM_MIN,
  type ServerMsg,
  type SessionState,
  type Tempo,
} from "../shared/protocol";
import { ServerClock } from "./clock";
import { Connection, type ConnStatus } from "./connection";
import { applyStatic, getLang, LANG_NAMES, onLangChange, setLang, t, type Lang } from "./i18n";
import { Metronome } from "./metronome";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const hostKey = (code: string) => `clicksync:host:${code}`;
const prefs = {
  get latency() {
    return Number(localStorage.getItem("clicksync:latency") ?? 0);
  },
  set latency(v: number) {
    localStorage.setItem("clicksync:latency", String(v));
  },
  get volume() {
    return Number(localStorage.getItem("clicksync:volume") ?? 0.8);
  },
  set volume(v: number) {
    localStorage.setItem("clicksync:volume", String(v));
  },
};

// ---------- Language ----------

const langSelects = document.querySelectorAll<HTMLSelectElement>(".lang-select");
for (const sel of langSelects) {
  for (const [code, name] of Object.entries(LANG_NAMES)) sel.add(new Option(name, code));
  sel.value = getLang();
  sel.addEventListener("change", () => setLang(sel.value as Lang));
}
onLangChange(() => langSelects.forEach((s) => (s.value = getLang())));
applyStatic();

// ---------- Home ----------

function showHome(error?: string) {
  $("session").hidden = true;
  $("home").hidden = false;
  const err = $("home-error");
  err.hidden = !error;
  err.textContent = error ?? "";
}
onLangChange(() => ($("home-error").hidden = true));

$("create").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("create");
  btn.disabled = true;
  try {
    const res = await fetch("/api/sessions", { method: "POST" });
    if (!res.ok) throw new Error(await res.text());
    const { code, hostToken } = (await res.json()) as { code: string; hostToken: string };
    sessionStorage.setItem(hostKey(code), hostToken);
    history.pushState(null, "", `/?s=${code}`);
    startSession(code);
  } catch (e) {
    showHome(t("home.createFailed", { msg: (e as Error).message }));
  } finally {
    btn.disabled = false;
  }
});

$("join-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const code = $<HTMLInputElement>("join-code").value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,8}$/.test(code)) return showHome(t("home.join.invalid"));
  history.pushState(null, "", `/?s=${code}`);
  startSession(code);
});

window.addEventListener("popstate", () => location.reload());

// ---------- Session ----------

let started = false;

function startSession(code: string) {
  if (started) return location.reload();
  started = true;

  $("home").hidden = true;
  $("session").hidden = false;
  $("code").textContent = code;

  const clock = new ServerClock();
  const metro = new Metronome(clock);
  metro.latencyMs = prefs.latency;
  metro.volume = prefs.volume;

  let isHost = false;
  let state: SessionState | null = null;
  let peers = 0;
  let editing = false;

  const conn = new Connection(code, sessionStorage.getItem(hostKey(code)), clock, onMessage, renderStatus);
  renderStatus(conn.status);

  function onMessage(msg: ServerMsg) {
    switch (msg.t) {
      case "welcome":
        isHost = msg.isHost;
        peers = msg.peers;
        applyState(msg.state);
        renderRole();
        break;
      case "state":
        applyState(msg.state);
        break;
      case "peers":
        peers = msg.peers;
        renderPeers();
        break;
      case "error":
        if (msg.code === "not_found") $("gone").hidden = false;
        else console.warn(msg.message);
        break;
    }
  }

  function applyState(s: SessionState) {
    state = s;
    metro.setState(s);
    renderTempo();
  }

  // ---- Render ----

  function renderStatus(s: ConnStatus) {
    const el = $("conn");
    el.textContent = t(`conn.${s}`);
    el.dataset.ok = String(s === "open");
  }

  function renderRole() {
    $("role").textContent = t(isHost ? "role.host" : "role.player");
    $("host-controls").hidden = !isHost;
    $("player-hint").hidden = isHost;
    renderPeers();
  }

  function renderPeers() {
    $("peers").textContent = t("peers", { n: peers });
  }

  function renderTempo() {
    if (!state) return;
    const { tempo, playing, segments } = state;
    // While playing, show what is sounding now; a pending change goes underneath.
    const now = clock.now();
    const current = playing
      ? [...segments].reverse().find((s) => s.startAt <= now) ?? segments[0]
      : tempo;
    $("bpm-readout").textContent = formatBpm(current.bpm);
    $("meter-readout").textContent = `${current.num}/${current.den}`;

    const pending = playing ? segments.find((s) => s.startAt > now && s !== current) : undefined;
    const pend = $("pending");
    pend.hidden = !pending;
    if (pending) {
      pend.textContent = t("tempo.next", { bpm: formatBpm(pending.bpm), meter: `${pending.num}/${pending.den}` });
    }

    buildBeats(current.num);

    if (isHost && !editing) {
      $<HTMLInputElement>("bpm").value = String(tempo.bpm);
      $<HTMLInputElement>("bpm-range").value = String(tempo.bpm);
      $<HTMLSelectElement>("num").value = String(tempo.num);
      $<HTMLSelectElement>("den").value = String(tempo.den);
    }
    const play = $("play");
    play.textContent = t(playing ? "controls.stop" : "controls.play");
    play.dataset.playing = String(playing);
  }

  let beatCount = -1;
  function buildBeats(num: number) {
    if (num === beatCount) return;
    beatCount = num;
    const box = $("beats");
    box.replaceChildren(
      ...Array.from({ length: num }, (_, i) => {
        const d = document.createElement("span");
        d.className = i === 0 ? "dot accent" : "dot";
        return d;
      }),
    );
  }

  // Beat animation: light the latest beat whose time has passed.
  let lit: { perf: number } | null = null;
  function frame() {
    const now = performance.now();
    let current = null;
    for (const v of metro.visuals) if (v.perf <= now) current = v;
    if (current && current !== lit) {
      lit = current;
      buildBeats(current.num);
      const dots = $("beats").children;
      for (let i = 0; i < dots.length; i++) dots[i].classList.toggle("on", i === current.beat);
      // A pending tempo change becomes the current one exactly on its first beat.
      if (current.beat === 0) renderTempo();
    }
    if (!state?.playing && lit) {
      lit = null;
      for (const d of Array.from($("beats").children)) d.classList.remove("on");
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---- Host controls ----

  const numSel = $<HTMLSelectElement>("num");
  for (let n = NUM_MIN; n <= NUM_MAX; n++) numSel.add(new Option(String(n), String(n)));

  let sendTimer: number | null = null;
  function sendTempo(tempo: Tempo, immediate = false) {
    if (sendTimer != null) clearTimeout(sendTimer);
    const go = () => {
      editing = false;
      conn.send({ t: "set", tempo });
    };
    editing = true;
    if (immediate) go();
    else sendTimer = window.setTimeout(go, 250);
  }

  function currentInputs(): Tempo {
    return {
      bpm: clamp(Number($<HTMLInputElement>("bpm").value) || 0, BPM_MIN, BPM_MAX),
      num: Number(numSel.value),
      den: Number($<HTMLSelectElement>("den").value),
    };
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-step]")) {
    btn.addEventListener("click", () => {
      const tempo = currentInputs();
      tempo.bpm = clamp(Math.round(tempo.bpm + Number(btn.dataset.step)), BPM_MIN, BPM_MAX);
      $<HTMLInputElement>("bpm").value = String(tempo.bpm);
      $<HTMLInputElement>("bpm-range").value = String(tempo.bpm);
      sendTempo(tempo);
    });
  }
  $("bpm-range").addEventListener("input", (e) => {
    $<HTMLInputElement>("bpm").value = (e.target as HTMLInputElement).value;
    sendTempo(currentInputs());
  });
  $("bpm").addEventListener("change", () => {
    const tempo = currentInputs();
    $<HTMLInputElement>("bpm").value = String(tempo.bpm);
    $<HTMLInputElement>("bpm-range").value = String(tempo.bpm);
    sendTempo(tempo, true);
  });
  numSel.addEventListener("change", () => sendTempo(currentInputs(), true));
  $("den").addEventListener("change", () => sendTempo(currentInputs(), true));

  $("play").addEventListener("click", async () => {
    if (!metro.unlocked) await unlock();
    conn.send({ t: state?.playing ? "stop" : "play" });
  });

  // ---- Audio, screen and settings ----

  let wakeLock: WakeLockSentinel | null = null;
  async function keepAwake() {
    try {
      if ("wakeLock" in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => (wakeLock = null));
      }
    } catch {
      // no HTTPS or no permission: not a problem
    }
  }

  async function unlock() {
    await metro.unlock();
    await keepAwake();
    $("unlock").hidden = metro.unlocked;
  }
  $("unlock-btn").addEventListener("click", unlock);

  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    await keepAwake();
    if (metro.ctx && metro.ctx.state !== "running") {
      // Some browsers suspend audio in the background and need another tap.
      await metro.ctx.resume().catch(() => {});
      $("unlock").hidden = metro.unlocked;
    }
  });

  const vol = $<HTMLInputElement>("volume");
  vol.value = String(metro.volume);
  vol.addEventListener("input", () => (metro.volume = prefs.volume = Number(vol.value)));

  const lat = $<HTMLInputElement>("latency");
  const renderLatency = () => ($("latency-val").textContent = `${metro.latencyMs} ms`);
  lat.value = String(metro.latencyMs);
  renderLatency();
  lat.addEventListener("input", () => {
    metro.latencyMs = prefs.latency = Number(lat.value);
    renderLatency();
  });

  $("share").addEventListener("click", async () => {
    const url = `${location.origin}/?s=${code}`;
    if (navigator.share) {
      await navigator.share({ title: "ClickSync", text: t("session.shareText", { code }), url }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(url);
      $("share").textContent = t("session.copied");
      setTimeout(() => ($("share").textContent = t("session.share")), 1500);
    }
  });

  const leave = () => {
    history.pushState(null, "", "/");
    location.reload();
  };
  $("leave").addEventListener("click", leave);
  $("gone-home").addEventListener("click", leave);

  // Sync diagnostics (proof of concept).
  function renderSyncInfo() {
    const out = metro.outputLatencyMs;
    $("sync-info").innerHTML = [
      [t("sync.clock"), clock.ready ? t("sync.synced") : t("sync.syncing", { n: clock.sampleCount })],
      [t("sync.rtt"), `${clock.rtt.toFixed(0)} ms`],
      [t("sync.uncertainty"), `±${(clock.spread / 2).toFixed(1)} ms`],
      [t("sync.outputLatency"), out == null ? "—" : `${out.toFixed(0)} ms`],
    ]
      .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
      .join("");
  }
  setInterval(renderSyncInfo, 500);

  onLangChange(() => {
    renderStatus(conn.status);
    if (state) {
      renderRole();
      renderTempo();
    }
    renderSyncInfo();
  });

  // For testing from the console or automation.
  Object.assign(window, { __clicksync: { clock, metro, conn, getState: () => state } });
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

function formatBpm(bpm: number) {
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
}

// ---------- Startup ----------

const initial = new URLSearchParams(location.search).get("s")?.toUpperCase();
if (initial) startSession(initial);
else showHome();
