// Estimación del reloj del servidor al estilo NTP: cada ping mide ida y vuelta (RTT)
// y el desfase se toma de las muestras con menor RTT, que son las más confiables.

interface Sample {
  offset: number; // servidor - performance.now()
  rtt: number;
}

const MAX_SAMPLES = 40;
export const MIN_SAMPLES = 5;

export class ServerClock {
  private samples: Sample[] = [];
  /** reloj del servidor = performance.now() + offset */
  offset = 0;
  rtt = 0;
  /** Dispersión (ms) de los desfases de las mejores muestras: una idea del error. */
  spread = 0;

  get ready() {
    return this.samples.length >= MIN_SAMPLES;
  }

  get sampleCount() {
    return this.samples.length;
  }

  addSample(clientSend: number, serverTime: number, clientRecv: number) {
    const rtt = clientRecv - clientSend;
    if (rtt < 0) return;
    this.samples.push({ rtt, offset: serverTime - (clientSend + clientRecv) / 2 });
    if (this.samples.length > MAX_SAMPLES) this.samples.shift();

    const best = [...this.samples]
      .sort((a, b) => a.rtt - b.rtt)
      .slice(0, Math.max(3, Math.ceil(this.samples.length / 3)));
    const offsets = best.map((s) => s.offset).sort((a, b) => a - b);
    this.offset = offsets[Math.floor(offsets.length / 2)];
    this.rtt = best[0].rtt;
    this.spread = offsets[offsets.length - 1] - offsets[0];
  }

  /** Al volver de segundo plano el reloj del sistema puede haberse movido: se empieza de cero. */
  reset() {
    this.samples = [];
  }

  now() {
    return performance.now() + this.offset;
  }

  toPerf(serverTime: number) {
    return serverTime - this.offset;
  }
}
