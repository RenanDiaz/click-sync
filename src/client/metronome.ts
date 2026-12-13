import { beatAfter, type Segment, type SessionState } from "../shared/protocol";
import type { ServerClock } from "./clock";

/** How far ahead clicks are scheduled on the AudioContext. */
const LOOKAHEAD_MS = 250;
const TICK_MS = 25;

export interface VisualBeat {
  perf: number; // performance.now() when it should be shown
  beat: number;
  num: number;
}

/**
 * Schedules clicks on the audio clock from the segments the server sends.
 * Time chain: server -> performance.now() (ServerClock) -> AudioContext (getOutputTimestamp).
 */
export class Metronome {
  ctx: AudioContext | null = null;
  /** Manual offset in ms: positive plays the click earlier (for Bluetooth or slow outputs). */
  latencyMs = 0;
  volume = 0.8;
  readonly visuals: VisualBeat[] = [];
  /** Debug only: when each beat was due, in this device's epoch ms. */
  readonly debugLog: { epoch: number; beat: number }[] = [];

  private segments: Segment[] = [];
  private cursor = 0; // server time of the last scheduled beat
  private scheduled: { osc: OscillatorNode; at: number }[] = [];
  private audioMinusPerf: number | null = null;
  private timer: number | null = null;

  constructor(private clock: ServerClock) {}

  get unlocked() {
    return this.ctx?.state === "running";
  }

  /** Must be called from a user tap (iOS/Android block audio without a gesture). */
  async unlock() {
    // Safari 17+: play even when the iPhone is on silent.
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession) audioSession.type = "playback";

    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: "interactive" });
    if (this.ctx.state !== "running") await this.ctx.resume();

    // A silent buffer finishes unlocking audio on older iOS.
    const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    src.start();

    if (this.timer == null) this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  /** Estimated output latency in ms (how long a scheduled click takes to be heard). */
  get outputLatencyMs(): number | null {
    if (!this.ctx || this.audioMinusPerf == null) return null;
    // What is scheduled for currentTime is heard at (currentTime - audioMinusPerf) on the performance clock.
    return (this.ctx.currentTime - this.audioMinusPerf) * 1000 - performance.now();
  }

  setState(state: SessionState) {
    if (!state.playing || state.segments.length === 0) {
      this.stopAll();
      this.segments = [];
      return;
    }
    const wasPlaying = this.segments.length > 0;
    this.segments = state.segments;
    // Changes arrive with more lead than the lookahead, so what is already scheduled stays valid.
    if (!wasPlaying) this.cursor = this.clock.now();
    this.tick();
  }

  private stopAll() {
    const now = this.ctx?.currentTime ?? 0;
    for (const { osc, at } of this.scheduled) {
      try {
        if (at > now) osc.stop();
      } catch {
        // already finished
      }
    }
    this.scheduled = [];
    this.visuals.length = 0;
  }

  private updateMapping() {
    const ctx = this.ctx!;
    let est: number;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime && ts.contextTime) {
      // contextTime is what is being heard right at performanceTime: output latency is already included.
      est = ts.contextTime - ts.performanceTime / 1000;
    } else {
      const lat = ctx.outputLatency || ctx.baseLatency || 0;
      est = ctx.currentTime - performance.now() / 1000 - lat;
    }
    if (this.audioMinusPerf == null || Math.abs(est - this.audioMinusPerf) > 0.05) {
      this.audioMinusPerf = est;
    } else {
      this.audioMinusPerf += (est - this.audioMinusPerf) * 0.05;
    }
  }

  private tick() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    this.updateMapping();
    if (!this.clock.ready || this.segments.length === 0) return;

    const now = this.clock.now();
    // If the timer slept (background tab), don't catch up on old beats.
    if (this.cursor < now - 1000) this.cursor = now - 1;

    let b = beatAfter(this.segments, this.cursor);
    // The iteration cap is a safety net: a beat that doesn't advance must never hang the page.
    for (let guard = 0; b && b.time > this.cursor && b.time <= now + LOOKAHEAD_MS && guard < 64; guard++) {
      this.schedule(b.time, b.beat, b.num);
      this.cursor = b.time;
      b = beatAfter(this.segments, b.time);
    }

    const cutoff = ctx.currentTime - 1;
    this.scheduled = this.scheduled.filter((s) => s.at > cutoff);
  }

  private schedule(serverTime: number, beat: number, num: number) {
    const ctx = this.ctx!;
    const perf = this.clock.toPerf(serverTime);
    const at = perf / 1000 + this.audioMinusPerf! - this.latencyMs / 1000;

    this.visuals.push({ perf, beat, num });
    if (this.visuals.length > 32) this.visuals.shift();
    this.debugLog.push({ epoch: performance.timeOrigin + perf, beat });
    if (this.debugLog.length > 200) this.debugLog.shift();

    if (at < ctx.currentTime - 0.005) return; // too late: better silent than off the beat

    const accent = beat === 0;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = accent ? 1760 : 1175;
    const peak = this.volume * (accent ? 0.5 : 0.32);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + 0.001);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.05);
    this.scheduled.push({ osc, at });
  }
}
