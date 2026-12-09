import { expect, test } from "@playwright/test";
import {
  checkCritique,
  checkScript,
  criticMessages,
  recapSnapshot,
  writerMessages,
  type Issue,
} from "../apps/api/src/recap-script.ts";
import { fixtureNodes } from "./fixtures.ts";
import { recapScript } from "./mock-provider.ts";

const issue = (patch: Partial<Issue> = {}): Issue => ({
  severity: "blocker",
  category: "grounding",
  turn: 0,
  problem: "Invented a fact",
  fix: "Drop it",
  ...patch,
});

test("writer schema accepts a valid script and rejects bad shapes", () => {
  expect(checkScript(recapScript()).errors).toBeUndefined();

  const wrongSpeaker = recapScript();
  (wrongSpeaker.turns[0] as { speaker: string }).speaker = "casey";
  expect(checkScript(wrongSpeaker).errors?.join(" ")).toContain("unknown speaker");

  expect(checkScript({ ...recapScript(), extra: true }).errors?.join(" ")).toContain(
    'unknown field "extra"',
  );
  expect(checkScript({ ...recapScript(), turns: recapScript().turns.slice(0, 7) }).errors?.join(" "))
    .toContain("8 to 80");

  const tooFewWords = {
    title: "Short",
    turns: Array.from({ length: 8 }, () => ({ speaker: "mira", text: "Two words." })),
  };
  expect(checkScript(tooFewWords).errors?.join(" ")).toContain("must be 650 to 900");

  const longTurn = recapScript();
  longTurn.turns[0].text = "x".repeat(601);
  expect(checkScript(longTurn).errors?.join(" ")).toContain("1 to 600 characters");
});

test("critic schema accepts an empty list and rejects unknown fields", () => {
  expect(checkCritique({ issues: [] }).errors).toBeUndefined();
  expect(checkCritique({ issues: [issue()] }).value).toHaveLength(1);
  expect(checkCritique({ issues: [issue({ severity: "fatal" as Issue["severity"] })] }).errors)
    .toBeDefined();
  expect(checkCritique({ issues: [{ ...issue(), extra: true }] }).errors).toBeDefined();
  expect(checkCritique({ issues: [issue({ turn: -1 })] }).errors).toBeDefined();
});

test("snapshot caps a large burrow and says what it dropped", () => {
  const many = Array.from({ length: 61 }, (_, index) => ({
    ...fixtureNodes[0],
    id: `node_${index}`,
    parentId: null,
    title: `Card ${index}`,
    createdAt: index,
  }));
  const snapshot = recapSnapshot(many);
  expect(snapshot.omitted).toBe(1);
  expect(snapshot.text).toContain("Omitted 1 older cards");
  expect(snapshot.text).not.toContain("Card 0");
});

test("prompt renderers carry snapshot, rules, personas and prior issues", () => {
  const snapshot = recapSnapshot(fixtureNodes);
  expect(snapshot.omitted).toBe(0);

  const [system, user] = writerMessages(snapshot.text);
  expect(String(system.content)).toContain("Mira");
  expect(String(system.content)).toContain("Theo");
  expect(String(system.content)).toContain("Audio only");
  expect(String(user.content)).toContain(fixtureNodes[2].title);

  const revision = writerMessages(snapshot.text, recapScript(), [issue({ problem: "It summarizes" })]);
  expect(String(revision[1].content)).toContain("It summarizes");

  const critique = criticMessages(snapshot.text, recapScript());
  expect(String(critique[0].content)).toContain("blocker");
  expect(String(critique[1].content)).toContain("TCP");
});
