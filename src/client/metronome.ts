import { beatAfter, type Segment, type SessionState } from "../shared/protocol";
import type { ServerClock } from "./clock";

/** Cuánto hacia adelante se programan los clics en el AudioContext. */
const LOOKAHEAD_MS = 250;
const TICK_MS = 25;

export interface VisualBeat {
  perf: number; // performance.now() en que se debe ver
  beat: number;
  num: number;
}

/**
 * Programa los clics en el reloj de audio a partir de los tramos que manda el servidor.
 * Cadena de tiempos: servidor -> performance.now() (ServerClock) -> AudioContext (getOutputTimestamp).
 */
export class Metronome {
  ctx: AudioContext | null = null;
  /** Ajuste manual en ms: positivo adelanta el clic (útil con Bluetooth o salidas lentas). */
  latencyMs = 0;
  volume = 0.8;
  readonly visuals: VisualBeat[] = [];
  /** Solo para depurar: cuándo debía sonar cada pulso, en ms de época de este equipo. */
  readonly debugLog: { epoch: number; beat: number }[] = [];

  private segments: Segment[] = [];
  private cursor = 0; // tiempo del servidor del último pulso programado
  private scheduled: { osc: OscillatorNode; at: number }[] = [];
  private audioMinusPerf: number | null = null;
  private timer: number | null = null;

  constructor(private clock: ServerClock) {}

  get unlocked() {
    return this.ctx?.state === "running";
  }

  /** Hay que llamarlo desde un toque del usuario (iOS/Android no dejan sonar sin gesto). */
  async unlock() {
    // Safari 17+: que suene aunque el iPhone esté en silencio.
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession) audioSession.type = "playback";

    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: "interactive" });
    if (this.ctx.state !== "running") await this.ctx.resume();

    // Un buffer en silencio termina de destrabar el audio en iOS viejos.
    const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    src.start();

    if (this.timer == null) this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  /** Latencia de salida estimada en ms (lo que tarda un clic programado en oírse). */
  get outputLatencyMs(): number | null {
    if (!this.ctx || this.audioMinusPerf == null) return null;
    // Lo programado para currentTime se oye en (currentTime - audioMinusPerf) del reloj de performance.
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
    // Los cambios llegan con más margen que el lookahead, así que lo ya programado sigue valiendo.
    if (!wasPlaying) this.cursor = this.clock.now();
    this.tick();
  }

  private stopAll() {
    const now = this.ctx?.currentTime ?? 0;
    for (const { osc, at } of this.scheduled) {
      try {
        if (at > now) osc.stop();
      } catch {
        // ya terminó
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
      // contextTime es lo que se está oyendo justo en performanceTime: ya incluye la latencia de salida.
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
    // Si el timer se durmió (pestaña en segundo plano) no recupera pulsos viejos.
    if (this.cursor < now - 1000) this.cursor = now - 1;

    let b = beatAfter(this.segments, this.cursor);
    // El tope de vueltas es un seguro: un pulso que no avanza nunca debe colgar la página.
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

    if (at < ctx.currentTime - 0.005) return; // llegó tarde: mejor callar que sonar fuera de tiempo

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
