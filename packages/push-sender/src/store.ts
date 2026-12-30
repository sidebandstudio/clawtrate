import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type ApnsEnvironment = "development" | "production";
export type Purpose = "alerts" | "widgets" | "activity-start" | "activity";

export interface Device {
  token: string;
  environment: ApnsEnvironment;
  purpose: Purpose;
}

interface Version {
  startedAt: number;
  revision: number;
}

export interface Store {
  register(device: Device, address?: string): string | undefined;
  find(address: string): Device | undefined;
  /** The newest for each engine: a phone gives all of its computers one address. */
  keep(address: string, engineId: string, sealed: string, version?: Version): void;
  widgets(address: string): string[];
  drop(address: string, token: string): boolean;
  close(): void;
}

const WEEK = 7 * 24 * 60 * 60_000;
const MAX_DEVICES = 100_000;
/** The computers of one phone whose widgets are kept. */
const MAX_ENGINES = 4;

export function openStore(path: string, now = Date.now): Store {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA secure_delete = ON");
  db.exec("PRAGMA foreign_keys = ON");
  // A rollback must still be able to insert alerts and delete by token in devices.
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      address TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, environment TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS destinations (
      address TEXT PRIMARY KEY, token TEXT NOT NULL, environment TEXT NOT NULL,
      purpose TEXT NOT NULL, expires INTEGER, UNIQUE(token, purpose)
    );
    CREATE INDEX IF NOT EXISTS expiry ON destinations(expires) WHERE expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS widgets (
      address TEXT NOT NULL REFERENCES destinations(address) ON DELETE CASCADE,
      engine TEXT NOT NULL, sealed TEXT NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY (address, engine)
    );
    CREATE INDEX IF NOT EXISTS widget_expiry ON widgets(expires);
    CREATE TRIGGER IF NOT EXISTS limit_snapshots AFTER INSERT ON widgets BEGIN
      DELETE FROM widgets WHERE rowid IN (
        SELECT rowid FROM widgets ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET 1024
      );
    END`);
  const findRow = db.prepare(`
    SELECT token, environment, 'alerts' AS purpose FROM devices WHERE address = ?
    UNION ALL SELECT token, environment, purpose FROM destinations WHERE address = ?`);
  const dropAlert = db.prepare("DELETE FROM devices WHERE token = ? AND address != ?");
  const dropToken = db.prepare(
    "DELETE FROM destinations WHERE token = ? AND purpose = ? AND address != ?",
  );
  const countAlerts = db.prepare("SELECT count(*) AS n FROM devices");
  const count = db.prepare("SELECT count(*) AS n FROM destinations");
  const upsertAlert = db.prepare(
    "INSERT INTO devices VALUES (?, ?, ?) ON CONFLICT (address) DO UPDATE SET token = excluded.token, environment = excluded.environment",
  );
  const upsert = db.prepare(
    "INSERT INTO destinations VALUES (?, ?, ?, ?, ?) ON CONFLICT (address) DO UPDATE SET token = excluded.token, environment = excluded.environment, expires = excluded.expires",
  );
  const dropRow = db.prepare("DELETE FROM devices WHERE address = ? AND token = ?");
  const dropDestination = db.prepare("DELETE FROM destinations WHERE address = ? AND token = ?");
  if (
    !db
      .prepare("PRAGMA table_info(widgets)")
      .all()
      .some((row) => row.name === "startedAt")
  ) {
    db.exec(
      "BEGIN; ALTER TABLE widgets ADD COLUMN startedAt INTEGER; ALTER TABLE widgets ADD COLUMN revision INTEGER; COMMIT",
    );
  }
  const keep =
    db.prepare(`INSERT OR REPLACE INTO widgets (address, engine, sealed, expires, startedAt, revision)
    SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM widgets WHERE address = ? AND engine = ? AND startedAt IS NOT NULL
      AND (? IS NULL OR (startedAt, revision) >= (?, ?))
    )`);
  const trim = db.prepare(
    "DELETE FROM widgets WHERE address = ? AND rowid NOT IN (SELECT rowid FROM widgets WHERE address = ? ORDER BY rowid DESC LIMIT ?)",
  );
  const read = db.prepare("SELECT sealed FROM widgets WHERE address = ? AND expires > ?");
  const prune = () => {
    db.prepare("DELETE FROM widgets WHERE expires <= ?").run(now());
    db.prepare("DELETE FROM destinations WHERE expires <= ?").run(now());
  };
  prune();
  const timer = setInterval(prune, 60_000).unref();

  return {
    register({ token, environment, purpose }, given) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const reuse = given !== undefined && findRow.get(given, given)?.purpose === purpose;
        const address = reuse ? given : randomBytes(32).toString("base64url");
        const alert = purpose === "alerts";
        if (alert) dropAlert.run(token, address);
        else dropToken.run(token, purpose, address);
        if (!reuse && Number((alert ? countAlerts : count).get()!.n) >= MAX_DEVICES) {
          db.exec("ROLLBACK");
          return undefined;
        }
        // A Live Activity can stay on the Lock Screen for up to twelve hours.
        const expires = purpose === "activity" ? now() + 12 * 60 * 60_000 : null;
        if (alert) upsertAlert.run(address, token, environment);
        else upsert.run(address, token, environment, purpose, expires);
        db.exec("COMMIT");
        return address;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    find: (address) => findRow.get(address, address) as Device | undefined,
    keep(address, engineId, sealed, version) {
      const { startedAt = null, revision = null } = version ?? {};
      keep.run(
        address,
        engineId,
        sealed,
        now() + WEEK,
        startedAt,
        revision,
        address,
        engineId,
        startedAt,
        startedAt,
        revision,
      );
      trim.run(address, address, MAX_ENGINES);
    },
    widgets: (address) => read.all(address, now()).map((row) => String(row.sealed)),
    drop(address, token) {
      return (
        dropRow.run(address, token).changes > 0 || dropDestination.run(address, token).changes > 0
      );
    },
    close() {
      clearInterval(timer);
      db.close();
    },
  };
}
