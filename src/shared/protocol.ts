// Mensajes y matemática de tiempo compartidos entre el Worker y el cliente.
// Todos los tiempos "server" son milisegundos de época del reloj del servidor.

export interface Tempo {
  bpm: number; // pulsos por minuto de la figura del denominador
  num: number; // numerador del compás (pulsos por compás)
  den: number; // denominador (2, 4, 8, 16): solo informativo por ahora
}

/** Un tramo del metrónomo: desde `startAt` (pulso 1 del compás) suena con este tempo. */
export interface Segment extends Tempo {
  startAt: number;
}

export interface SessionState {
  tempo: Tempo; // lo que eligió el host
  playing: boolean;
  /** Ordenados por startAt. Mientras suena hay uno o dos (el actual y un cambio pendiente). */
  segments: Segment[];
}

export type ClientMsg =
  | { t: "hello" }
  | { t: "ping"; c: number }
  | { t: "set"; tempo: Tempo }
  | { t: "play" }
  | { t: "stop" };

export type ServerMsg =
  | { t: "welcome"; isHost: boolean; state: SessionState; peers: number }
  | { t: "state"; state: SessionState }
  | { t: "peers"; peers: number }
  | { t: "pong"; c: number; s: number }
  | { t: "error"; code: "not_found" | "not_host" | "bad_request"; message: string };

export const DEFAULT_TEMPO: Tempo = { bpm: 100, num: 4, den: 4 };
export const BPM_MIN = 20;
export const BPM_MAX = 300;
export const NUM_MIN = 1;
export const NUM_MAX = 16;
export const DENOMINATORS = [2, 4, 8, 16] as const;

/** Margen entre que el host da play y suena el primer pulso, para que llegue a todos. */
export const START_LEAD_MS = 1200;
/** Margen mínimo para aplicar un cambio de tempo mientras suena (se aplica en el siguiente compás). */
export const CHANGE_LEAD_MS = 800;

export const beatMs = (t: Tempo) => 60000 / t.bpm;
export const barMs = (t: Tempo) => t.num * beatMs(t);

export function sanitizeTempo(t: unknown): Tempo | null {
  if (!t || typeof t !== "object") return null;
  const { bpm, num, den } = t as Record<string, unknown>;
  if (typeof bpm !== "number" || typeof num !== "number" || typeof den !== "number") return null;
  if (!Number.isFinite(bpm) || bpm < BPM_MIN || bpm > BPM_MAX) return null;
  if (!Number.isInteger(num) || num < NUM_MIN || num > NUM_MAX) return null;
  if (!(DENOMINATORS as readonly number[]).includes(den)) return null;
  return { bpm: Math.round(bpm * 10) / 10, num, den };
}

/** El tramo que manda en el instante t (o el primero, si t es anterior a todos). */
function segmentIndexAt(segs: Segment[], t: number): number {
  let idx = 0;
  for (let i = 0; i < segs.length; i++) if (segs[i].startAt <= t) idx = i;
  return idx;
}

export interface Beat {
  time: number; // tiempo del servidor
  beat: number; // 0 = primer pulso del compás
  num: number;
}

/**
 * Tolerancia en ms. Los tiempos son de época (~1.8e12 ms), así que startAt + n·beatMs
 * arrastra errores de redondeo; sin esta tolerancia un pulso puede "repetirse" para siempre.
 */
const EPS_MS = 0.01;

/** El primer pulso posterior a t (al menos EPS_MS después). */
export function beatAfter(segs: Segment[], t: number): Beat | null {
  if (segs.length === 0) return null;
  const i = segmentIndexAt(segs, t);
  const s = segs[i];
  if (t < s.startAt - EPS_MS) return { time: s.startAt, beat: 0, num: s.num };
  const bm = beatMs(s);
  const n = Math.floor((t - s.startAt + EPS_MS) / bm) + 1;
  const time = s.startAt + n * bm;
  const next = segs[i + 1];
  if (next && time >= next.startAt - EPS_MS) return { time: next.startAt, beat: 0, num: next.num };
  return { time, beat: n % s.num, num: s.num };
}

/**
 * Programa un cambio de tempo mientras suena: el nuevo tempo empieza en el primer
 * inicio de compás que quede al menos CHANGE_LEAD_MS en el futuro.
 */
export function scheduleChange(segs: Segment[], tempo: Tempo, now: number): Segment[] {
  const earliest = now + CHANGE_LEAD_MS;
  const i = segmentIndexAt(segs, earliest);
  const base = segs[i];
  if (earliest < base.startAt) {
    // Ni siquiera ha empezado (play recién dado): cambia el tempo sin mover el arranque.
    return [{ ...tempo, startAt: base.startAt }];
  }
  const bar = barMs(base);
  const k = Math.ceil((earliest - base.startAt) / bar);
  return [base, { ...tempo, startAt: base.startAt + k * bar }];
}
