// The device sessions' table and the sharing switch. No command or event touches them.
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import type { AsksNotYetThere, Scope } from "../wire/frames.ts";
import type { PushKey } from "./brief.ts";
import type { PushChoices } from "./push.ts";
import type { Role } from "./roles.ts";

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
  /** It said it runs on the engine's own computer (true) or on another (false); undefined: not said. */
  here: boolean | undefined;
  /** The person of the team it belongs to (`people`); null for the original owner's and nobody's. */
  personId: string | null;
  /** Who made the code a person's device joined with, the owner by `ownerPerson`; null: not kept. */
  madeBy: string | null;
  /** Its app last said it shows widgets. */
  showsWidgets: boolean;
  /** Where its notifications go while it has no socket open; null when it gave none. */
  pushAddress: string | null;
  /** What it chose about them, given with the address; null with none. */
  pushChoices: PushChoices | null;
  /** The key its briefs are sealed to, given with the address; null with none. */
  pushKey: PushKey | null;
}

export interface DeviceRows {
  /** In the order they joined. */
  all(): DeviceRow[];
  /**
   * A new session always starts unmarked, and nobody's but where its code was made for a person.
   * With `joins`, that person joins with it, in one commit; false when they no longer can.
   */
  insert(
    row: Omit<DeviceRow, "ownerDevice" | "here" | "personId" | "madeBy" | "showsWidgets"> & {
      here?: boolean | undefined;
      personId?: string | null;
      madeBy?: string | null;
    },
    joins?: { name: string; role: Role },
  ): boolean;
  /**
   * When a device that joins `at` is kept as having joined, so that it stays on its side of the
   * first person whatever the computer's clock is set to: the first (`starts`) comes after every
   * device there is, and once there is one no device comes before them (`standingOf`).
   */
  joinsAt(at: number, starts: boolean): number;
  /** The original owner as `madeBy` names them. */
  ownerPerson(): string;
  setHere(id: string, here: boolean): void;
  /**
   * Whether a device ever connected with its session (`device`), and whether one of them said it
   * runs on the engine's own computer (`here`); kept whatever is removed or turned off since.
   */
  joined(): Joined | undefined;
  setJoined(joined: Joined): void;
  remove(id: string): void;
  /** Whether two computers have connected on the machine's join: kept until its session ends. */
  twoConnected(id: string): boolean;
  setTwoConnected(id: string): void;
  /**
   * Which agents' bots can't ask before changes on the machine yet, as it last said: kept while it is
   * away, until its session ends. Undefined for none.
   */
  asksNotYet(id: string): AsksNotYetThere | undefined;
  setAsksNotYet(id: string, said: AsksNotYetThere | undefined): void;
  /** Removes a machine's session, keeping its token's hash to tell that machine it ended. */
  endMachine(id: string, tokenHash: string): void;
  /** The ended machine session whose token has this hash, or undefined. */
  endedMachine(tokenHash: string): string | undefined;
  /** Removes the session of a device whose person was removed, and keeps its token's hash too. */
  endRemoved(id: string, tokenHash: string): void;
  /** Whether the token with this hash was such a device's. */
  wasRemoved(tokenHash: string): boolean;
  rename(id: string, name: string): void;
  setOwnerDevice(id: string, ownerDevice: boolean): boolean;
  setShowsWidgets(id: string, shows: boolean): void;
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
const JOINED = "joined";
/** In `machines_ended`, for a device whose person was removed, where a machine's own id stands. */
const REMOVED = "person-removed";

/** The key in `meta` that says `DeviceRows.twoConnected` of the machine `id`. */
export const TWO_CONNECTED = "two-connected:";

/** The key in `meta` with `DeviceRows.asksNotYet` of the machine `id`, as JSON. */
export const ASKS_NOT_YET = "asks-not-yet:";

/** What a record says of the devices that ever connected (`DeviceRows.joined`). */
export type Joined = "device" | "here";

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
  here: row.here == null ? undefined : row.here === 1,
  personId: row.person_id == null ? null : String(row.person_id),
  madeBy: row.made_by == null ? null : String(row.made_by),
  showsWidgets: row.shows_widgets === 1,
  pushAddress: row.push_address == null ? null : String(row.push_address),
  pushChoices:
    row.push_choices_json == null
      ? null
      : (JSON.parse(String(row.push_choices_json)) as PushChoices),
  pushKey: row.push_key_json == null ? null : (JSON.parse(String(row.push_key_json)) as PushKey),
});

export function deviceRows(db: DatabaseSync): DeviceRows {
  const dropMeta = (key: string) => void db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  /** `machines_ended` keeps the hash of a session's token, with why it ended: a machine's own id. */
  const endKept = (id: string, tokenHash: string, as: string): void =>
    transaction(db, () => {
      db.prepare("DELETE FROM devices WHERE id = ?").run(id);
      dropMeta(TWO_CONNECTED + id);
      dropMeta(ASKS_NOT_YET + id);
      db.prepare("INSERT OR IGNORE INTO machines_ended (token_hash, id) VALUES (?, ?)").run(
        tokenHash,
        as,
      );
    });
  const endedAs = (tokenHash: string): string | undefined => {
    const row = db.prepare("SELECT id FROM machines_ended WHERE token_hash = ?").get(tokenHash);
    return row === undefined ? undefined : String(row.id);
  };
  return {
    all: () => db.prepare("SELECT * FROM devices ORDER BY created_at, rowid").all().map(toRow),
    insert(row) {
      db.prepare(
        `INSERT INTO devices
           (id, name, scopes_json, token_hash, host, created_at, last_seen_at, claimed, here, person_id,
            made_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.id,
        row.name,
        JSON.stringify(row.scopes),
        row.tokenHash,
        row.host,
        row.createdAt,
        row.lastSeenAt,
        row.claimed ? 1 : 0,
        row.here === undefined ? null : row.here ? 1 : 0,
        row.personId ?? null,
        row.madeBy ?? null,
      );
      return true;
    },
    joinsAt(at, starts) {
      const first = db.prepare("SELECT added_at AS at FROM people ORDER BY rowid LIMIT 1").get();
      if (first !== undefined) return Math.max(at, Number(first.at));
      if (!starts) return at;
      const last = db.prepare("SELECT MAX(created_at) AS at FROM devices").get()?.at;
      return last == null ? at : Math.max(at, Number(last) + 1);
    },
    ownerPerson: () => localPerson(db),
    setHere: (id, here) =>
      void db.prepare("UPDATE devices SET here = ? WHERE id = ?").run(here ? 1 : 0, id),
    joined() {
      const value = readMeta(db, JOINED);
      return value === "device" || value === "here" ? value : undefined;
    },
    setJoined: (joined) => writeMeta(db, JOINED, joined),
    remove: (id) => void db.prepare("DELETE FROM devices WHERE id = ?").run(id),
    twoConnected: (id) => readMeta(db, TWO_CONNECTED + id) !== undefined,
    setTwoConnected: (id) => writeMeta(db, TWO_CONNECTED + id, 1),
    asksNotYet(id) {
      const kept = readMeta(db, ASKS_NOT_YET + id);
      return kept === undefined ? undefined : (JSON.parse(kept) as AsksNotYetThere);
    },
    setAsksNotYet(id, said) {
      if (said === undefined) return dropMeta(ASKS_NOT_YET + id);
      // Nothing is kept of one that was removed meanwhile.
      if (db.prepare("SELECT 1 FROM devices WHERE id = ?").get(id) === undefined) return;
      writeMeta(db, ASKS_NOT_YET + id, JSON.stringify(said));
    },
    endMachine: (id, tokenHash) => endKept(id, tokenHash, id),
    endedMachine(tokenHash) {
      const id = endedAs(tokenHash);
      return id === REMOVED ? undefined : id;
    },
    endRemoved: (id, tokenHash) => endKept(id, tokenHash, REMOVED),
    wasRemoved: (tokenHash) => endedAs(tokenHash) === REMOVED,
    rename: (id, name) => void db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, id),
    setOwnerDevice: (id, ownerDevice) =>
      db.prepare("UPDATE devices SET owner_device = ? WHERE id = ?").run(ownerDevice ? 1 : 0, id)
        .changes === 1,
    setShowsWidgets: (id, shows) =>
      void db.prepare("UPDATE devices SET shows_widgets = ? WHERE id = ?").run(shows ? 1 : 0, id),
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
        if (!on) {
          db.exec("DELETE FROM devices");
          db.prepare("DELETE FROM meta WHERE substr(key, 1, ?) = ?").run(
            ASKS_NOT_YET.length,
            ASKS_NOT_YET,
          );
        }
        writeMeta(db, SHARING, on ? "on" : "off");
      });
    },
  };
}
