import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_TEMPO,
  START_LEAD_MS,
  sanitizeTempo,
  scheduleChange,
  type ClientMsg,
  type ServerMsg,
  type SessionState,
} from "../shared/protocol";

interface Attachment {
  host: boolean;
}

/** Una sesión sin nadie conectado se borra después de este tiempo. */
const IDLE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Una instancia por sesión. Es el único coordinador de la sesión: guarda el tempo,
 * decide cuándo arranca el metrónomo y le responde los pings de reloj a cada músico.
 * Usa la API de WebSockets con hibernación, así que el estado vive en storage.
 */
export class SessionRoom extends DurableObject<Env> {
  private hostToken: string | null = null;
  private state: SessionState = { tempo: DEFAULT_TEMPO, playing: false, segments: [] };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.hostToken = (await ctx.storage.get<string>("hostToken")) ?? null;
      this.state = (await ctx.storage.get<SessionState>("state")) ?? this.state;
    });
  }

  /** RPC desde el Worker al crear la sesión. Devuelve false si el código ya existe. */
  async init(hostToken: string): Promise<boolean> {
    if (this.hostToken) return false;
    this.hostToken = hostToken;
    await this.ctx.storage.put({ hostToken, state: this.state, createdAt: Date.now() });
    await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    const token = new URL(request.url).searchParams.get("token");
    const host = !!this.hostToken && !!token && token === this.hostToken;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ host } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    // Dentro de un Worker el reloj avanza con cada E/S: aquí vale el instante en que llegó el mensaje.
    const now = Date.now();
    let msg: ClientMsg;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return this.send(ws, { t: "error", code: "bad_request", message: "JSON inválido" });
    }

    if (msg.t === "ping") {
      return this.send(ws, { t: "pong", c: msg.c, s: now });
    }

    if (msg.t === "hello") {
      if (!this.hostToken) {
        this.send(ws, { t: "error", code: "not_found", message: "La sesión no existe" });
        ws.close(4004, "not_found");
        return;
      }
      const { host } = ws.deserializeAttachment() as Attachment;
      this.send(ws, { t: "welcome", isHost: host, state: this.state, peers: this.peerCount() });
      this.broadcast({ t: "peers", peers: this.peerCount() }, ws);
      return;
    }

    const { host } = (ws.deserializeAttachment() as Attachment | null) ?? { host: false };
    if (!host) {
      return this.send(ws, { t: "error", code: "not_host", message: "Solo el host controla el metrónomo" });
    }

    switch (msg.t) {
      case "set": {
        const tempo = sanitizeTempo(msg.tempo);
        if (!tempo) return this.send(ws, { t: "error", code: "bad_request", message: "Tempo inválido" });
        const segments = this.state.playing ? scheduleChange(this.state.segments, tempo, now) : [];
        await this.update({ ...this.state, tempo, segments });
        return;
      }
      case "play": {
        if (this.state.playing) return;
        await this.update({
          ...this.state,
          playing: true,
          segments: [{ ...this.state.tempo, startAt: now + START_LEAD_MS }],
        });
        return;
      }
      case "stop": {
        await this.update({ ...this.state, playing: false, segments: [] });
        return;
      }
      default:
        this.send(ws, { t: "error", code: "bad_request", message: "Mensaje desconocido" });
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ya estaba cerrado
    }
    this.broadcast({ t: "peers", peers: this.peerCount(ws) }, ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast({ t: "peers", peers: this.peerCount(ws) }, ws);
  }

  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
      return;
    }
    await this.ctx.storage.deleteAll();
    this.hostToken = null;
  }

  private async update(state: SessionState) {
    this.state = state;
    await this.ctx.storage.put("state", state);
    await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
    this.broadcast({ t: "state", state });
  }

  private peerCount(exclude?: WebSocket): number {
    return this.ctx
      .getWebSockets()
      .filter((s) => s !== exclude && s.readyState === WebSocket.OPEN).length;
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket cerrándose
    }
  }

  private broadcast(msg: ServerMsg, exclude?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const s of this.ctx.getWebSockets()) {
      if (s === exclude) continue;
      try {
        s.send(data);
      } catch {
        // socket cerrándose
      }
    }
  }
}
