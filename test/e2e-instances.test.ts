// CI runs each e2e shard with a list of files and nothing else on the command line, so global
// setup can't tell which specs its shard runs. A spec that needs a gateway instance of its own
// starts it in its own beforeAll, recorded first, and resets it in its afterAll: only the shard
// that runs the file starts it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

/** The spec's beforeAll and afterAll, as written. */
function hooks(file: string) {
  const spec = source(file);
  const start = spec.indexOf("test.beforeAll(");
  const end = spec.indexOf("test.afterAll(");
  expect(start, `${file} has a beforeAll`).toBeGreaterThan(-1);
  expect(end, `${file} has an afterAll after its beforeAll`).toBeGreaterThan(start);
  return { spec, before: spec.slice(start, end), after: spec.slice(end) };
}

describe("which end-to-end runs start the accounts instance", () => {
  it("only a runner that runs one of its specs: their worker fixture starts it, global setup never does", () => {
    const setup = source("e2e/global-setup.ts");
    expect(setup).not.toContain("-acct`");
    expect(setup).not.toContain("--with-accounts");
    const fixture = source("e2e/accounts-instance.ts");
    expect(fixture).toContain("= `e2e-${record.run}-acct`;");
    expect(fixture).toContain('{ scope: "worker"');
    // Recorded before it starts, and reset after the worker's last use of it.
    const saved = fixture.indexOf("saveRecord(RECORDS, record)");
    expect(saved).toBeGreaterThan(-1);
    expect(fixture.indexOf('"--with-accounts"')).toBeGreaterThan(saved);
    // Started, used and reset through whileStarted, which resets it also when the start's checks
    // throw (test/e2e-accounts-instance.test.ts).
    expect(fixture.replace(/\s+/g, " ")).toContain(
      "whileStarted( start, () => use(ACCOUNTS), () => cleanUp(RECORDS, record, resetInstance), )",
    );
    for (const file of [
      "e2e/accounts.spec.ts",
      "e2e/machines.spec.ts",
      "e2e/check-ins.spec.ts",
      "e2e/model-refresh.spec.ts",
    ]) {
      const { spec, before } = hooks(file);
      expect(spec, file).toContain('import { ACCOUNTS, test } from "./accounts-instance.ts";');
      expect(before, file).toContain("accountsInstance");
    }
  });
});
