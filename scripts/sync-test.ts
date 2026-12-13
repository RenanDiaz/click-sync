// Prueba de extremo a extremo contra el servidor local o desplegado:
//   node scripts/sync-test.ts [http://localhost:5173]
// Simula un host y varios músicos por WebSocket y revisa que todos reciban lo mismo.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import WebSocket from "ws";
import { beatAfter, barMs, type Segment, type ServerMsg } from "../src/shared/protocol.ts";

const BASE = process.argv[2] ?? "http://localhost:5173";
const WS_BASE = BASE.replace(/^http/, "ws");

class Client {
  ws: WebSocket;
  msgs: ServerMsg[] = [];
  samples: { offset: number; rtt: number }[] = [];
  private waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];

  constructor(code: string, token?: string) {
    this.ws = new WebSocket(`${WS_BASE}/api/sessions/${code}/ws${token ? `?token=${token}` : ""}`);
    this.ws.on("message", (data) => {
      const recv = performance.now();
      const m = JSON.parse(String(data)) as ServerMsg;
      if (m.t === "pong") this.samples.push({ rtt: recv - m.c, offset: m.s - (m.c + recv) / 2 });
      this.msgs.push(m);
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
  next<T extends ServerMsg["t"]>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, ms = 3000) {
    return new Promise<Extract<ServerMsg, { t: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout esperando ${t}`)), ms);
      this.waiters.push({
        pred: (m) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>),
        resolve: (m) => (clearTimeout(timer), resolve(m as Extract<ServerMsg, { t: T }>)),
      });
    });
  }
  async sync(n = 15) {
    for (let i = 0; i < n; i++) {
      this.send({ t: "ping", c: performance.now() });
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, 150));
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 5).map((s) => s.offset).sort((a, b) => a - b);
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

// --- Matemática pura de pulsos ---
console.log("Matemática de pulsos");
const seg: Segment[] = [{ bpm: 120, num: 4, den: 4, startAt: 1000 }];
check("antes de empezar, el primer pulso es el arranque", () => assert.deepEqual(beatAfter(seg, 0), { time: 1000, beat: 0, num: 4 }));
check("pulso siguiente a 500 ms", () => assert.deepEqual(beatAfter(seg, 1000), { time: 1500, beat: 1, num: 4 }));
check("vuelve al 1 en el compás siguiente", () => assert.deepEqual(beatAfter(seg, 2600), { time: 3000, beat: 0, num: 4 }));
const two: Segment[] = [seg[0], { bpm: 60, num: 3, den: 4, startAt: 3000 }];
check("el cambio entra en su inicio de compás", () => assert.deepEqual(beatAfter(two, 2600), { time: 3000, beat: 0, num: 3 }));
check("y sigue con el nuevo tempo", () => assert.deepEqual(beatAfter(two, 3000), { time: 4000, beat: 1, num: 3 }));
check("con tiempos de época y tempos no enteros siempre avanza", () => {
  for (const bpm of [90, 97, 133.3, 120, 299.9]) {
    const start = 1797195066998.123;
    const segs: Segment[] = [
      { bpm, num: 4, den: 4, startAt: start },
      { bpm: 71, num: 7, den: 8, startAt: start + 50 * barMs({ bpm, num: 4, den: 4 }) },
    ];
    let t = start - 1;
    for (let i = 0; i < 5000; i++) {
      const b = beatAfter(segs, t)!;
      assert.ok(b.time > t, `bpm ${bpm}: el pulso ${i} no avanzó`);
      t = b.time;
    }
  }
});

// --- Servidor ---
console.log(`\nServidor ${BASE}`);
const created = (await (await fetch(`${BASE}/api/sessions`, { method: "POST" })).json()) as { code: string; hostToken: string };
check(`crea sesión ${created.code}`, () => assert.match(created.code, /^[A-Z0-9]{5}$/));

const host = new Client(created.code, created.hostToken);
const players = [0, 1, 2].map(() => new Client(created.code));
const all = [host, ...players];
await Promise.all(all.map((c) => c.open()));
const welcomes = await Promise.all(all.map((c) => (c.send({ t: "hello" }), c.next("welcome"))));
check("solo el host es host", () => assert.deepEqual(welcomes.map((w) => w.isHost), [true, false, false, false]));

const syncs = await Promise.all(all.map((c) => c.sync()));
const offsets = syncs.map((s) => s.offset);
const spread = Math.max(...offsets) - Math.min(...offsets);
console.log(`  · desfases medidos (ms): ${offsets.map((o) => o.toFixed(1)).join(", ")} · RTT mín: ${syncs.map((s) => s.rtt.toFixed(1)).join(", ")}`);
check(`todos estiman el mismo reloj (dispersión ${spread.toFixed(1)} ms < 5 ms)`, () => assert.ok(spread < 5));

host.send({ t: "set", tempo: { bpm: 120, num: 3, den: 4 } });
const states1 = await Promise.all(all.map((c) => c.next("state")));
check("todos reciben el tempo 120 en 3/4", () => states1.forEach((s) => assert.deepEqual(s.state.tempo, { bpm: 120, num: 3, den: 4 })));

players[0].send({ t: "play" });
const err = await players[0].next("error");
check("un músico no puede dar play", () => assert.equal(err.code, "not_host"));

const sentAt = performance.now() + syncs[0].offset;
host.send({ t: "play" });
const playing = await Promise.all(all.map((c) => c.next("state", (m) => m.state.playing)));
const startAt = playing[0].state.segments[0].startAt;
check("todos reciben el mismo arranque", () => playing.forEach((p) => assert.deepEqual(p.state.segments, playing[0].state.segments)));
const lead = startAt - sentAt;
check(`el arranque queda ~1.2 s en el futuro (${lead.toFixed(0)} ms)`, () => assert.ok(lead > 1000 && lead < 1300));

const late = new Client(created.code);
await late.open();
late.send({ t: "hello" });
const lateWelcome = await late.next("welcome");
check("quien entra tarde recibe el metrónomo sonando", () => assert.deepEqual(lateWelcome.state.segments, playing[0].state.segments));
const peersMsg = await host.next("peers");
check("el host ve 5 dispositivos", () => assert.equal(peersMsg.peers, 5));

await new Promise((r) => setTimeout(r, 1500)); // ya sonando
const changeSentAt = performance.now() + syncs[0].offset;
host.send({ t: "set", tempo: { bpm: 90, num: 4, den: 4 } });
const changed = await Promise.all(all.map((c) => c.next("state", (m) => m.state.segments.length === 2)));
const [cur, next] = changed[0].state.segments;
const bars = (next.startAt - cur.startAt) / barMs(cur);
check(`el cambio cae en inicio de compás (compás ${bars})`, () => assert.ok(Math.abs(bars - Math.round(bars)) < 1e-6));
check(`el cambio queda al menos 800 ms adelante (${(next.startAt - changeSentAt).toFixed(0)} ms)`, () =>
  assert.ok(next.startAt - changeSentAt >= 780),
);

host.send({ t: "stop" });
const stopped = await Promise.all(all.map((c) => c.next("state", (m) => !m.state.playing)));
check("stop llega a todos", () => stopped.forEach((s) => assert.equal(s.state.segments.length, 0)));

late.close();
const afterLeave = await host.next("peers", (m) => m.peers === 4);
check("al salir uno, quedan 4", () => assert.equal(afterLeave.peers, 4));

const ghost = new Client("ZZZZZ");
await ghost.open();
ghost.send({ t: "hello" });
const nf = await ghost.next("error");
check("una sesión inexistente responde not_found", () => assert.equal(nf.code, "not_found"));

all.forEach((c) => c.close());
console.log("\nTodo bien.");
process.exit(0);
