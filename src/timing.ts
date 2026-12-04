/** Collects per-step durations so each request logs one summary line, e.g.
 *  timing total=6.2s download=0.4 resize=0.1 gemini[3.5-flash]=5.3 db=0.2 reply=0.2 */
export class Timing {
  private readonly start = Date.now();
  private readonly steps: string[] = [];

  /** Records a finished step; `note` marks failed attempts, e.g. "503" or "timeout". */
  record(label: string, ms: number, note?: string): void {
    this.steps.push(`${label}=${(ms / 1000).toFixed(1)}${note ? `(${note})` : ''}`);
  }

  async step<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const t = Date.now();
    try {
      return await fn();
    } finally {
      this.record(label, Date.now() - t);
    }
  }

  summary(): string {
    return `timing total=${((Date.now() - this.start) / 1000).toFixed(1)}s ${this.steps.join(' ')}`;
  }
}
