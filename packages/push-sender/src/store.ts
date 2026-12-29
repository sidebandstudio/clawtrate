import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type ApnsEnvironment = "development" | "production";
export type Purpose = "alerts" | "widgets" | "activity-start" | "activity";

export interface Device {
  token: string;
  environment: ApnsEnvironment;
  purpose: Purpose;
}

export interface Store {
  register(device: Device, address?: string): string | undefined;
  find(address: string): Device | undefined;
  keep(address: string, sealed: string): void;
  widgets(address: string): string | undefined;
  drop(address: string, token: string): boolean;
  close(): void;
}

const WEEK = 7 * 24 * 60 * 60_000;
const MAX_DEVICES = 100_000;

export function openStore(path: string, now = Date.now): Store {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA secure_delete = ON");
  db.exec("PRAGMA foreign_keys = ON");
  // Older rows have one unique token across all purposes and are all alerts.
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(devices)").all();
    const migrate = columns.length > 0 && !columns.some((row) => row.name === "purpose");
    if (migrate) db.exec("ALTER TABLE devices RENAME TO alerts");
    db.exec(`CREATE TABLE IF NOT EXISTS devices (
      address TEXT PRIMARY KEY, token TEXT NOT NULL, environment TEXT NOT NULL,
      purpose TEXT NOT NULL, expires INTEGER, UNIQUE(token, purpose)
    );
    CREATE INDEX IF NOT EXISTS expiry ON devices(expires) WHERE expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS widgets (
      address TEXT PRIMARY KEY REFERENCES devices(address) ON DELETE CASCADE,
      sealed TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS widget_expiry ON widgets(expires)`);
    if (migrate)
      db.exec(
        "INSERT INTO devices SELECT address, token, environment, 'alerts', NULL FROM alerts; DROP TABLE alerts",
      );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  const findRow = db.prepare("SELECT token, environment, purpose FROM devices WHERE address = ?");
  const dropToken = db.prepare(
    "DELETE FROM devices WHERE token = ? AND purpose = ? AND address != ?",
  );
  const count = db.prepare("SELECT count(*) AS n FROM devices");
  const upsert = db.prepare(
    "INSERT INTO devices VALUES (?, ?, ?, ?, ?) ON CONFLICT (address) DO UPDATE SET token = excluded.token, environment = excluded.environment, expires = excluded.expires",
  );
  const dropRow = db.prepare("DELETE FROM devices WHERE address = ? AND token = ?");
  const keep = db.prepare("INSERT OR REPLACE INTO widgets VALUES (?, ?, ?)");
  const read = db.prepare("SELECT sealed FROM widgets WHERE address = ? AND expires > ?");
  const prune = () => {
    db.prepare("DELETE FROM widgets WHERE expires <= ?").run(now());
    db.prepare("DELETE FROM devices WHERE expires <= ?").run(now());
  };
  prune();
  const timer = setInterval(prune, 60_000).unref();

  return {
    register({ token, environment, purpose }, given) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const reuse = given !== undefined && findRow.get(given)?.purpose === purpose;
        const address = reuse ? given : randomBytes(32).toString("base64url");
        dropToken.run(token, purpose, address);
        if (!reuse && Number(count.get()!.n) >= MAX_DEVICES) {
          db.exec("ROLLBACK");
          return undefined;
        }
        // A Live Activity can stay on the Lock Screen for up to twelve hours.
        const expires = purpose === "activity" ? now() + 12 * 60 * 60_000 : null;
        upsert.run(address, token, environment, purpose, expires);
        db.exec("COMMIT");
        return address;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    find: (address) => findRow.get(address) as Device | undefined,
    keep(address, sealed) {
      keep.run(address, sealed, now() + WEEK);
    },
    widgets: (address) => read.get(address, now())?.sealed as string | undefined,
    drop(address, token) {
      return dropRow.run(address, token).changes > 0;
    },
    close() {
      clearInterval(timer);
      db.close();
    },
  };
}
