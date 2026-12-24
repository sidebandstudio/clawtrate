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
  if (now - last > 800) say(`loop ${Math.round(now - last)} ms`);
  last = now;
}, 50).unref();
