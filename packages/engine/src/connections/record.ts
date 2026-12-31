import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { folderHeld } from "../bots/folder-held.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { Decider, NewEvent, Payload, Projector, StateView } from "../types.ts";
import type {
  AgentRequest,
  ConnectionCapability,
  ConnectionGrant,
  ConnectionScope,
  GoogleGroup,
  MailSend,
  MailState,
  ShellConnection,
} from "../wire/frames.ts";
import {
  cantUseGoogle,
  googleReadAll,
  googleReadIn,
  googleReads,
  mayUseGoogleOn,
  type GoogleRead,
} from "./google-models.ts";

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

/** The sign-in group a capability's permission comes from. Calendar changes have no scope yet. */
const groupOf = (capability: ConnectionCapability): GoogleGroup =>
  capability === "calendar-read" || capability === "calendar-change" ? "calendar" : "mail";

/** Receipt identity survives event pruning. Keep no copy of a refused payload. */
export function connectionHash(kind: string, payload: Payload): string | null {
  if (kind !== "grant.set" && kind !== "grant.remove" && kind !== "connection.record") return null;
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

// Only simple mailbox addresses, with the apostrophe of an O'Brien: Google Workspace allows one.
// In particular, never accept a URL or its user information.
export function mailbox(address: unknown): address is string {
  if (typeof address !== "string" || address.length > 254) return false;
  const [local, domain, extra] = address.split("@");
  return (
    !!local &&
    local.length <= 64 &&
    /^[a-z0-9_'+-]+(?:\.[a-z0-9_'+-]+)*$/i.test(local) &&
    extra === undefined &&
    !!domain &&
    domain.includes(".") &&
    domain.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

/** Direct approval with the original owner's credential. Paired devices need a separate check. */
export const connectedAccounts = (scopes: readonly string[], deviceId: string | undefined) =>
  scopes.includes("owner") && deviceId === undefined;

/**
 * Why anyone else's Send for an email from `address` is refused: where it can be sent from, the
 * engine's computer by its name, `machine`, or by what it is when its name isn't known.
 */
export const mailNotYours = (address: string, machine: string | undefined) =>
  `Clawtrate on ${machine?.trim() || "this bot's computer"}, where ${address} was connected, can send this email.`;

/** An engine-issued reference for one person, independent of their role and devices. */
export class ConnectionPerson {
  readonly #id = randomUUID();

  static idOf(person: unknown): string | undefined {
    return typeof person === "object" && person !== null && #id in person ? person.#id : undefined;
  }
}

/** Reserve the keychain entry before publishing the first connected report. */
export class NewConnection extends ConnectionPerson {
  readonly connectionId = randomUUID();
  readonly localOwner: boolean;

  constructor(localOwner = false) {
    super();
    this.localOwner = localOwner;
  }
}

export const LOCAL_PERSON = "local_person";

/**
 * Created in the first transaction that needs it: a local sign-in, or the owner's first message.
 * The reference never enters an event.
 */
export function localPerson(db: DatabaseSync): string {
  const existing = readMeta(db, LOCAL_PERSON);
  if (existing) return existing;
  const id = randomUUID();
  writeMeta(db, LOCAL_PERSON, id);
  return id;
}

/** Why a bot may not use a capability on an account now, or "allow" when it may. */
export type GrantUse =
  | "allow"
  | "ask"
  | "off"
  | "stale"
  | "held"
  | "unconfirmed"
  | "disconnected"
  | "missing-scope";

export interface ConnectionView {
  connectedHere(connectionId: string): boolean;
  /**
   * The person who connected the account, when that is a person this engine knows: for now only
   * the original owner. Null for anyone else, and for no such account.
   */
  connector(connectionId: string): string | null;
  grantCurrent(connectionId: string, botId: string, reviewed: number): boolean;
  /**
   * Whether the owner reviewed the account as it is: no report or grant edit on it since
   * `reviewed`, and `reviewed` no later than the record. Other tasks' events change nothing.
   */
  connectionCurrent(connectionId: string, reviewed: number): boolean;
  /**
   * Read at the moment of use. A sign-in alone is never a grant. With no grant it is "off" and says
   * nothing of the account; `began`, for a call that began under one, says what became of the
   * account, as its grants go with it.
   */
  grantUse(
    connectionId: string,
    botId: string,
    capability: ConnectionCapability,
    began?: boolean,
  ): GrantUse;
  /**
   * Which grant this is: the sequence that set it, or null with none. A grant turned off and on
   * again, or set again after the account was reconnected, is another grant.
   */
  grantSince(connectionId: string, botId: string, capability: ConnectionCapability): number | null;
  /** What the bot has read of a Google account, kept for good (`google-models.ts`). */
  googleReads(botId: string): GoogleRead[];
  /** What was read of one in the chat or for the routine `id`, or came into it from such a chat. */
  googleReadIn(id: string): GoogleRead[];
  /** Every chat and routine with that mark. */
  googleReadAll(): string[];
  /** Whether the bot has access to an account now: a grant that isn't Off, and still applies. */
  googleAccessOn(botId: string): boolean;
  connection(id: string): ShellConnection | undefined;
  connections(): ShellConnection[];
  /** Every bot's Send that is not Off, on every account. */
  sendGrants(): { connectionId: string; botId: string }[];
  connectionReport(id: string): number | undefined;
  connectionBySubject(key: string): { id: string; reported: number } | undefined;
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
      ...(row.scope_loss_json !== "[]" && { scopeLoss: JSON.parse(String(row.scope_loss_json)) }),
      connectedAt: Number(row.connected_at),
      // Said either way: the wire format of an engine from before this didn't carry confirmation.
      confirmed: row.subject_key !== null,
      ...(row.revoke_pending === 1 && { revokePending: true as const }),
      grants: [],
    });
  }
  if (accounts.size === 0) return [];
  if (db.prepare("SELECT 1 FROM people WHERE removed_at IS NULL LIMIT 1").get())
    for (const account of accounts.values()) account.readsAsk = true;
  const filter = id === undefined ? "" : " WHERE g.connection_id = ?";
  // As `grantUse` judges it: a grant set before the bot's last relevant change no longer applies.
  for (const row of db
    .prepare(`SELECT g.connection_id, g.bot_id, g.capability, g.mode,
    (b.id IS NULL OR g.since < MAX(b.bot_sequence, b.grant_since)) AS stale
    FROM connection_grants g LEFT JOIN bots b ON b.id = g.bot_id${filter}
    ORDER BY g.connection_id, g.bot_id, g.capability`)
    .all(...ids)) {
    accounts.get(String(row.connection_id))?.grants.push({
      botId: String(row.bot_id),
      capability: row.capability as ConnectionCapability,
      mode: row.mode as ConnectionGrant["mode"],
      ...(row.stale === 1 && { stale: true as const }),
    });
  }
  // As `grantUse` answers `held`.
  for (const account of accounts.values()) {
    const held = [...new Set(account.grants.map(({ botId }) => botId))].filter(
      (botId) => folderHeld(db, botId) !== undefined,
    );
    if (held.length > 0) account.heldBots = held;
  }
  return [...accounts.values()];
}

export const connectionView = (db: DatabaseSync): ConnectionView => ({
  connectedHere: (id) =>
    db
      .prepare(`SELECT 1 FROM connections WHERE id = ? AND subject_key IS NOT NULL
      AND connected_by = (SELECT value FROM meta WHERE key = ?)`)
      .get(id, LOCAL_PERSON) !== undefined,
  connector: (id) => {
    const row = db
      .prepare(`SELECT connected_by FROM connections WHERE id = ?
      AND connected_by = (SELECT value FROM meta WHERE key = ?)`)
      .get(id, LOCAL_PERSON);
    return typeof row?.connected_by === "string" ? row.connected_by : null;
  },
  // Unrelated task events can advance the shell without invalidating the owner's choice.
  grantCurrent: (connectionId, botId, reviewed) =>
    db
      .prepare(`SELECT 1 FROM connections c, bots b
      WHERE c.id = ? AND b.id = ? AND ? BETWEEN MAX(c.revision, b.bot_sequence, b.grant_since)
      AND (SELECT seq FROM sqlite_sequence WHERE name = 'events')`)
      .get(connectionId, botId, reviewed) !== undefined,
  connectionCurrent: (connectionId, reviewed) =>
    db
      .prepare(`SELECT 1 FROM connections WHERE id = ?
      AND ? BETWEEN revision AND (SELECT seq FROM sqlite_sequence WHERE name = 'events')`)
      .get(connectionId, reviewed) !== undefined,
  // The bot's half of the owner's window: a grant set before the bot's last relevant change is
  // stale. The account's revision moves with every grant edit on it, so it cannot judge one grant.
  grantUse: (connectionId, botId, capability, began = false) => {
    const grant = db
      .prepare(`SELECT g.mode, g.since >= MAX(b.bot_sequence, b.grant_since) AS current
      FROM connection_grants g JOIN bots b ON b.id = g.bot_id
      WHERE g.connection_id = ? AND g.bot_id = ? AND g.capability = ?`)
      .get(connectionId, botId, capability);
    if (!grant && !began) return "off";
    const account = db
      .prepare("SELECT state, scopes_json, subject_key FROM connections WHERE id = ?")
      .get(connectionId);
    if (!account || account.state !== "connected") return "disconnected";
    if (account.subject_key === null) return "unconfirmed";
    const scopes = JSON.parse(String(account.scopes_json)) as ConnectionScope[];
    if (!scopes.includes(required[capability])) return "missing-scope";
    if (!grant) return "off";
    if (grant.current !== 1) return "stale";
    // Kept, and no use, while the bot's folder can't be told to be its own.
    if (folderHeld(db, botId) !== undefined) return "held";
    return grant.mode === "allow" ? "allow" : "ask";
  },
  grantSince: (connectionId, botId, capability) => {
    const row = db
      .prepare(
        "SELECT since FROM connection_grants WHERE connection_id = ? AND bot_id = ? AND capability = ?",
      )
      .get(connectionId, botId, capability);
    return row ? Number(row.since) : null;
  },
  googleReads: (botId) => googleReads(db, botId),
  googleReadIn: (taskId) => googleReadIn(db, taskId),
  googleReadAll: () => googleReadAll(db),
  googleAccessOn: (botId) =>
    db
      .prepare(`SELECT 1 FROM connection_grants g JOIN bots b ON b.id = g.bot_id
      WHERE b.id = ? AND g.since >= MAX(b.bot_sequence, b.grant_since) LIMIT 1`)
      .get(botId) !== undefined,
  connection: (id) => shellConnections(db, id)[0],
  connections: () => shellConnections(db),
  sendGrants: () =>
    db
      .prepare(`SELECT connection_id, bot_id FROM connection_grants WHERE capability = 'send'
      ORDER BY connection_id, bot_id`)
      .all()
      .map((row) => ({ connectionId: String(row.connection_id), botId: String(row.bot_id) })),
  connectionReport: (id) => {
    const row = db.prepare("SELECT reported FROM connections WHERE id = ?").get(id);
    return row && Number(row.reported);
  },
  connectionBySubject: (key) => {
    const row = db.prepare("SELECT id, reported FROM connections WHERE subject_key = ?").get(key);
    return row && { id: String(row.id), reported: Number(row.reported) };
  },
  connectionFor: (address) => {
    const row = db.prepare("SELECT id, reported FROM connections WHERE address = ?").get(address);
    return row && { id: String(row.id), reported: Number(row.reported) };
  },
});

/** Called in the same transaction after projection. The subject key stays out of the event. */
export function bindConnectionSubject(db: DatabaseSync, payload: Payload) {
  if (payload.connectedBy instanceof NewConnection && typeof payload.subjectKey === "string") {
    db.prepare("UPDATE connections SET subject_key = ? WHERE id = ?").run(
      payload.subjectKey,
      payload.connectedBy.connectionId,
    );
  }
}

const unavailable = { refused: "group-unavailable", refusedKind: "group-unavailable" } as const;

/** What an email's state may become from each state. Every other change is refused. */
const MAIL_NEXT: Readonly<Partial<Record<MailState, readonly MailState[]>>> = {
  waiting: ["sending", "voided", "declined", "refused"],
  // Approved: checked once more before it goes, then Gmail's answer.
  sending: ["sent", "not-sent", "unconfirmed", "voided", "refused"],
};

/**
 * The event that records what became of an email: its request, with the email's new state.
 * `signInEnded`: it was refused as its account needs to sign in again.
 */
export function mailChanged(
  request: AgentRequest,
  mail: MailSend,
  next: MailState,
  at: number,
  signInEnded = false,
) {
  return {
    kind: "request.changed",
    taskId: request.taskId,
    payload: {
      turnId: request.turnId,
      requestId: request.id,
      kind: request.kind,
      prompt: request.prompt,
      options: request.options,
      // Still open while nobody answered: the card closes with this, its answer kept.
      status: request.status === "open" ? "dismissed" : "answered",
      action: {
        ...request.action,
        mail: {
          ...mail,
          state: next,
          ...(next === "sent" && { sentAt: at }),
          ...(signInEnded && { signInEnded: true as const }),
        },
      },
    },
  };
}

/**
 * Each email the bot has waiting on the account ends refused as its permission to send goes: no
 * Send is taken from here, whatever is granted later. One already approved is left to its own last
 * check, and one already with Gmail to Gmail's answer.
 */
function closedMail(state: StateView, connectionId: string, botId: string, at: number): NewEvent[] {
  return state
    .waitingMail(connectionId)
    .filter((request) => state.task(request.taskId)?.botId === botId)
    .map((request) => mailChanged(request, request.action!.mail!, "refused", at));
}

/** The event that closes the card of a draft whose bot lost its access to save one, unanswered. */
export function draftAccessEnded(request: AgentRequest): NewEvent {
  const { id: requestId, taskId, turnId, kind, prompt, options, action } = request;
  return {
    kind: "request.changed",
    taskId,
    payload: {
      ...{ turnId, requestId, kind, prompt, options, status: "dismissed" },
      action: { ...action, accessEnded: true },
    },
  };
}

export const CONNECTION_DECIDERS: Record<string, Decider> = {
  // Keep a refusal receipt even when sign-in stopped before there was an account.
  "connection.unavailable": () => unavailable,

  // The engine's own report of the scopes actually held, never a client command.
  "connection.record"(state, { payload, at }, newId) {
    const { id, provider, address, state: status, scopes, connectedAt } = payload;
    const connectedBy = ConnectionPerson.idOf(payload.connectedBy);
    const loss = "scopeLoss" in payload ? payload.scopeLoss : [];
    const { subjectKey, revokePending, closes = [] } = payload;
    const extra =
      ("scopeLoss" in payload ? 1 : 0) +
      (subjectKey === undefined ? 0 : 1) +
      ("revokePending" in payload ? 1 : 0) +
      ("closes" in payload ? 1 : 0);
    if (
      // A pending revocation is recorded only as the account stops: needing a reconnect. The emails
      // still waiting on an account that needs one close in the same transaction.
      ("revokePending" in payload &&
        (revokePending !== true || status !== "needs-reconnect" || id === undefined)) ||
      ("closes" in payload && (status !== "needs-reconnect" || id === undefined)) ||
      // The engine supplies the whole set of waiting cards. Its size must never block removal.
      !Array.isArray(closes) ||
      closes.some(
        (item) =>
          !item ||
          Object.keys(item).length !== 2 ||
          typeof item.turnId !== "string" ||
          typeof item.requestId !== "string",
      ) ||
      Object.keys(payload).length !== (id === undefined ? 6 : 7) + extra ||
      (subjectKey !== undefined &&
        (typeof subjectKey !== "string" || !/^[a-f0-9]{64}$/.test(subjectKey))) ||
      (id === undefined ? !connectedBy : "connectedBy" in payload) ||
      (id !== undefined && typeof id !== "string") ||
      provider !== "google" ||
      !mailbox(address) ||
      (status !== "connected" && status !== "needs-reconnect" && status !== "disconnected") ||
      !Array.isArray(scopes) ||
      scopes.length > supportedScopes.size ||
      new Set(scopes).size !== scopes.length ||
      !scopes.every((scope) => supportedScopes.has(scope)) ||
      !Array.isArray(loss) ||
      loss.length > supportedScopes.size ||
      loss.some(
        (item) =>
          !item ||
          Object.keys(item).length !== 2 ||
          !supportedScopes.has(item.scope) ||
          scopes.includes(item.scope) ||
          (item.reason !== "not-granted" && item.reason !== "removed"),
      ) ||
      new Set(loss.map((item) => item.scope)).size !== loss.length ||
      typeof connectedAt !== "number" ||
      !Number.isSafeInteger(connectedAt) ||
      connectedAt < 0
    )
      return { refused: "Invalid account." };
    // Address uniqueness prevents a collision. Only the signed subject authorizes a rename.
    const occupied = state.connectionFor(address);
    if (occupied && occupied.id !== id) return { refused: "account-mismatch" };
    if (subjectKey !== undefined) {
      const known = state.connectionBySubject(subjectKey);
      if (known?.id !== id || (id === undefined && !(payload.connectedBy instanceof NewConnection)))
        return { refused: "account-mismatch" };
    } else if (id !== undefined && state.connection(id)?.address !== address.toLowerCase()) {
      return { refused: "The account does not match." };
    }
    if ((id === undefined ? undefined : state.connectionReport(id)) !== payload.ifChange)
      return { refused: "The account does not match." };
    // Each email still waiting on the account ends refused with it: no Send is taken from here.
    const closed = (closes as { turnId: string; requestId: string }[]).flatMap(
      ({ turnId, requestId }) => {
        const request = state.request(turnId, requestId);
        const mail = request?.action?.mail;
        return request?.status === "open" && mail?.state === "waiting"
          ? [mailChanged(request, mail, "refused", at, revokePending !== true)]
          : [];
      },
    );
    // Google can keep the account connected for reading but take away sending.
    // Close its waiting cards together with the grants that lose their scope.
    if (id !== undefined && status === "connected" && !scopes.includes(required.send)) {
      for (const request of state.waitingMail(id))
        closed.push(mailChanged(request, request.action!.mail!, "refused", at));
    }
    return {
      events: [
        {
          kind: "connection.recorded",
          payload: {
            id:
              id ??
              (payload.connectedBy instanceof NewConnection
                ? payload.connectedBy.connectionId
                : newId()),
            ...(loss.length && { scopeLoss: loss.map(({ scope, reason }) => ({ scope, reason })) }),
            ...(payload.connectedBy instanceof NewConnection &&
            payload.connectedBy.localOwner &&
            subjectKey !== undefined
              ? { connectedHere: true }
              : connectedBy && { connectedBy }),
            provider,
            address: address.toLowerCase(),
            state: status,
            scopes: status === "disconnected" ? [] : [...scopes],
            connectedAt,
            ...(revokePending === true && { revokePending: true }),
          },
        },
        ...closed,
      ],
      effects: [],
    };
  },

  /**
   * The engine's own record of what became of an email a bot asked to send; never a client's
   * command. `sent` needs Gmail's receipt, the sent message's id, which the record does not keep.
   * Only `refused` may say that the account's sign-in ended.
   */
  "mail.state"(state, { payload, at }) {
    const { turnId, requestId, state: next, receipt, signInEnded } = payload;
    const request =
      typeof turnId === "string" && typeof requestId === "string"
        ? state.request(turnId, requestId)
        : undefined;
    const mail = request?.action?.mail;
    if (
      !request ||
      !mail ||
      !(MAIL_NEXT[mail.state] ?? []).includes(next as MailState) ||
      (next === "sent") !== (typeof receipt === "string" && receipt !== "") ||
      (signInEnded !== undefined && (signInEnded !== true || next !== "refused"))
    )
      return { refused: "That email can't change that way." };
    const changed = mailChanged(request, mail, next as MailState, at, signInEnded === true);
    return { events: [changed], effects: [] };
  },

  /**
   * The engine's own mark that a draft's request goes to Gmail now, or of what Gmail said to it;
   * never a client's command. Its receipt alone keeps it, under the id the tool gave it.
   */
  "draft.state"(_state, { payload }) {
    const { state } = payload;
    if (state !== "saving" && state !== "saved" && state !== "refused")
      return { refused: "A draft has no such state." };
    return { events: [], effects: [], made: [state] };
  },

  /**
   * At start, before any app is let in: an email the record holds as sending had its call end with
   * the process before Gmail's answer was recorded. It may have gone, so it is never sent again:
   * it ends as not confirmed. A card still waiting lost its call with the process, so nothing is
   * left to send it: it closes unanswered, as when its call ends, and takes no Send. In the same
   * commit the access log's entries follow their cards (`settleSends`).
   */
  "mail.restarted"(state, { at }) {
    const events = state.sendingMail().map((request) => {
      const mail = request.action!.mail!;
      return mailChanged(request, mail, "unconfirmed", at);
    });
    for (const request of state.unansweredMail())
      events.push(mailChanged(request, request.action!.mail!, "waiting", at));
    return { events, effects: [] };
  },

  // The engine's own, never a client's command: a device marked as the owner's own turns Send off
  // for every bot on every account, closing the emails that wait, in the transaction that marks it
  // (`EngineRecord.markDevice`). One no longer marked changes no grant.
  "device.mark"(state, { payload, at }) {
    const { deviceId, ownerDevice } = payload;
    if (
      Object.keys(payload).length !== 2 ||
      typeof deviceId !== "string" ||
      typeof ownerDevice !== "boolean"
    )
      return { refused: "Invalid mark." };
    if (!ownerDevice) return { events: [], effects: [] };
    return {
      events: state.sendGrants().flatMap(({ connectionId, botId }) => [
        {
          kind: "grant.changed",
          payload: { connectionId, botId, capability: "send", mode: "off" },
        },
        ...closedMail(state, connectionId, botId, at),
      ]),
      effects: [],
    };
  },

  "grant.set"(state, { payload, at }) {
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
    if (mode !== "off" && account.state !== "connected")
      return { refused: "The account lacks this permission." };
    if (mode !== "off" && !account.scopes.includes(required[capability])) return unavailable;
    if (!state.grantCurrent(connectionId, botId, reviewed))
      return { refused: "The bot or account has changed." };
    if (mode !== "off" && !mayUseGoogleOn(state, bot)) return { refused: cantUseGoogle(bot) };
    // Draft's Off turns Send off with it.
    const stopsSend = mode === "off" && (capability === "send" || capability === "draft");
    // Even an explicit Off with no grant row supersedes earlier choices.
    return {
      events: [
        { kind: "grant.changed", payload: { connectionId, botId, capability, mode } },
        ...(stopsSend ? closedMail(state, connectionId, botId, at) : []),
      ],
      effects: [],
    };
  },

  // Remove: every grant the bot holds on the account, whatever its value, in one command that
  // names no rows. Each goes as an Off, and the answer is what was taken away, by capability.
  "grant.remove"(state, { payload, at }) {
    const { connectionId, botId, reviewed } = payload;
    if (
      Object.keys(payload).length !== 3 ||
      typeof reviewed !== "number" ||
      !Number.isSafeInteger(reviewed) ||
      typeof connectionId !== "string" ||
      typeof botId !== "string"
    )
      return { refused: "Invalid grant." };
    const account = state.connection(connectionId);
    if (!account || !state.bot(botId)) return { refused: "The account or bot is unavailable." };
    if (!state.grantCurrent(connectionId, botId, reviewed))
      return { refused: "The bot or account has changed." };
    const held = account.grants
      .filter((grant) => grant.botId === botId)
      .map((grant) => grant.capability);
    // As with an explicit Off, one that finds nothing supersedes earlier choices too.
    const off: ConnectionCapability[] = held.length > 0 ? held : ["draft"];
    return {
      events: [
        ...off.map((capability) => ({
          kind: "grant.changed",
          payload: { connectionId, botId, capability, mode: "off" },
        })),
        ...closedMail(state, connectionId, botId, at),
      ],
      effects: [],
      made: held,
    };
  },
};

/**
 * `grant.set` as an engine runs it, with the groups its build offers for sign-in. Off always goes.
 * A new grant also needs its group offered now, whatever scopes the account still holds from an
 * earlier build, a confirmed identity, and no disconnect under way (`stopping`).
 */
export function grantSet(
  groups: readonly GoogleGroup[],
  stopping: (connectionId: string) => boolean,
): Decider {
  const decide = CONNECTION_DECIDERS["grant.set"]!;
  return (state, command, newId) => {
    const decision = decide(state, command, newId);
    const { connectionId, capability, mode } = command.payload;
    if ("refused" in decision || mode === "off") return decision;
    if (!groups.includes(groupOf(capability as ConnectionCapability))) return unavailable;
    const id = connectionId as string;
    if (state.connection(id)?.confirmed !== true || stopping(id))
      return { refused: "The account lacks this permission." };
    return decision;
  };
}

export const CONNECTION_PROJECTORS: Record<string, Projector> = {
  "connection.recorded"(db, { payload, sequence }) {
    const { id, provider, address, state, scopes, connectedAt, connectedBy } = payload as Omit<
      ShellConnection,
      "grants"
    > & { connectedBy?: string };
    const report = [
      state,
      JSON.stringify(scopes),
      JSON.stringify(payload.scopeLoss ?? []),
      connectedAt,
      sequence,
      sequence,
    ];
    const person = payload.connectedHere === true ? localPerson(db) : connectedBy;
    if (person) {
      db.prepare(`INSERT INTO connections
        (id, provider, address, connected_by, state, scopes_json, scope_loss_json, connected_at, revision, reported)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, provider, address, person, ...report);
    } else {
      // Every later report ends a pending revocation: a disconnect done or a new sign-in.
      db.prepare(`UPDATE connections SET address = ?, state = ?, scopes_json = ?, scope_loss_json = ?, connected_at = ?, revision = ?, reported = ?, revoke_pending = ?
        WHERE id = ?`).run(address, ...report, payload.revokePending === true ? 1 : 0, id);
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
      "INSERT INTO connection_grants (connection_id, bot_id, capability, mode, since) VALUES (?, ?, ?, ?, ?)";
    if (capability === "send")
      db.prepare(`${insert} ON CONFLICT DO NOTHING`).run(
        connectionId,
        botId,
        "draft",
        "ask",
        sequence,
      );
    db.prepare(
      `${insert} ON CONFLICT (connection_id, bot_id, capability) DO UPDATE SET mode = excluded.mode, since = excluded.since`,
    ).run(connectionId, botId, capability, mode, sequence);
  },
};
