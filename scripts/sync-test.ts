// End-to-end test against the local or deployed server:
//   node scripts/sync-test.ts [http://localhost:5173]
// Simulates a host and several players over WebSocket and checks they all get the same thing.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import WebSocket from "ws";
import { beatAfter, barMs, type Segment, type ServerMsg } from "../src/shared/protocol.ts";

const BASE = process.argv[2] ?? "http://localhost:5173";
const WS_BASE = BASE.replace(/^http/, "ws");
const IS_LOCAL = /localhost|127\.0\.0\.1/.test(BASE);
// Over the internet, asymmetric routes add a few ms of error to each client's estimate.
const MAX_CLOCK_SPREAD_MS = IS_LOCAL ? 5 : 15;

type Msg<T extends ServerMsg["t"]> = Extract<ServerMsg, { t: T }>;

class Client {
  ws: WebSocket;
  samples: { offset: number; rtt: number }[] = [];
  private waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];

  constructor(code: string, token?: string) {
    this.ws = new WebSocket(`${WS_BASE}/api/sessions/${code}/ws${token ? `?token=${token}` : ""}`);
    this.ws.on("message", (data) => {
      const recv = performance.now();
      const m = JSON.parse(String(data)) as ServerMsg;
      if (m.t === "pong") this.samples.push({ rtt: recv - m.c, offset: m.s - (m.c + recv) / 2 });
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }
  open() {
    return new Promise<void>((res, rej) => {
      this.ws.once("open", () => res());
      this.ws.once("error", rej);
    });
  }
  send(m: object) {
    this.ws.send(JSON.stringify(m));
  }
  /** Waits for the next matching message. Call it BEFORE the action that triggers it. */
  next<T extends ServerMsg["t"]>(t: T, pred: (m: Msg<T>) => boolean = () => true, ms = 5000) {
    return new Promise<Msg<T>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}`)), ms);
      this.waiters.push({
        pred: (m) => m.t === t && pred(m as Msg<T>),
        resolve: (m) => (clearTimeout(timer), resolve(m as Msg<T>)),
      });
    });
  }
  async sync(n = 15) {
    for (let i = 0; i < n; i++) {
      this.send({ t: "ping", c: performance.now() });
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, IS_LOCAL ? 150 : 600));
    const best = [...this.samples]
      .sort((a, b) => a.rtt - b.rtt)
      .slice(0, 5)
      .map((s) => s.offset)
      .sort((a, b) => a - b);
    return { offset: best[2], rtt: Math.min(...this.samples.map((s) => s.rtt)) };
  }
  close() {
    this.ws.close();
  }
}

function check(name: string, fn: () => void) {
  fn();
  console.log(`  ✓ ${name}`);
}

// --- Beat math ---
console.log("Beat math");
const seg: Segment[] = [{ bpm: 120, num: 4, den: 4, startAt: 1000 }];
check("before the start, the first beat is the start", () => assert.deepEqual(beatAfter(seg, 0), { time: 1000, beat: 0, num: 4 }));
check("next beat 500 ms later", () => assert.deepEqual(beatAfter(seg, 1000), { time: 1500, beat: 1, num: 4 }));
check("back to 1 on the next bar", () => assert.deepEqual(beatAfter(seg, 2600), { time: 3000, beat: 0, num: 4 }));
const two: Segment[] = [seg[0], { bpm: 60, num: 3, den: 4, startAt: 3000 }];
check("a change lands on its downbeat", () => assert.deepEqual(beatAfter(two, 2600), { time: 3000, beat: 0, num: 3 }));
check("and continues at the new tempo", () => assert.deepEqual(beatAfter(two, 3000), { time: 4000, beat: 1, num: 3 }));
check("with epoch times and non-integer tempos it always advances", () => {
  for (const bpm of [90, 97, 133.3, 120, 299.9]) {
    const start = 1797195066998.123;
    const segs: Segment[] = [
      { bpm, num: 4, den: 4, startAt: start },
      { bpm: 71, num: 7, den: 8, startAt: start + 50 * barMs({ bpm, num: 4, den: 4 }) },
    ];
    let t = start - 1;
    for (let i = 0; i < 5000; i++) {
      const b = beatAfter(segs, t)!;
      assert.ok(b.time > t, `bpm ${bpm}: beat ${i} did not advance`);
      t = b.time;
    }
  }
});

// --- Server ---
console.log(`\nServer ${BASE}`);
const created = (await (await fetch(`${BASE}/api/sessions`, { method: "POST" })).json()) as { code: string; hostToken: string };
check(`creates session ${created.code}`, () => assert.match(created.code, /^[A-Z0-9]{5}$/));

const host = new Client(created.code, created.hostToken);
const players = [0, 1, 2].map(() => new Client(created.code));
const all = [host, ...players];
await Promise.all(all.map((c) => c.open()));
const welcomes = await Promise.all(
  all.map((c) => {
    const w = c.next("welcome");
    c.send({ t: "hello" });
    return w;
  }),
);
check("only the host is host", () => assert.deepEqual(welcomes.map((w) => w.isHost), [true, false, false, false]));

const syncs = await Promise.all(all.map((c) => c.sync()));
const offsets = syncs.map((s) => s.offset);
const spread = Math.max(...offsets) - Math.min(...offsets);
console.log(
  `  · offsets (ms): ${offsets.map((o) => o.toFixed(1)).join(", ")} · min RTT: ${syncs.map((s) => s.rtt.toFixed(1)).join(", ")}`,
);
check(`everyone estimates the same clock (spread ${spread.toFixed(1)} ms < ${MAX_CLOCK_SPREAD_MS} ms)`, () =>
  assert.ok(spread < MAX_CLOCK_SPREAD_MS),
);

let waits = all.map((c) => c.next("state"));
host.send({ t: "set", tempo: { bpm: 120, num: 3, den: 4 } });
const states1 = await Promise.all(waits);
check("everyone gets 120 in 3/4", () => states1.forEach((s) => assert.deepEqual(s.state.tempo, { bpm: 120, num: 3, den: 4 })));

const errWait = players[0].next("error");
players[0].send({ t: "play" });
const err = await errWait;
check("a player can't press play", () => assert.equal(err.code, "not_host"));

const playWaits = all.map((c) => c.next("state", (m) => m.state.playing));
const sentAt = performance.now() + syncs[0].offset;
host.send({ t: "play" });
const playing = await Promise.all(playWaits);
const startAt = playing[0].state.segments[0].startAt;
check("everyone gets the same start time", () => playing.forEach((p) => assert.deepEqual(p.state.segments, playing[0].state.segments)));
const lead = startAt - sentAt;
check(`the start is ~1.2 s in the future (${lead.toFixed(0)} ms)`, () => assert.ok(lead > 1000 && lead < 1300));

const fivePeers = host.next("peers", (m) => m.peers === 5);
const late = new Client(created.code);
await late.open();
const lateWelcomeWait = late.next("welcome");
late.send({ t: "hello" });
const lateWelcome = await lateWelcomeWait;
check("a late joiner gets the metronome already playing", () => assert.deepEqual(lateWelcome.state.segments, playing[0].state.segments));
await fivePeers;
check("the host sees 5 devices", () => {});

await new Promise((r) => setTimeout(r, 1500)); // now playing
waits = all.map((c) => c.next("state", (m) => m.state.segments.length === 2));
const changeSentAt = performance.now() + syncs[0].offset;
host.send({ t: "set", tempo: { bpm: 90, num: 4, den: 4 } });
const changed = await Promise.all(waits);
const [cur, next] = changed[0].state.segments;
const bars = (next.startAt - cur.startAt) / barMs(cur);
check(`the change lands on a downbeat (bar ${bars})`, () => assert.ok(Math.abs(bars - Math.round(bars)) < 1e-6));
check(`the change is at least 800 ms ahead (${(next.startAt - changeSentAt).toFixed(0)} ms)`, () =>
  assert.ok(next.startAt - changeSentAt >= 780),
);

waits = all.map((c) => c.next("state", (m) => !m.state.playing));
host.send({ t: "stop" });
const stopped = await Promise.all(waits);
check("stop reaches everyone", () => stopped.forEach((s) => assert.equal(s.state.segments.length, 0)));

const fourPeers = host.next("peers", (m) => m.peers === 4);
late.close();
await fourPeers;
check("when one leaves, 4 remain", () => {});

const ghost = new Client("ZZZZZ");
await ghost.open();
const nfWait = ghost.next("error");
ghost.send({ t: "hello" });
const nf = await nfWait;
check("an unknown session answers not_found", () => assert.equal(nf.code, "not_found"));

all.forEach((c) => c.close());
console.log("\nAll good.");
process.exit(0);
