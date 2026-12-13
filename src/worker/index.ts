export { SessionRoom } from "./session";

// Sin 0/O ni 1/I/L para que el código se pueda dictar en voz alta.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-Z0-9]{4,8}$/;

function makeCode(length = 5): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/sessions" && request.method === "POST") {
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeCode();
        const hostToken = crypto.randomUUID();
        const stub = env.SESSIONS.get(env.SESSIONS.idFromName(code));
        if (await stub.init(hostToken)) return Response.json({ code, hostToken });
      }
      return new Response("No se pudo crear la sesión", { status: 503 });
    }

    const ws = url.pathname.match(/^\/api\/sessions\/([^/]+)\/ws$/);
    if (ws) {
      const code = ws[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response("Código inválido", { status: 400 });
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Se esperaba WebSocket", { status: 426 });
      }
      return env.SESSIONS.get(env.SESSIONS.idFromName(code)).fetch(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
