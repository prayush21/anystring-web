/** Fixed-size window of recent values with median and p95. */
export class RollingStats {
  private readonly buf: number[] = [];
  private readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  push(v: number): void {
    this.buf.push(v);
    if (this.buf.length > this.size) this.buf.shift();
  }

  private quantile(q: number): number {
    if (!this.buf.length) return 0;
    const s = [...this.buf].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
  }

  median(): number {
    return this.quantile(0.5);
  }

  p95(): number {
    return this.quantile(0.95);
  }
}
