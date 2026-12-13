// The checks every database open runs, against each product's database: a name the reader
// queries must be one ordinary table, whatever its case; no other table is queried; and a file
// beside the database is never reached through a link.
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { openDatabase, type DatabaseKind } from "../src/database.ts";
import { WHY, seeRoot } from "../src/files.ts";
import { hermesDatabase } from "./hermes/make-hermes-home.ts";
import { agentDatabase, makeStateDatabase, write } from "./make-home.ts";

type Product = {
  kind: DatabaseKind;
  make: (path: string) => void;
  /** A table the reader queries, and the table that holds the schema number. */
  table: string;
  version: { table: string; create: string; newer: string };
};

/** Opens `rel` inside `dir` as the reader does, with `dir` seen where it leads now. */
function openIn(dir: string, rel: string, kind: DatabaseKind) {
  const seen = seeRoot(dir);
  if (seen === undefined) throw new Error(`${dir} is not a folder`);
  return openDatabase(dir, seen, rel, kind);
}

const PRODUCTS: Record<string, Product> = {
  openclaw: {
    kind: "agent",
    make: (path) => agentDatabase(path).close(),
    table: "session_nodes",
    version: {
      table: "schema_meta",
      create:
        "CREATE TABLE Schema_Meta (meta_key TEXT PRIMARY KEY, schema_version INTEGER); PRAGMA user_version = 0;",
      newer: "INSERT INTO Schema_Meta VALUES ('primary', 99)",
    },
  },
  hermes: {
    kind: "hermes",
    make: (path) => hermesDatabase(path, 35).close(),
    table: "messages",
    version: {
      table: "schema_version",
      create: "CREATE TABLE Schema_Version (version INTEGER NOT NULL);",
      newer: "INSERT INTO Schema_Version VALUES (99)",
    },
  },
};

const capitalized = (name: string) =>
  name.replace(/(^|_)([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** A database made by `product`, changed by `sql`, and why opening it fails (or "opened"). */
function open(product: Product, sql = ""): string {
  const dir = tempDir("db-check-");
  const path = join(dir, "data.sqlite");
  product.make(path);
  const writer = new DatabaseSync(path);
  writer.exec(sql);
  writer.close();
  const opened = openIn(dir, "data.sqlite", product.kind);
  if ("why" in opened) return opened.why;
  opened.db.close();
  return "opened";
}

describe.each(Object.entries(PRODUCTS))("a %s database", (_, product) => {
  const { table } = product;

  it("opens as made", () => {
    expect(open(product)).toBe("opened");
  });

  it("is refused when a queried name is a view in other letter case", () => {
    const sql = `ALTER TABLE ${table} RENAME TO stored; CREATE VIEW ${capitalized(table)} AS SELECT * FROM stored;`;
    expect(open(product, sql)).toBe(WHY.notTables);
  });

  it("is refused when a queried name is a virtual table", () => {
    const sql = `ALTER TABLE ${table} RENAME TO stored; CREATE VIRTUAL TABLE ${table} USING fts5(content);`;
    expect(open(product, sql)).toBe(WHY.notTables);
  });

  it("reads the schema number from its table in other letter case", () => {
    const { version } = product;
    const sql = `DROP TABLE ${version.table}; ${version.create} ${version.newer};`;
    // A newer OpenClaw database with every column the reader reads is read; a newer Hermes is not.
    expect(open(product, sql)).toBe(product.kind === "hermes" ? WHY.newer : "opened");
  });

  it("is refused when a file beside it is a link", () => {
    const dir = tempDir("db-check-");
    product.make(join(dir, "data.sqlite"));
    write(join(dir, "elsewhere/empty"), "");
    symlinkSync(join(dir, "elsewhere/empty"), join(dir, "data.sqlite-wal"));
    const opened = openIn(dir, "data.sqlite", product.kind);
    if (!("why" in opened)) opened.db.close();
    expect("why" in opened ? opened.why : "opened").toBe(WHY.unreadable);
  });
});

describe("an OpenClaw database newer than the reader knows", () => {
  const newer = (kind: "state" | "agent", sql: string): string => {
    const dir = tempDir("db-check-");
    const path = join(dir, "data.sqlite");
    if (kind === "state") makeStateDatabase(path, 43);
    else agentDatabase(path, 48).close();
    const writer = new DatabaseSync(path);
    writer.exec(sql);
    writer.close();
    const opened = openIn(dir, "data.sqlite", kind);
    if ("why" in opened) return opened.why;
    opened.db.close();
    return "opened";
  };

  it("is read when it has every table and column the reader reads, and other ones besides", () => {
    expect(newer("agent", "ALTER TABLE session_nodes ADD COLUMN later_field TEXT;")).toBe("opened");
    expect(newer("state", "CREATE TABLE later_table (id TEXT);")).toBe("opened");
  });

  it("counts the content version of the shared database as its schema", () => {
    const sql = `UPDATE schema_meta SET schema_version = 42; PRAGMA user_version = 42;
      INSERT INTO config_machine_state VALUES ('state.schema.contentVersion', '43', 1);
      ALTER TABLE cron_jobs DROP COLUMN sort_order;`;
    expect(newer("state", sql)).toBe(WHY.newer);
  });

  it.each([
    ["agent", "ALTER TABLE session_windows DROP COLUMN created_at;"],
    ["agent", "ALTER TABLE session_nodes RENAME COLUMN label TO title;"],
    ["agent", "DROP TABLE session_transcript_cold_archive_chunks;"],
    ["state", "ALTER TABLE cron_jobs DROP COLUMN job_json;"],
  ] as const)(
    "is refused as newer when the %s database lacks a table or column it reads: %s",
    (kind, sql) => {
      expect(newer(kind, sql)).toBe(WHY.newer);
    },
  );
});

describe("the first product's shared database", () => {
  it("is refused when a trigger is on a queried table named in other letter case", () => {
    const dir = tempDir("db-check-");
    const path = join(dir, "openclaw.sqlite");
    makeStateDatabase(path);
    const writer = new DatabaseSync(path);
    writer.exec("CREATE TRIGGER t AFTER INSERT ON Cron_Jobs BEGIN SELECT 1; END;");
    writer.close();
    const opened = openIn(dir, "openclaw.sqlite", "state");
    if (!("why" in opened)) opened.db.close();
    expect("why" in opened ? opened.why : "opened").toBe(WHY.notTables);
  });
});

describe("a Hermes database", () => {
  it("opens with a table of another product's name it never queries", () => {
    expect(open(PRODUCTS.hermes as Product, "CREATE TABLE schema_meta (unrelated TEXT);")).toBe(
      "opened",
    );
  });
});
