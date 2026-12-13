# ClickSync

Un metrónomo para toda la banda, sincronizado entre celulares. El host crea una sesión, elige tempo y compás, y da play; todos los que se unieron con el código oyen el clic al mismo tiempo.

Prueba de concepto sobre **Cloudflare Workers + Durable Objects**.

## Cómo se sincroniza

1. **Un coordinador por sesión.** Cada sesión es un Durable Object (`src/worker/session.ts`) que tiene los WebSockets de todos los conectados, guarda el tempo y es el único reloj que cuenta.
2. **Estimación del reloj (estilo NTP).** Cada celular manda `ping` con su `performance.now()` y el servidor responde con su hora. Con la ida y vuelta estima `offset = servidor − local`, quedándose con las muestras de menor ida y vuelta (`src/client/clock.ts`).
3. **Arranque en el futuro.** Cuando el host da play, el servidor no dice «suena ya». Dice «el pulso 1 es en la hora del servidor `T` = ahora + 1.2 s». Cada celular convierte `T` a su propio reloj.
4. **Programación en el reloj de audio.** Los clics se programan en el `AudioContext` con 250 ms de anticipación (no con `setTimeout`). `getOutputTimestamp()` traduce el reloj de audio a `performance.now()` y ya incluye la latencia de salida (`src/client/metronome.ts`).
5. **Cambios de tempo o compás mientras suena.** Entran en el siguiente inicio de compás que esté al menos 800 ms adelante, así ningún celular tiene programado algo que lo contradiga.
6. **Ajuste manual por dispositivo.** «Compensar latencia» en «Ajustes de este dispositivo» cubre lo que el navegador no reporta (audífonos Bluetooth, por ejemplo).

## Desarrollo

```bash
npm install
npm run dev          # Vite + Worker en workerd, expuesto en la red local (--host)
```

Para probar con celulares: conéctalos al mismo Wi‑Fi y abre `http://<ip-de-tu-mac>:5173`. Sin HTTPS no funciona «mantener la pantalla encendida» (Wake Lock lo exige); en la versión desplegada sí.

Prueba de extremo a extremo (host + 3 músicos + uno que entra tarde, contra local o desplegado):

```bash
node scripts/sync-test.ts http://localhost:5173
```

## Despliegue

```bash
npx wrangler login
npm run deploy
```

Los Durable Objects con SQLite están en el plan gratis de Workers.

## Protocolo

JSON sobre `wss://…/api/sessions/:código/ws` (el host agrega `?token=`). Tipos en `src/shared/protocol.ts`.

- Cliente → `hello`, `ping {c}` y, solo el host, `set {tempo}`, `play`, `stop`
- Servidor → `welcome`, `state {tempo, playing, segments[]}`, `peers`, `pong {c, s}`, `error`

`segments` es la línea de tiempo: cada tramo dice «desde `startAt` (pulso 1 de un compás) suena con este tempo». La precuenta, las canciones por cantidad de compases, los setlists y los cues se pueden construir como más tramos sobre la misma línea de tiempo.

## Límites conocidos de la prueba de concepto

- El token del host solo vive en la pestaña que creó la sesión (sessionStorage). Si se cierra esa pestaña, se pierde el control de la sesión.
- Un navegador en segundo plano (otra app, pantalla apagada) puede pausar el audio. Hay que tener la app abierta al frente; por eso pide mantener la pantalla encendida.
- iPhone: desde Safari 17 suena aunque esté en silencio (`navigator.audioSession`); en versiones anteriores respeta el interruptor de silencio.
- Las sesiones sin nadie conectado se borran a las 24 h.
