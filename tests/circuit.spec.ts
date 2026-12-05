import { expect, test } from "@playwright/test";
import {
  CircuitOpenError,
  getCircuitBreaker,
  resetCircuitBreakers,
} from "../apps/api/src/circuit-breaker.ts";

test.beforeEach(() => resetCircuitBreakers());

const clock = () => {
  let now = 0;
  return {
    read: () => now,
    set: (value: number) => {
      now = value;
    },
  };
};

test("opens after the failure threshold and fails fast until the cooldown", async () => {
  const time = clock();
  let calls = 0;
  const breaker = getCircuitBreaker("test-open", {
    failureThreshold: 2,
    cooldownMs: 1_000,
    label: "Search",
    now: time.read,
  });
  const fail = () =>
    breaker.run(async () => {
      calls += 1;
      throw new Error("down");
    });

  await expect(fail()).rejects.toThrow("down");
  await expect(fail()).rejects.toThrow("down");
  expect(breaker.state).toBe("open");
  expect(calls).toBe(2);

  await expect(fail()).rejects.toBeInstanceOf(CircuitOpenError);
  await expect(fail()).rejects.toThrow("Search unavailable; retry in 1s");
  expect(calls).toBe(2);

  time.set(1_000);
  await expect(fail()).rejects.toThrow("down");
  expect(calls).toBe(3);
  // The half-open probe failed, so the circuit reopens.
  expect(breaker.state).toBe("open");
});

test("half-opens after the cooldown and closes on success", async () => {
  const time = clock();
  let healthy = false;
  const states: string[] = [];
  const breaker = getCircuitBreaker("test-half", {
    failureThreshold: 1,
    cooldownMs: 100,
    now: time.read,
    onStateChange: (change) => states.push(`${change.from}->${change.to}`),
  });
  const call = () =>
    breaker.run(async () => {
      if (!healthy) throw new Error("down");
      return "ok";
    });

  await expect(call()).rejects.toThrow("down");
  expect(breaker.state).toBe("open");
  await expect(call()).rejects.toBeInstanceOf(CircuitOpenError);

  time.set(100);
  healthy = true;
  await expect(call()).resolves.toBe("ok");
  expect(breaker.state).toBe("closed");
  expect(states).toEqual(["closed->open", "open->half-open", "half-open->closed"]);
});

test("failed probes grow the cooldown up to the cap", async () => {
  const time = clock();
  const breaker = getCircuitBreaker("test-backoff", {
    failureThreshold: 1,
    cooldownMs: 100,
    cooldownFactor: 2,
    maxCooldownMs: 250,
    now: time.read,
  });
  const fail = () =>
    breaker.run(async () => {
      throw new Error("down");
    });

  await expect(fail()).rejects.toThrow("down"); // open until 100
  time.set(100);
  await expect(fail()).rejects.toThrow("down"); // open until 300
  time.set(300);
  await expect(fail()).rejects.toThrow("down"); // open until 550
  time.set(549);
  await expect(fail()).rejects.toMatchObject({ retryAt: 550 });
  time.set(550);
  await expect(fail()).rejects.toThrow("down"); // open until 800, capped at 250
});

test("a success in the closed state resets the failure count", async () => {
  let fail = true;
  const breaker = getCircuitBreaker("test-reset", {
    failureThreshold: 2,
    cooldownMs: 1_000,
    now: () => 0,
  });
  const call = () =>
    breaker.run(async () => {
      if (fail) throw new Error("down");
      return "ok";
    });

  await expect(call()).rejects.toThrow("down");
  fail = false;
  await expect(call()).resolves.toBe("ok");
  fail = true;
  await expect(call()).rejects.toThrow("down");
  await expect(call()).rejects.toThrow("down");
  await expect(call()).rejects.toBeInstanceOf(CircuitOpenError);
});

test("non-outage errors propagate without opening the circuit", async () => {
  const breaker = getCircuitBreaker("test-classify", {
    failureThreshold: 1,
    cooldownMs: 1_000,
    now: () => 0,
    isFailure: (error) =>
      !(error instanceof Error && error.message === "bad request"),
  });

  await expect(
    breaker.run(async () => {
      throw new Error("bad request");
    }),
  ).rejects.toThrow("bad request");
  expect(breaker.state).toBe("closed");
  await expect(breaker.run(async () => "ok")).resolves.toBe("ok");
});

test("the registry reuses one breaker per provider identity", () => {
  const first = getCircuitBreaker("test-registry", {
    failureThreshold: 1,
    cooldownMs: 1,
  });
  const second = getCircuitBreaker("test-registry", {
    failureThreshold: 9,
    cooldownMs: 9,
  });
  expect(second).toBe(first);

  resetCircuitBreakers();
  expect(
    getCircuitBreaker("test-registry", { failureThreshold: 1, cooldownMs: 1 }),
  ).not.toBe(first);
});
