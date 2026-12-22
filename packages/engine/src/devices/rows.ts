// The device sessions' table and the sharing switch. No command or event touches them.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import type { Scope } from "../wire/frames.ts";
import type { PushKey } from "./brief.ts";
import type { PushChoices } from "./push.ts";

export interface DeviceRow {
  id: string;
  name: string;
  scopes: Scope[];
  /** The SHA-256 of the session's token, in hex. */
  tokenHash: string;
  host: string | null;
  createdAt: number;
  lastSeenAt: number;
  /** Once the device has shown it holds the token. */
  claimed: boolean;
  /** The owner marked this pairing on the engine's computer. */
  ownerDevice: boolean;
  /** Where its notifications go while it has no socket open; null when it gave none. */
  pushAddress: string | null;
  /** What it chose about them, given with the address; null with none. */
  pushChoices: PushChoices | null;
  /** The key its briefs are sealed to, given with the address; null with none. */
  pushKey: PushKey | null;
}

export interface DeviceRows {
  all(): DeviceRow[];
  /** A new session always starts unmarked. */
  insert(row: Omit<DeviceRow, "ownerDevice">): void;
  remove(id: string): void;
  /** Removes a machine's session, keeping its token's hash to tell that machine it ended. */
  endMachine(id: string, tokenHash: string): void;
  /** The ended machine session whose token has this hash, or undefined. */
  endedMachine(tokenHash: string): string | undefined;
  rename(id: string, name: string): void;
  setOwnerDevice(id: string, ownerDevice: boolean): boolean;
  seen(id: string, at: number): void;
  claim(id: string): void;
  setPush(
    id: string,
    address: string | null,
    choices: PushChoices | null,
    key: PushKey | null,
  ): void;
  sharing(): boolean;
  /** Off removes every row with it. */
  setSharing(on: boolean): void;
}

const SHARING = "sharing";

const toRow = (row: Record<string, unknown>): DeviceRow => ({
  id: String(row.id),
  name: String(row.name),
  scopes: JSON.parse(String(row.scopes_json)) as Scope[],
  tokenHash: String(row.token_hash),
  host: row.host === null ? null : String(row.host),
  createdAt: Number(row.created_at),
  lastSeenAt: Number(row.last_seen_at),
  claimed: row.claimed === 1,
  ownerDevice: row.owner_device === 1,
  pushAddress: row.push_address == null ? null : String(row.push_address),
  pushChoices:
    row.push_choices_json == null
      ? null
      : (JSON.parse(String(row.push_choices_json)) as PushChoices),
  pushKey: row.push_key_json == null ? null : (JSON.parse(String(row.push_key_json)) as PushKey),
});

export function deviceRows(db: DatabaseSync): DeviceRows {
  return {
    all: () => db.prepare("SELECT * FROM devices ORDER BY created_at, id").all().map(toRow),
    insert(row) {
      db.prepare(
        `INSERT INTO devices
           (id, name, scopes_json, token_hash, host, created_at, last_seen_at, claimed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.id,
        row.name,
        JSON.stringify(row.scopes),
        row.tokenHash,
        row.host,
        row.createdAt,
        row.lastSeenAt,
        row.claimed ? 1 : 0,
      );
    },
    remove: (id) => void db.prepare("DELETE FROM devices WHERE id = ?").run(id),
    endMachine(id, tokenHash) {
      transaction(db, () => {
        db.prepare("DELETE FROM devices WHERE id = ?").run(id);
        db.prepare("INSERT OR IGNORE INTO machines_ended (token_hash, id) VALUES (?, ?)").run(
          tokenHash,
          id,
        );
      });
    },
    endedMachine(tokenHash) {
      const row = db.prepare("SELECT id FROM machines_ended WHERE token_hash = ?").get(tokenHash);
      return row === undefined ? undefined : String(row.id);
    },
    rename: (id, name) => void db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, id),
    setOwnerDevice: (id, ownerDevice) =>
      db.prepare("UPDATE devices SET owner_device = ? WHERE id = ?").run(ownerDevice ? 1 : 0, id)
        .changes === 1,
    seen: (id, at) =>
      void db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(at, id),
    claim: (id) => void db.prepare("UPDATE devices SET claimed = 1 WHERE id = ?").run(id),
    setPush: (id, address, choices, key) =>
      void db
        .prepare(
          "UPDATE devices SET push_address = ?, push_choices_json = ?, push_key_json = ? WHERE id = ?",
        )
        .run(
          address,
          choices === null ? null : JSON.stringify(choices),
          key === null ? null : JSON.stringify(key),
          id,
        ),
    sharing: () => readMeta(db, SHARING) === "on",
    setSharing(on) {
      transaction(db, () => {
        if (!on) db.exec("DELETE FROM devices");
        writeMeta(db, SHARING, on ? "on" : "off");
      });
    },
  };
}
