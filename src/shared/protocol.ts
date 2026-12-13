// Messages and timing math shared by the Worker and the client.
// All "server" times are epoch milliseconds on the server's clock.

export interface Tempo {
  bpm: number; // beats per minute of the denominator's note value
  num: number; // time signature numerator (beats per bar)
  den: number; // denominator (2, 4, 8, 16): display only for now
}

/** A metronome segment: from `startAt` (beat 1 of a bar) it plays at this tempo. */
export interface Segment extends Tempo {
  startAt: number;
}

export interface SessionState {
  tempo: Tempo; // what the host picked
  playing: boolean;
  /** Sorted by startAt. While playing there are one or two (current plus a pending change). */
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

/** Lead between the host pressing play and the first beat, so it reaches everyone. */
export const START_LEAD_MS = 1200;
/** Minimum lead for a tempo change while playing (it lands on a following downbeat). */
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

/** The segment in effect at time t (or the first one, if t is before all of them). */
function segmentIndexAt(segs: Segment[], t: number): number {
  let idx = 0;
  for (let i = 0; i < segs.length; i++) if (segs[i].startAt <= t) idx = i;
  return idx;
}

export interface Beat {
  time: number; // server time
  beat: number; // 0 = first beat of the bar
  num: number;
}

/**
 * Tolerance in ms. Times are epoch-based (~1.8e12 ms), so startAt + n·beatMs carries
 * rounding error; without this tolerance a beat can "repeat" forever.
 */
const EPS_MS = 0.01;

/** The first beat after t (at least EPS_MS later). */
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
 * Schedules a tempo change while playing: the new tempo starts on the first
 * downbeat that is at least CHANGE_LEAD_MS in the future.
 */
export function scheduleChange(segs: Segment[], tempo: Tempo, now: number): Segment[] {
  const earliest = now + CHANGE_LEAD_MS;
  const i = segmentIndexAt(segs, earliest);
  const base = segs[i];
  if (earliest < base.startAt) {
    // Not even started yet (play just pressed): change the tempo, keep the start time.
    return [{ ...tempo, startAt: base.startAt }];
  }
  const bar = barMs(base);
  const k = Math.ceil((earliest - base.startAt) / bar);
  return [base, { ...tempo, startAt: base.startAt + k * bar }];
}
