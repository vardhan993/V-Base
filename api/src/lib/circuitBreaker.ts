// Simple circuit breaker for external providers. State is isolate-local, so
// each Cloudflare isolate learns quickly and recovers automatically.
export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitOptions {
  failureThreshold?: number;
  recoveryMs?: number;
  halfOpenMaxCalls?: number;
}

export class CircuitBreaker {
  private state: CircuitState = "closed";
  private failures = 0;
  private openedAt = 0;
  private halfOpenCalls = 0;
  private threshold: number;
  private recoveryMs: number;
  private halfOpenMaxCalls: number;

  constructor(public name: string, opts: CircuitOptions = {}) {
    this.threshold = opts.failureThreshold ?? 5;
    this.recoveryMs = opts.recoveryMs ?? 30_000;
    this.halfOpenMaxCalls = opts.halfOpenMaxCalls ?? 1;
  }

  getState(): CircuitState {
    if (this.state === "open" && Date.now() - this.openedAt >= this.recoveryMs) {
      this.state = "half_open";
      this.halfOpenCalls = 0;
    }
    return this.state;
  }

  canExecute(): boolean {
    const state = this.getState();
    if (state === "closed") return true;
    if (state === "open") return false;
    if (this.halfOpenCalls < this.halfOpenMaxCalls) {
      this.halfOpenCalls += 1;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.state = "closed";
    this.halfOpenCalls = 0;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.state === "half_open" || this.failures >= this.threshold) {
      this.state = "open";
      this.openedAt = Date.now();
      this.halfOpenCalls = 0;
    }
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canExecute()) {
      throw new Error(`Circuit ${this.name} is open`);
    }
    try {
      const value = await fn();
      this.recordSuccess();
      return value;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }
}

const breakers = new Map<string, CircuitBreaker>();

export function getCircuitBreaker(name: string, opts?: CircuitOptions): CircuitBreaker {
  let b = breakers.get(name);
  if (!b) {
    b = new CircuitBreaker(name, opts);
    breakers.set(name, b);
  }
  return b;
}

export function resetCircuitBreakers(): void {
  breakers.clear();
}
