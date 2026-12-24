import { DatabaseSync, StatementSync } from "node:sqlite";
import { writeSync } from "node:fs";

const say = (line: string): void => void writeSync(2, `STANDSTILL ${line}\n`);
const timed = (owner: object, name: string, most: number): void => {
  const all = owner as Record<string, (...given: unknown[]) => unknown>;
  const real = all[name]!;
  all[name] = function (this: unknown, ...given: unknown[]) {
    const at = performance.now();
    try {
      return real.apply(this, given);
    } finally {
      const took = performance.now() - at;
      if (took > most) say(`${name} ${Math.round(took)} ms ${typeof given[0] === "string" ? given[0].slice(0, 40) : ""}`);
    }
  };
};
timed(DatabaseSync.prototype, "exec", 300);
timed(DatabaseSync.prototype, "close", 300);
timed(StatementSync.prototype, "run", 300);
timed(StatementSync.prototype, "get", 300);
let last = performance.now();
const real = setInterval;
real(() => {
  const now = performance.now();
  if (now - last > 500) say(`loop ${Math.round(now - last)} ms at ${Math.round(now)}`);
  last = now;
}, 50).unref();
import { PerformanceObserver } from "node:perf_hooks";
import { afterAll, expect } from "vitest";
const mb = (): string => {
  const { rss, heapUsed } = process.memoryUsage();
  return `${Math.round(rss / 1e6)} MB, heap ${Math.round(heapUsed / 1e6)} MB`;
};
new PerformanceObserver((list) => {
  for (const { duration, startTime } of list.getEntries())
    if (duration > 150) say(`gc ${Math.round(duration)} ms at ${Math.round(startTime)}, ${mb()}`);
}).observe({ entryTypes: ["gc"] });
afterAll(() => {
  const cpu = process.cpuUsage();
  say(`end ${expect.getState().testPath?.split("/").pop()} ${mb()}, up ${Math.round(performance.now() / 1000)} s, cpu ${Math.round((cpu.user + cpu.system) / 1e6)} s`);
});
