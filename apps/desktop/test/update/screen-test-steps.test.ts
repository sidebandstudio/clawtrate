import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readSteps, timeStep, timeStepSync } from "./screen-test-steps.ts";
import { watchUpdateFile } from "./screen-test-watch.ts";

const profiles: string[] = [];
const profile = () => {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-update-steps-"));
  profiles.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of profiles.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const clock =
  (...times: number[]) =>
  () =>
    times.shift()!;
const at = (ms: number) => new Date(ms).toISOString();

it("times each step, and gives a start without an end no duration", async () => {
  const dir = profile();
  await timeStep(
    dir,
    "folders",
    async () => undefined,
    () => "made",
    clock(1_000, 1_000, 1_311),
  );
  const held = Promise.withResolvers<boolean>();
  const reading = timeStep(
    dir,
    "read-back",
    () => held.promise,
    (proof) => (proof ? "read" : "wrong size"),
    clock(1_400, 1_400, 7_000),
  );
  // No line is unreadable, yet the app may have ended or failed to write the end.
  expect(readSteps(dir)).toEqual([
    { step: "folders", at: at(1_000), ms: 311, outcome: "made" },
    { step: "read-back", at: at(1_400), endUnknown: true },
  ]);
  held.resolve(true);
  await reading;
  expect(readSteps(dir)).toEqual([
    { step: "folders", at: at(1_000), ms: 311, outcome: "made" },
    { step: "read-back", at: at(1_400), ms: 5_600, outcome: "read" },
  ]);
});

it("records a step that threw by its signal or code, never its message, and rethrows", async () => {
  const dir = profile();
  const killed = Object.assign(new Error("Command failed: C:\\Users\\someone\\file.exe"), {
    killed: true,
    signal: "SIGTERM",
  });
  await expect(
    timeStep(
      dir,
      "read-back",
      () => Promise.reject(killed),
      () => "read",
      clock(0, 0, 120_000),
    ),
  ).rejects.toBe(killed);
  await expect(
    timeStep(
      dir,
      "folders",
      () => Promise.reject(new Error("C:\\Users\\someone")),
      () => "made",
      clock(120_001, 120_001, 120_002),
    ),
  ).rejects.toThrow();
  expect(readSteps(dir)).toEqual([
    { step: "read-back", at: at(0), ms: 120_000, outcome: "threw SIGTERM" },
    { step: "folders", at: at(120_001), ms: 1, outcome: "threw" },
  ]);
});

it("keeps the records around a torn line, and the next app's first record whole", async () => {
  const dir = profile();
  await timeStep(
    dir,
    "folders",
    async () => undefined,
    () => "made",
    clock(1_000, 1_000, 1_300),
  );
  // An app ended while a read-back ran, and while writing a line; the next launch writes on.
  void timeStep(
    dir,
    "read-back",
    () => new Promise(() => {}),
    () => "read",
    clock(1_400),
  );
  appendFileSync(join(dir, "update-steps.jsonl"), '{"step":"read-');
  void timeStep(
    dir,
    "read-back",
    () => new Promise(() => {}),
    () => "read",
    clock(2_000),
  );
  await timeStep(
    dir,
    "folders",
    async () => undefined,
    () => "made",
    clock(2_100, 2_100, 2_400),
  );
  expect(readSteps(dir)).toEqual([
    { step: "folders", at: at(1_000), ms: 300, outcome: "made" },
    { step: "read-back", at: at(1_400), endUnknown: true },
    // Counted, never copied.
    { unreadable: 1 },
    { step: "read-back", at: at(2_000), endUnknown: true },
    { step: "folders", at: at(2_100), ms: 300, outcome: "made" },
  ]);
});

it("counts a line still being written as unreadable, and gives null without a log", async () => {
  const dir = profile();
  expect(readSteps(dir)).toBeNull();
  void timeStep(
    dir,
    "read-back",
    () => new Promise(() => {}),
    () => "read",
    clock(10),
  );
  appendFileSync(join(dir, "update-steps.jsonl"), '{"step":"read-back","at":10,"ms"');
  expect(readSteps(dir)).toEqual([
    { step: "read-back", at: at(10), endUnknown: true },
    { unreadable: 1 },
  ]);
});

it("starts a step's time once its start line is written", async () => {
  const dir = profile();
  const log = join(dir, "update-steps.jsonl");
  // Each line takes 4 s to write, as a synchronous write can on a busy Windows
  // runner, and each step's own work 50 ms.
  let worked = 0;
  const now = () =>
    (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0) * 4_000 +
    worked;
  await timeStep(
    dir,
    "inspect",
    async () => {
      worked += 50;
    },
    () => "installable",
    now,
  );
  timeStepSync(
    dir,
    "watch",
    () => {
      worked += 50;
    },
    () => "watching",
    now,
  );
  expect(readSteps(dir)).toEqual([
    { step: "inspect", at: at(0), ms: 50, outcome: "installable" },
    { step: "watch", at: at(8_050), ms: 50, outcome: "watching" },
  ]);
});

it("records a step that threw before returning by its code, never its message, and rethrows", () => {
  const dir = profile();
  const missing = Object.assign(new Error("ENOENT: lstat 'C:\\Users\\someone\\file.exe'"), {
    code: "ENOENT",
  });
  expect(() =>
    timeStepSync(
      dir,
      "watch",
      () => {
        throw missing;
      },
      () => "watching",
      clock(5, 5, 7),
    ),
  ).toThrow(missing);
  expect(readSteps(dir)).toEqual([{ step: "watch", at: at(5), ms: 2, outcome: "threw ENOENT" }]);
});

it("times the watch on a download in its profile's log, and returns the working watch", () => {
  const dir = profile();
  // The file is <profile>/updates/<offer>/<name>.
  const offer = join(dir, "updates", "offer");
  mkdirSync(offer, { recursive: true });
  const file = join(offer, "Clawtrate.exe");
  writeFileSync(file, "bytes");
  const watch = watchUpdateFile(file, () => {});
  try {
    expect(watch.current()).toBe(true);
  } finally {
    watch.close();
  }
  expect(() => watchUpdateFile(join(offer, "missing.exe"), () => {})).toThrow();
  expect(readSteps(dir)).toEqual([
    { step: "watch", at: expect.any(String), ms: expect.any(Number), outcome: "watching" },
    // Its code, never the path the error names.
    { step: "watch", at: expect.any(String), ms: expect.any(Number), outcome: "threw ENOENT" },
  ]);
});
