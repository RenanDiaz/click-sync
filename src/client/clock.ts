// NTP-style server clock estimate: each ping measures the round trip (RTT) and the
// offset comes from the samples with the lowest RTT, which are the most reliable.

interface Sample {
  offset: number; // server - performance.now()
  rtt: number;
}

const MAX_SAMPLES = 40;
export const MIN_SAMPLES = 5;

export class ServerClock {
  private samples: Sample[] = [];
  /** server clock = performance.now() + offset */
  offset = 0;
  rtt = 0;
  /** Spread (ms) of the best samples' offsets: a rough error estimate. */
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

  /** Coming back from the background the system clock may have moved: start over. */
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
