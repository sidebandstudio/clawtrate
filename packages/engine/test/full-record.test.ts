// A transaction on a record that is really full, by SQLite's own page limit.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { transaction } from "../src/schema.ts";
import { recordPath } from "./helpers.ts";

describe("a full record", () => {
  it("#5907: a transaction a full disk ended gives that error, not one of its own", () => {
    const db = new DatabaseSync(recordPath());
    onTestFinished(() => db.close());
    db.exec("CREATE TABLE t (a)");
    const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
    db.exec(`PRAGMA max_page_count = ${pages + 3}`);
    const add = db.prepare("INSERT INTO t VALUES (?)");
    const fillUp = () =>
      transaction(db, () => {
        for (let n = 0; n < 50; n++) add.run("x".repeat(3000));
      });
    expect(fillUp).toThrow(expect.objectContaining({ errcode: 13 }));
    expect(db.prepare("SELECT count(*) AS n FROM t").get()).toEqual({ n: 0 });
    transaction(db, () => add.run("small"));
    expect(db.prepare("SELECT count(*) AS n FROM t").get()).toEqual({ n: 1 });
  });
});
