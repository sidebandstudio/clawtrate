// What the sender keeps: each push address with the APNs token and environment it stands for, and
// nothing else. One row per token, so a phone that registers again without its address replaces
// its old row instead of adding one.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** Which APNs a token belongs to, as the app's `aps-environment` entitlement names it. */
export type ApnsEnvironment = "development" | "production";

export interface Device {
  token: string;
  environment: ApnsEnvironment;
}

export interface Store {
  /**
   * Keeps `device` and answers its address. Given the `address` it holds, the phone keeps that
   * address with its new token; an address the store doesn't know gets a new one.
   */
  register(device: Device, address?: string): string;
  find(address: string): Device | undefined;
  /** Drops `address` if it still stands for `token`; false when it doesn't, or is gone already. */
  drop(address: string, token: string): boolean;
  close(): void;
}

/** 256 random bits, base64url: 43 characters the engine takes as a push address. */
const newAddress = (): string => randomBytes(32).toString("base64url");

export function openStore(path: string): Store {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  // A dropped token is overwritten in the file, not left in a free page.
  db.exec("PRAGMA secure_delete = ON");
  db.exec(
    "CREATE TABLE IF NOT EXISTS devices (address TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, environment TEXT NOT NULL)",
  );
  const findRow = db.prepare("SELECT token, environment FROM devices WHERE address = ?");
  const dropToken = db.prepare("DELETE FROM devices WHERE token = ? AND address != ?");
  const upsert = db.prepare(
    "INSERT INTO devices (address, token, environment) VALUES (?, ?, ?) ON CONFLICT (address) DO UPDATE SET token = excluded.token, environment = excluded.environment",
  );
  const dropRow = db.prepare("DELETE FROM devices WHERE address = ? AND token = ?");

  return {
    register({ token, environment }, given) {
      const address = given !== undefined && findRow.get(given) ? given : newAddress();
      db.exec("BEGIN IMMEDIATE");
      try {
        dropToken.run(token, address);
        upsert.run(address, token, environment);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return address;
    },
    find(address) {
      const row = findRow.get(address) as Device | undefined;
      return row && { token: row.token, environment: row.environment };
    },
    drop(address, token) {
      return dropRow.run(address, token).changes > 0;
    },
    close: () => db.close(),
  };
}
