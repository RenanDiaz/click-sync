// Minimal i18n: one dictionary per language, static text via data-i18n attributes,
// dynamic text via t(). English is the source of truth for the keys.

export type Lang = "en" | "es";
type Params = Record<string, string | number>;
type Message = string | ((p: Params) => string);

const en = {
  "app.tagline": "One metronome for the whole band, each player on their own phone.",
  "home.lead.title": "Lead",
  "home.lead.body": "Create the session, pick tempo and meter, and hit play for everyone.",
  "home.create": "Create session",
  "home.join.title": "Join",
  "home.join.placeholder": "CODE",
  "home.join.label": "Session code",
  "home.join.button": "Join",
  "home.join.invalid": "Enter the code the host gave you.",
  "home.createFailed": (p: Params) => `Couldn't create the session: ${p.msg}`,

  "session.leave": "← Leave",
  "session.leave.label": "Leave the session",
  "session.label": "Session",
  "session.share": "Share",
  "session.copied": "Copied!",
  "session.shareText": (p: Params) => `Join session ${p.code}`,
  "role.host": "Host",
  "role.player": "Player",
  "conn.connecting": "Connecting…",
  "conn.open": "Connected",
  "conn.closed": "Reconnecting…",
  "conn.not_found": "No session",
  peers: (p: Params) => `${p.n} ${p.n === 1 ? "device" : "devices"}`,
  "tempo.next": (p: Params) => `Next bar: ${p.bpm} BPM · ${p.meter}`,
  "controls.meter": "Meter",
  "controls.play": "▶ Play",
  "controls.stop": "■ Stop",
  "player.hint": "The host controls tempo and play.",

  "settings.title": "Settings for this device",
  "settings.language": "Language",
  "settings.volume": "Volume",
  "settings.latency": "Latency compensation",
  "settings.latency.help": "Raise it if this phone sounds late (for example with Bluetooth headphones).",
  "sync.clock": "Clock",
  "sync.synced": "synced",
  "sync.syncing": (p: Params) => `syncing (${p.n})`,
  "sync.rtt": "Round trip",
  "sync.uncertainty": "Uncertainty",
  "sync.outputLatency": "Output latency",

  "unlock.button": "Tap to enable sound",
  "unlock.help": "Phones only play audio after a tap.",
  "gone.body": "This session doesn't exist or has expired.",
  "gone.home": "Back to start",
} satisfies Record<string, Message>;

export type Key = keyof typeof en;

const es: Record<Key, Message> = {
  "app.tagline": "Un metrónomo para toda la banda, cada quien en su celular.",
  "home.lead.title": "Dirigir",
  "home.lead.body": "Creas la sesión, eliges tempo y compás, y das play para todos.",
  "home.create": "Crear sesión",
  "home.join.title": "Unirme",
  "home.join.placeholder": "CÓDIGO",
  "home.join.label": "Código de la sesión",
  "home.join.button": "Unirme",
  "home.join.invalid": "Escribe el código que te pasó el host.",
  "home.createFailed": (p) => `No se pudo crear la sesión: ${p.msg}`,

  "session.leave": "← Salir",
  "session.leave.label": "Salir de la sesión",
  "session.label": "Sesión",
  "session.share": "Compartir",
  "session.copied": "¡Copiado!",
  "session.shareText": (p) => `Únete a la sesión ${p.code}`,
  "role.host": "Host",
  "role.player": "Músico",
  "conn.connecting": "Conectando…",
  "conn.open": "Conectado",
  "conn.closed": "Reconectando…",
  "conn.not_found": "Sin sesión",
  peers: (p) => `${p.n} ${p.n === 1 ? "dispositivo" : "dispositivos"}`,
  "tempo.next": (p) => `Siguiente compás: ${p.bpm} BPM · ${p.meter}`,
  "controls.meter": "Compás",
  "controls.play": "▶ Play",
  "controls.stop": "■ Stop",
  "player.hint": "El host controla el tempo y el play.",

  "settings.title": "Ajustes de este dispositivo",
  "settings.language": "Idioma",
  "settings.volume": "Volumen",
  "settings.latency": "Compensar latencia",
  "settings.latency.help": "Súbelo si este celular suena tarde (por ejemplo con audífonos Bluetooth).",
  "sync.clock": "Reloj",
  "sync.synced": "sincronizado",
  "sync.syncing": (p) => `sincronizando (${p.n})`,
  "sync.rtt": "Ida y vuelta",
  "sync.uncertainty": "Incertidumbre",
  "sync.outputLatency": "Latencia de salida",

  "unlock.button": "Toca para activar el sonido",
  "unlock.help": "Los celulares solo dejan sonar audio después de un toque.",
  "gone.body": "Esta sesión no existe o ya expiró.",
  "gone.home": "Volver al inicio",
};

const dictionaries: Record<Lang, Record<Key, Message>> = { en, es };
export const LANG_NAMES: Record<Lang, string> = { en: "English", es: "Español" };
const STORAGE_KEY = "clicksync:lang";

function detect(): Lang {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "en" || saved === "es") return saved;
  // The first supported language in the user's order of preference.
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l.toLowerCase().split("-")[0];
    if (base === "en" || base === "es") return base;
  }
  return "en";
}

let lang: Lang = detect();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return lang;
}

export function t(key: Key, params: Params = {}): string {
  const msg = dictionaries[lang][key] ?? en[key];
  return typeof msg === "function" ? msg(params) : msg;
}

export function setLang(next: Lang) {
  lang = next;
  localStorage.setItem(STORAGE_KEY, next);
  applyStatic();
  listeners.forEach((fn) => fn());
}

export function onLangChange(fn: () => void) {
  listeners.add(fn);
}

/**
 * Fills static text from the HTML:
 *   data-i18n="key"                         -> textContent
 *   data-i18n-attr="placeholder:key,aria-label:key" -> attributes
 */
export function applyStatic(root: ParentNode = document) {
  document.documentElement.lang = lang;
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n as Key);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
    for (const pair of el.dataset.i18nAttr!.split(",")) {
      const [attr, key] = pair.split(":").map((s) => s.trim());
      el.setAttribute(attr, t(key as Key));
    }
  }
}
