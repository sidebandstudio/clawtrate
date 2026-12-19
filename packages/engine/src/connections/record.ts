import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Decider, Payload, Projector } from "../types.ts";
import type {
  ConnectionCapability,
  ConnectionGrant,
  ConnectionScope,
  ShellConnection,
} from "../wire/frames.ts";

const required: Record<ConnectionCapability, ConnectionScope> = {
  read: "gmail.readonly",
  draft: "gmail.compose",
  send: "gmail.compose",
  "calendar-read": "calendar.events.readonly",
  "calendar-change": "calendar.events",
};

const supportedScopes = new Set(Object.values(required));

export const isCapability = (value: unknown): value is ConnectionCapability =>
  typeof value === "string" && Object.hasOwn(required, value);

/** Receipt identity survives event pruning. Keep no copy of a refused payload. */
export function connectionHash(kind: string, payload: Payload): string | null {
  if (kind !== "grant.set" && kind !== "connection.record") return null;
  const fields = Object.keys(payload)
    .sort()
    .map((key) => [
      key,
      key === "connectedBy" ? ConnectionPerson.idOf(payload[key]) : payload[key],
    ]);
  return createHash("sha256")
    .update(JSON.stringify([kind, ...fields]))
    .digest("hex");
}

// Only simple mailbox addresses. In particular, never accept a URL or its user information.
function mailbox(address: unknown): address is string {
  if (typeof address !== "string" || address.length > 254) return false;
  const [local, domain, extra] = address.split("@");
  return (
    !!local &&
    local.length <= 64 &&
    /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(local) &&
    extra === undefined &&
    !!domain &&
    domain.includes(".") &&
    domain.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

/** An engine-issued reference for one person, independent of their role and devices. */
export class ConnectionPerson {
  readonly #id = randomUUID();

  static idOf(person: unknown): string | undefined {
    return typeof person === "object" && person !== null && #id in person ? person.#id : undefined;
  }
}

export interface ConnectionView {
  grantCurrent(connectionId: string, botId: string, reviewed: number): boolean;
  connection(id: string): ShellConnection | undefined;
  connectionFor(address: string): { id: string; reported: number } | undefined;
}

export function shellConnections(db: DatabaseSync, id?: string): ShellConnection[] {
  const accounts = new Map<string, ShellConnection>();
  const where = id === undefined ? "" : " WHERE id = ?";
  const ids = id === undefined ? [] : [id];
  for (const row of db.prepare(`SELECT * FROM connections${where} ORDER BY id`).all(...ids)) {
    accounts.set(String(row.id), {
      id: String(row.id),
      provider: "google",
      address: String(row.address),
      state: row.state as ShellConnection["state"],
      scopes: JSON.parse(String(row.scopes_json)) as ConnectionScope[],
      connectedAt: Number(row.connected_at),
      grants: [],
    });
  }
  if (accounts.size === 0) return [];
  const filter = id === undefined ? "" : " WHERE connection_id = ?";
  for (const row of db
    .prepare(`SELECT * FROM connection_grants${filter}
    ORDER BY connection_id, bot_id, capability`)
    .all(...ids)) {
    accounts.get(String(row.connection_id))?.grants.push({
      botId: String(row.bot_id),
      capability: row.capability as ConnectionCapability,
      mode: row.mode as ConnectionGrant["mode"],
    });
  }
  return [...accounts.values()];
}

export const connectionView = (db: DatabaseSync): ConnectionView => ({
  // Unrelated task events can advance the shell without invalidating the owner's choice.
  grantCurrent: (connectionId, botId, reviewed) =>
    db
      .prepare(`SELECT 1 FROM connections c, bots b
      WHERE c.id = ? AND b.id = ? AND ? BETWEEN MAX(c.revision, b.bot_sequence, b.grant_since)
      AND (SELECT seq FROM sqlite_sequence WHERE name = 'events')`)
      .get(connectionId, botId, reviewed) !== undefined,
  connection: (id) => shellConnections(db, id)[0],
  connectionFor: (address) => {
    const row = db.prepare("SELECT id, reported FROM connections WHERE address = ?").get(address);
    return row && { id: String(row.id), reported: Number(row.reported) };
  },
});

export const CONNECTION_DECIDERS: Record<string, Decider> = {
  // The engine's own report of the scopes actually held, never a client command.
  "connection.record"(state, { payload }, newId) {
    const { id, provider, address, state: status, scopes, connectedAt } = payload;
    const connectedBy = ConnectionPerson.idOf(payload.connectedBy);
    if (
      Object.keys(payload).length !== (id === undefined ? 6 : 7) ||
      (id === undefined ? !connectedBy : "connectedBy" in payload) ||
      (id !== undefined && typeof id !== "string") ||
      provider !== "google" ||
      !mailbox(address) ||
      (status !== "connected" && status !== "needs-reconnect" && status !== "disconnected") ||
      !Array.isArray(scopes) ||
      scopes.length > supportedScopes.size ||
      new Set(scopes).size !== scopes.length ||
      !scopes.every((scope) => supportedScopes.has(scope)) ||
      typeof connectedAt !== "number" ||
      !Number.isSafeInteger(connectedAt) ||
      connectedAt < 0
    )
      return { refused: "Invalid account." };
    const known = state.connectionFor(address);
    if (known?.id !== id || known?.reported !== payload.ifChange)
      return { refused: "The account does not match." };
    return {
      events: [
        {
          kind: "connection.recorded",
          payload: {
            id: known?.id ?? newId(),
            ...(connectedBy && { connectedBy }),
            provider,
            address: address.toLowerCase(),
            state: status,
            scopes: status === "disconnected" ? [] : [...scopes],
            connectedAt,
          },
        },
      ],
      effects: [],
    };
  },

  "grant.set"(state, { payload }) {
    const { connectionId, botId, capability, mode, reviewed } = payload;
    if (
      Object.keys(payload).length !== 5 ||
      typeof reviewed !== "number" ||
      !Number.isSafeInteger(reviewed) ||
      typeof connectionId !== "string" ||
      typeof botId !== "string" ||
      !isCapability(capability) ||
      (mode !== "off" && mode !== "allow" && mode !== "ask") ||
      (mode === "allow" && (capability === "send" || capability === "calendar-change"))
    )
      return { refused: "Invalid grant." };
    const account = state.connection(connectionId);
    const bot = state.bot(botId);
    if (
      !account ||
      !bot ||
      (mode !== "off" && (bot.status !== "ready" || bot.pending > 0 || state.botWorkWaiting(botId)))
    )
      return { refused: "The account or bot is unavailable." };
    if (
      mode !== "off" &&
      (account.state !== "connected" || !account.scopes.includes(required[capability]))
    )
      return { refused: "The account lacks this permission." };
    if (!state.grantCurrent(connectionId, botId, reviewed))
      return { refused: "The bot or account has changed." };
    // Even an explicit Off with no grant row supersedes earlier choices.
    return {
      events: [{ kind: "grant.changed", payload: { connectionId, botId, capability, mode } }],
      effects: [],
    };
  },
};

export const CONNECTION_PROJECTORS: Record<string, Projector> = {
  "connection.recorded"(db, { payload, sequence }) {
    const { id, provider, address, state, scopes, connectedAt, connectedBy } = payload as Omit<
      ShellConnection,
      "grants"
    > & { connectedBy?: string };
    const report = [state, JSON.stringify(scopes), connectedAt, sequence, sequence];
    if (connectedBy) {
      db.prepare(`INSERT INTO connections
        (id, provider, address, connected_by, state, scopes_json, connected_at, revision, reported)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, provider, address, connectedBy, ...report);
    } else {
      db.prepare(`UPDATE connections SET state = ?, scopes_json = ?, connected_at = ?, revision = ?, reported = ?
        WHERE id = ?`).run(...report, id);
    }
    const drop = db.prepare(
      "DELETE FROM connection_grants WHERE connection_id = ? AND capability = ?",
    );
    for (const [capability, scope] of Object.entries(required)) {
      if (state !== "connected" || !scopes.includes(scope)) drop.run(id, capability);
    }
  },

  "grant.changed"(db, { payload, sequence }) {
    const { connectionId, botId, capability, mode } = payload as {
      connectionId: string;
      botId: string;
      capability: ConnectionCapability;
      mode: "off" | "allow" | "ask";
    };
    db.prepare("UPDATE connections SET revision = ? WHERE id = ?").run(sequence, connectionId);
    if (mode === "off") {
      const drop = db.prepare(
        "DELETE FROM connection_grants WHERE connection_id = ? AND bot_id = ? AND capability = ?",
      );
      drop.run(connectionId, botId, capability);
      if (capability === "draft") drop.run(connectionId, botId, "send");
      return;
    }
    const insert =
      "INSERT INTO connection_grants (connection_id, bot_id, capability, mode) VALUES (?, ?, ?, ?)";
    if (capability === "send")
      db.prepare(`${insert} ON CONFLICT DO NOTHING`).run(connectionId, botId, "draft", "ask");
    db.prepare(
      `${insert} ON CONFLICT (connection_id, bot_id, capability) DO UPDATE SET mode = excluded.mode`,
    ).run(connectionId, botId, capability, mode);
  },
};
