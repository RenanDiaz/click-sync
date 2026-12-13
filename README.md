# ClickSync

One metronome for the whole band, synced across phones. The host creates a session, picks tempo and meter, and hits play; everyone who joined with the code hears the click at the same time.

Proof of concept on **Cloudflare Workers + Durable Objects**. Live at https://click-sync.renandiazreyes.workers.dev

## How sync works

1. **One coordinator per session.** Each session is a Durable Object (`src/worker/session.ts`) that holds everyone's WebSocket, stores the tempo, and is the only clock that matters.
2. **NTP-style clock estimate.** Each phone sends `ping`s with its `performance.now()` and the server replies with its time. From the round trip it estimates `offset = server − local`, keeping the samples with the lowest round trip (`src/client/clock.ts`).
3. **Start in the future.** When the host hits play, the server doesn't say "play now". It says "beat 1 is at server time `T` = now + 1.2 s". Each phone converts `T` to its own clock.
4. **Scheduled on the audio clock.** Clicks are scheduled on the `AudioContext` 250 ms ahead (not with `setTimeout`). `getOutputTimestamp()` maps the audio clock to `performance.now()` and already includes output latency (`src/client/metronome.ts`).
5. **Tempo or meter changes while playing** land on the next downbeat at least 800 ms away, so no phone has already scheduled something that contradicts them.
6. **Per-device manual offset.** "Latency compensation" under "Settings for this device" covers what the browser doesn't report (Bluetooth headphones, for example).

## Languages

The UI is in English and Spanish (`src/client/i18n.ts`). It follows the browser's language and can be switched from the home screen or the session settings; the choice is saved per device. To add a language, add a dictionary with the same keys as `en` and its name to `LANG_NAMES`.

## Development

```bash
npm install
npm run dev          # Vite + the Worker in workerd, exposed on the local network (--host)
```

To try it on phones: put them on the same Wi‑Fi and open `http://<your-mac-ip>:5173`. Without HTTPS, "keep the screen on" doesn't work (Wake Lock requires it); on the deployed version it does.

End-to-end test (host + 3 players + a late joiner, against local or deployed):

```bash
node scripts/sync-test.ts http://localhost:5173
```

## Deployment

```bash
npx wrangler login
npm run deploy
```

Durable Objects with SQLite are on the Workers free plan.

## Protocol

JSON over `wss://…/api/sessions/:code/ws` (the host adds `?token=`). Types in `src/shared/protocol.ts`.

- Client → `hello`, `ping {c}` and, host only, `set {tempo}`, `play`, `stop`
- Server → `welcome`, `state {tempo, playing, segments[]}`, `peers`, `pong {c, s}`, `error`

`segments` is the timeline: each segment says "from `startAt` (beat 1 of a bar) play at this tempo". Count-in bars, songs with a set number of bars, setlists and cues can all be built as more segments on the same timeline.

## Roadmap

- Count-in bars
- Click sound selection
- Cues
- Songs defined by number of bars
- Setlists: several songs in a row with time between them
- Session security
- Tempo and meter changes (scheduled, within a song)
- **Lighting sync with SoundSwitch (or any Ableton Link app).** Browsers can't speak Link (UDP multicast on the LAN), so it needs a small Node bridge on a laptop on the same network as SoundSwitch: it joins the session over WebSocket like any device, syncs its clock with the server, and drives Link's tempo and bar phase from the `segments` (or, the other way round, acts as host and follows Link). First step: confirm which sync protocols the installed SoundSwitch version accepts (Ableton Link, MIDI clock).

## Known limits of the proof of concept

- The host token only lives in the tab that created the session (sessionStorage). Closing that tab loses control of the session.
- A browser in the background (another app, screen off) can pause audio. Keep the app open in front; that's why it asks to keep the screen on.
- iPhone: from Safari 17 it plays even on silent (`navigator.audioSession`); earlier versions respect the silent switch.
- Sessions with nobody connected are deleted after 24 h.
