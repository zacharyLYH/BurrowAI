// A small, dependency-free circuit breaker. It knows nothing about models,
// search, or the graph: callers supply the task, a failure predicate, and a
// logger hook.
//
// States:
//   closed    - calls run; consecutive failures count toward the threshold.
//   open      - calls fail fast until the cooldown expires.
//   half-open - one probe is allowed; success closes, failure reopens with a
//               longer cooldown (exponential, capped).

export type CircuitState = "closed" | "open" | "half-open";

export type CircuitStateChange = {
  name: string;
  from: CircuitState;
  to: CircuitState;
  failures: number;
  cooldownMs: number;
  openUntil?: number;
  error?: unknown;
};

export type CircuitBreakerOptions = {
  // Consecutive failures allowed before the circuit opens.
  failureThreshold: number;
  // Delay before the first half-open probe.
  cooldownMs: number;
  // Multiplier applied after each failed half-open probe.
  cooldownFactor?: number;
  // Upper bound for the grown cooldown.
  maxCooldownMs?: number;
  // Short name used in CircuitOpenError messages.
  label?: string;
  // Which errors count as an outage. Defaults to every error.
  isFailure?: (error: unknown) => boolean;
  now?: () => number;
  onStateChange?: (change: CircuitStateChange) => void;
};

export class CircuitOpenError extends Error {
  readonly breaker: string;
  readonly retryAt: number;

  constructor(breaker: string, label: string, retryAt: number, now: number) {
    const wait = Math.max(0, Math.ceil((retryAt - now) / 1000));
    super(wait > 0 ? `${label} unavailable; retry in ${wait}s` : `${label} unavailable`);
    this.name = "CircuitOpenError";
    this.breaker = breaker;
    this.retryAt = retryAt;
  }
}

const positive = (value: number, fallback: number) =>
  Number.isFinite(value) && value >= 1 ? value : fallback;

export class CircuitBreaker {
  readonly name: string;
  private readonly label: string;
  private readonly failureThreshold: number;
  private readonly baseCooldownMs: number;
  private readonly cooldownFactor: number;
  private readonly maxCooldownMs: number;
  private readonly isFailure: (error: unknown) => boolean;
  private readonly now: () => number;
  private readonly onStateChange?: (change: CircuitStateChange) => void;

  private stateValue: CircuitState = "closed";
  private failures = 0;
  private currentCooldownMs: number;
  private openUntil = 0;
  private trialInFlight = false;

  constructor(name: string, options: CircuitBreakerOptions) {
    this.name = name;
    this.label = options.label ?? "Provider";
    this.failureThreshold = positive(options.failureThreshold, 3);
    this.baseCooldownMs = positive(options.cooldownMs, 30_000);
    this.cooldownFactor = positive(options.cooldownFactor ?? 2, 2);
    this.maxCooldownMs = Math.max(
      this.baseCooldownMs,
      positive(options.maxCooldownMs ?? this.baseCooldownMs * 8, this.baseCooldownMs),
    );
    this.currentCooldownMs = this.baseCooldownMs;
    this.isFailure = options.isFailure ?? (() => true);
    this.now = options.now ?? Date.now;
    this.onStateChange = options.onStateChange;
  }

  get state(): CircuitState {
    return this.stateValue;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    const now = this.now();
    if (this.stateValue === "open") {
      if (now < this.openUntil) {
        throw new CircuitOpenError(this.name, this.label, this.openUntil, now);
      }
      this.enter("half-open");
    } else if (this.stateValue === "half-open" && this.trialInFlight) {
      // Only one probe at a time; everyone else keeps failing fast.
      throw new CircuitOpenError(this.name, this.label, this.openUntil, now);
    }

    this.trialInFlight = true;
    try {
      const result = await task();
      this.recordSuccess();
      return result;
    } catch (error) {
      // A reachable provider that rejects the request is not an outage.
      if (this.isFailure(error)) this.recordFailure(error);
      else this.recordSuccess();
      throw error;
    } finally {
      this.trialInFlight = false;
    }
  }

  private recordSuccess() {
    const from = this.stateValue;
    this.failures = 0;
    this.currentCooldownMs = this.baseCooldownMs;
    this.openUntil = 0;
    if (from !== "closed") {
      this.stateValue = "closed";
      this.emit(from, "closed");
    }
  }

  private recordFailure(error: unknown) {
    this.failures += 1;
    if (this.stateValue === "half-open") {
      this.currentCooldownMs = Math.min(
        this.currentCooldownMs * this.cooldownFactor,
        this.maxCooldownMs,
      );
      this.open(error);
      return;
    }
    if (this.failures >= this.failureThreshold) {
      this.currentCooldownMs = this.baseCooldownMs;
      this.open(error);
    }
  }

  private open(error: unknown) {
    const from = this.stateValue;
    this.stateValue = "open";
    this.openUntil = this.now() + this.currentCooldownMs;
    this.emit(from, "open", error);
  }

  private enter(to: CircuitState) {
    const from = this.stateValue;
    this.stateValue = to;
    this.emit(from, to);
  }

  private emit(from: CircuitState, to: CircuitState, error?: unknown) {
    this.onStateChange?.({
      name: this.name,
      from,
      to,
      failures: this.failures,
      cooldownMs: this.currentCooldownMs,
      ...(to === "open" ? { openUntil: this.openUntil } : {}),
      ...(error !== undefined ? { error } : {}),
    });
  }
}

// Break down by provider identity, not by card: one wedged endpoint should be
// skipped for every run until it recovers.
const registry = new Map<string, CircuitBreaker>();

export function getCircuitBreaker(
  name: string,
  options: CircuitBreakerOptions,
): CircuitBreaker {
  const existing = registry.get(name);
  if (existing) return existing;
  const breaker = new CircuitBreaker(name, options);
  registry.set(name, breaker);
  return breaker;
}

// Test seam: process state must not leak between cases.
export function resetCircuitBreakers() {
  registry.clear();
}
