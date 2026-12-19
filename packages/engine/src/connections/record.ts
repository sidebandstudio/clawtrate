import type { DatabaseSync } from "node:sqlite";
import type { Decider, Projector } from "../types.ts";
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

export interface ConnectionView {
  connection(id: string): ShellConnection | undefined;
  connectionIdFor(address: string): string | undefined;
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
  connection: (id) => shellConnections(db, id)[0],
  connectionIdFor: (address) =>
    db.prepare("SELECT id FROM connections WHERE address = ?").get(address)?.id as
      | string
      | undefined,
});

export const CONNECTION_DECIDERS: Record<string, Decider> = {
  // The engine's own report of the scopes actually held, never a client command.
  "connection.record"(state, { payload }) {
    const { id, provider, address, state: status, scopes, connectedAt } = payload;
    if (
      Object.keys(payload).length !== 6 ||
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      provider !== "google" ||
      typeof address !== "string" ||
      address.length > 254 ||
      !/^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u.test(address) ||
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
    const existing = state.connection(id);
    const known = state.connectionIdFor(address);
    if ((existing && existing.address !== address) || (known !== undefined && known !== id))
      return { refused: "The account does not match." };
    return {
      events: [
        {
          kind: "connection.recorded",
          payload: {
            id,
            provider,
            address,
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
    const { connectionId, botId, capability, mode } = payload;
    if (
      Object.keys(payload).length !== 4 ||
      typeof connectionId !== "string" ||
      typeof botId !== "string" ||
      !isCapability(capability) ||
      (mode !== "off" && mode !== "allow" && mode !== "ask") ||
      (mode === "allow" && (capability === "send" || capability === "calendar-change"))
    )
      return { refused: "Invalid grant." };
    const account = state.connection(connectionId);
    const bot = state.bot(botId);
    if (!account || !bot || (mode !== "off" && bot.status !== "ready"))
      return { refused: "The account or bot is unavailable." };
    if (
      mode !== "off" &&
      (account.state !== "connected" || !account.scopes.includes(required[capability]))
    )
      return { refused: "The account lacks this permission." };
    const current = account.grants.find((g) => g.botId === botId && g.capability === capability);
    if ((current?.mode ?? "off") === mode) return { events: [], effects: [] };
    return {
      events: [{ kind: "grant.changed", payload: { connectionId, botId, capability, mode } }],
      effects: [],
    };
  },
};

export const CONNECTION_PROJECTORS: Record<string, Projector> = {
  "connection.recorded"(db, { payload }) {
    const { id, provider, address, state, scopes, connectedAt } = payload as Omit<
      ShellConnection,
      "grants"
    >;
    db.prepare(`INSERT INTO connections (id, provider, address, state, scopes_json, connected_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
      state = excluded.state, scopes_json = excluded.scopes_json, connected_at = excluded.connected_at`).run(
      id,
      provider,
      address,
      state,
      JSON.stringify(scopes),
      connectedAt,
    );
    const drop = db.prepare(
      "DELETE FROM connection_grants WHERE connection_id = ? AND capability = ?",
    );
    for (const [capability, scope] of Object.entries(required)) {
      if (state !== "connected" || !scopes.includes(scope)) drop.run(id, capability);
    }
  },

  "grant.changed"(db, { payload }) {
    const { connectionId, botId, capability, mode } = payload as {
      connectionId: string;
      botId: string;
      capability: ConnectionCapability;
      mode: "off" | "allow" | "ask";
    };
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
