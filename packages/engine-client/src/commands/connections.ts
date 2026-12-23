// The owner's choices on a Google account: a bot's abilities set to Allow or Off, its sending set to
// Ask or Off, all of a bot's access removed, and the account's recent attempts. Each is held to the
// connection the window drew them on.
import {
  GOOGLE_ABILITIES,
  randomId,
  type GoogleAbility,
  type GoogleActivity,
  type GoogleSendActivity,
  type HelloStamp,
} from "@clawtrate/core";
import type {
  ConnectionAccess,
  ConnectionCapability,
  DeviceSummary,
  UnknownAccess,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { monotonic } from "../clock.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldToHello } from "./bots.ts";

/** Pages of 100 read at most: the engine keeps 1,000 attempts across its accounts. */
const MAX_PAGES = 10;

/** The account as the owner's state has it now, on the connection the window drew. */
/**
 * Said when the account a window drew is no longer in the owner's list, which shows only some:
 * nothing is sent, and the account may well still be connected.
 */
export const ACCOUNT_GONE = "Nothing changed. That account isn't shown here anymore.";

/** The owner's accounts, on the connection the window drew. */
function ownAccounts(client: EngineClient, stamp: HelloStamp) {
  heldToHello(client, stamp);
  const { connections } = client.state;
  if (!client.state.connection.scopes.includes("owner") || !connections) throw new NotAvailable();
  return connections.accounts;
}

function ownAccount(client: EngineClient, stamp: HelloStamp, connectionId: string) {
  const account = ownAccounts(client, stamp).find((each) => each.id === connectionId);
  if (!account) throw new Error(ACCOUNT_GONE);
  return account;
}

const isAbility = (value: string): value is GoogleAbility =>
  (GOOGLE_ABILITIES as readonly string[]).includes(value);
const isSend = (value: string): value is "send" => value === "send";

/**
 * The account, on the connection the window drew, whose own shell said its grants are known: a
 * grant write goes only there. A new connection has no accounts before its first shell.
 */
function grantsKnownOn(client: EngineClient, stamp: HelloStamp, connectionId: string) {
  const account = ownAccount(client, stamp, connectionId);
  if (!account.grantsKnown) throw new NotAvailable();
  return account;
}

/** How long one press may take in all: each step's answer, and the shell that shows it. */
const PRESS_MS = 30_000;

type WriteGrant = (
  kind: string,
  payload: Parameters<EngineClient["commandOnce"]>[1],
) => ReturnType<EngineClient["commandOnce"]>;

/**
 * One press's grant writes, each sent once under its own id: never sent again, here or on a later
 * connection. A drop before its answer ends it unknown, and nothing goes for it on the next
 * socket. So does `PRESS_MS`: what waits then is let go, and no further step is sent.
 */
async function pressed<T>(
  { client, clock }: Viewer,
  press: (writeGrant: WriteGrant) => Promise<T>,
): Promise<T> {
  const elapsed = () => clock.elapsed?.() ?? monotonic();
  const deadline = elapsed() + PRESS_MS;
  const over = new AbortController();
  const cancel = clock.after(PRESS_MS, () => over.abort());
  try {
    const result = await press((kind, payload) => {
      // After a stall an answer can be read before the timer that was due first.
      if (elapsed() >= deadline) over.abort();
      return client.commandOnce(kind, payload, `grant:${randomId()}`, over.signal);
    });
    // The last answer can beat a delayed timer too. Only the record may change what is shown.
    if (over.signal.aborted || elapsed() >= deadline) throw new OutcomeUnknownError();
    return result;
  } finally {
    cancel();
  }
}

/**
 * The account's attempts since `since` on what `takes` accepts, newest first. With no account, those
 * on one that isn't connected.
 */
async function attempts<A extends string>(
  { stamp, connectionId, since }: { stamp: HelloStamp; connectionId: string | null; since: number },
  { client, signal }: Viewer,
  takes: (capability: string) => capability is A,
) {
  // An engine from before refuses the read: it isn't asked.
  if (connectionId === null && !client.state.connection.unknownAccounts) throw new NotAvailable();
  type Found = Omit<GoogleActivity, "ability"> &
    Pick<GoogleSendActivity, "unconfirmed" | "pressedBy"> & { ability: A };
  const found: Found[] = [];
  /** Each entry that is a device's press, with that device's id. */
  const presses: [Found, string][] = [];
  const held = () =>
    connectionId === null ? ownAccounts(client, stamp) : ownAccount(client, stamp, connectionId);
  let before: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    held();
    const answer = (await client.read("connection.log", {
      ...(connectionId !== null && { connectionId }),
      ...(before !== undefined && { before }),
    })) as { entries: (ConnectionAccess | UnknownAccess)[]; before?: number };
    if (signal.aborted) break;
    held();
    for (const entry of answer.entries) {
      // A device's line names no bot.
      if (entry.at < since || !("botId" in entry) || !takes(entry.capability)) continue;
      const { id, at, botId, botSequence, capability, outcome } = entry;
      // A name only for the bot that tried: a later bot can take its id.
      const bot = client.bot(botId);
      const botName = bot && bot.botSequence === botSequence ? bot.name : null;
      const row: Found = { id, at, botId, botName, ability: capability, outcome };
      if ("unconfirmed" in entry && entry.unconfirmed) row.unconfirmed = true;
      const pressedBy = "pressedBy" in entry ? entry.pressedBy : undefined;
      if (pressedBy === "owner") row.pressedBy = "owner";
      else if (pressedBy !== undefined) presses.push([row, pressedBy]);
      found.push(row);
    }
    const last = answer.entries.at(-1);
    if (answer.before === undefined || last === undefined || last.at < since) break;
    before = answer.before;
  }
  // The log keeps a device's id alone: its name is the one it has now.
  if (presses.length > 0 && !signal.aborted) {
    const devices = (await client.read("devices.list", {})) as DeviceSummary[];
    held();
    for (const [row, id] of presses)
      row.pressedBy = { device: devices.find((each) => each.id === id)?.name ?? null };
  }
  return found;
}

export const CONNECTION_COMMANDS = {
  async setGoogleAccess({ stamp, connectionId, botId, abilities, mode, reviewed }, viewer) {
    const { client } = viewer;
    // Never Ask and never sending, whatever a caller passes: those are `setGoogleSend`'s.
    if ((mode !== "off" && mode !== "allow") || !abilities.every(isAbility))
      throw new NotAvailable();
    const account = grantsKnownOn(client, stamp, connectionId);
    // Only a confirmed, connected account offers access, and only what its sign-in holds.
    if (
      mode === "allow" &&
      (!account.confirmed ||
        account.state !== "connected" ||
        !abilities.every((each) => account.offered.includes(each)))
    )
      throw new NotAvailable();
    // The first change is held to what the owner saw; each next one to the change before it. Each
    // is checked again on its own connection first: one cut off, or a connection gone, ends the rest.
    await pressed(viewer, async (writeGrant) => {
      let seen = reviewed;
      for (const capability of abilities) {
        grantsKnownOn(client, stamp, connectionId);
        const { sequence } = await writeGrant("grant.set", {
          connectionId,
          botId,
          capability,
          mode,
          reviewed: seen,
        });
        seen = sequence;
      }
    });
  },
  async setGoogleSend({ stamp, connectionId, botId, mode, reviewed }, viewer) {
    const { client } = viewer;
    if (mode !== "off" && mode !== "ask") throw new NotAvailable();
    const account = grantsKnownOn(client, stamp, connectionId);
    // Off always goes. Ask needs a bot listed now, the engine to offer Gmail on this connection, and
    // a confirmed, connected account whose sign-in holds the permission a draft and an email share.
    if (
      mode === "ask" &&
      (client.bot(botId) === undefined ||
        client.state.connection.google?.groups.includes("mail") !== true ||
        !account.confirmed ||
        account.state !== "connected" ||
        !account.offered.includes("draft"))
    )
      throw new NotAvailable();
    await pressed(viewer, (writeGrant) =>
      writeGrant("grant.set", { connectionId, botId, capability: "send", mode, reviewed }),
    );
  },
  async removeGoogleAccess({ stamp, connectionId, botId, reviewed }, viewer) {
    // It only takes away, so it goes whatever the account's state or the groups offered now. The
    // engine refuses it when the bot or the account changed since `reviewed`.
    grantsKnownOn(viewer.client, stamp, connectionId);
    const { made } = await pressed(viewer, (writeGrant) =>
      writeGrant("grant.remove", { connectionId, botId, reviewed }),
    );
    return made as ConnectionCapability[];
  },
  readGoogleActivity: (command, viewer): Promise<GoogleActivity[]> =>
    attempts(command, viewer, isAbility),
  readGoogleSendActivity: (command, viewer): Promise<GoogleSendActivity[]> =>
    attempts(command, viewer, isSend),
} satisfies Handlers;
