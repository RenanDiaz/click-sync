import type { ClientMsg, ServerMsg } from "../shared/protocol";
import type { ServerClock } from "./clock";

export type ConnStatus = "connecting" | "open" | "closed" | "not_found";

const BURST_COUNT = 10;
const BURST_GAP_MS = 60;
const PING_EVERY_MS = 2000;

/** WebSocket with automatic reconnection and clock pings. */
export class Connection {
  status: ConnStatus = "connecting";
  private ws: WebSocket | null = null;
  private retry = 0;
  private pingTimer: number | null = null;
  private stopped = false;

  constructor(
    private code: string,
    private hostToken: string | null,
    private clock: ServerClock,
    private onMessage: (msg: ServerMsg) => void,
    private onStatus: (s: ConnStatus) => void,
  ) {
    this.connect();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.clock.reset();
        if (this.ws?.readyState === WebSocket.OPEN) this.burst();
        else if (this.status === "closed") this.connect();
      }
    });
  }

  send(msg: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private setStatus(s: ConnStatus) {
    this.status = s;
    this.onStatus(s);
  }

  private connect() {
    if (this.stopped) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const q = this.hostToken ? `?token=${encodeURIComponent(this.hostToken)}` : "";
    const ws = new WebSocket(`${proto}//${location.host}/api/sessions/${this.code}/ws${q}`);
    this.ws = ws;
    this.setStatus("connecting");

    ws.onopen = () => {
      this.retry = 0;
      this.setStatus("open");
      this.send({ t: "hello" });
      this.burst();
      if (this.pingTimer != null) clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.ping(), PING_EVERY_MS);
    };

    ws.onmessage = (ev) => {
      const recv = performance.now();
      const msg = JSON.parse(ev.data) as ServerMsg;
      if (msg.t === "pong") {
        this.clock.addSample(msg.c, msg.s, recv);
        return;
      }
      if (msg.t === "error" && msg.code === "not_found") {
        this.stopped = true;
        this.setStatus("not_found");
      }
      this.onMessage(msg);
    };

    ws.onclose = () => {
      if (this.pingTimer != null) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.stopped) return;
      this.setStatus("closed");
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      window.setTimeout(() => this.connect(), delay);
    };
  }

  private ping() {
    this.send({ t: "ping", c: performance.now() });
  }

  private burst() {
    for (let i = 0; i < BURST_COUNT; i++) window.setTimeout(() => this.ping(), i * BURST_GAP_MS);
  }
}
