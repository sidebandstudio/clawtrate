import {
  createHash,
  generateKeyPair,
  privateDecrypt,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import { promisify } from "node:util";
import type { Caller } from "../devices/devices.ts";
import type { EngineRecord } from "../record.ts";
import type { DirectCall } from "../server.ts";
import type { Payload } from "../types.ts";
import {
  googleGroup,
  googleScopes,
  isGoogleGroup,
  isGoogleScope,
  type GoogleGroup,
  type GoogleScope,
  type RequestAction,
  type ShellConnection,
} from "../wire/frames.ts";
import { googleProvider, NothingGranted, Revoked, validToken, type GoogleToken } from "./google.ts";
import { googleApi, type GoogleApi } from "./google-api.ts";
import { IdentityUnavailable } from "./identity.ts";
import type { ConnectionKeychain } from "./keychain.ts";
import { NewConnection } from "./record.ts";

export interface GoogleOptions {
  clientId: string;
  /** What Google calls the desktop client's secret: in every copy of the app, for Google alone. */
  clientSecret: string;
  groups: readonly GoogleGroup[];
  keychain: ConnectionKeychain<GoogleToken>;
  /** Only an engine started by a check supplies its local provider. */
  testOrigin?: string;
}

type Account = ShellConnection & { reported: number };

/** The groups a new sign-in or grant may use: none without a client id and a keychain. */
export function offeredGroups(options?: GoogleOptions): GoogleGroup[] {
  return options?.keychain && options.clientId.trim() ? options.groups.filter(isGoogleGroup) : [];
}

/** What a bot's tools use of a connected account. Only present while sign-in is configured. */
export interface GoogleUse {
  readonly groups: readonly GoogleGroup[];
  readonly api: GoogleApi;
  /** A current access token for the account, refreshed as `connection.refresh` does; else throws. */
  access(connectionId: string, signal: AbortSignal): Promise<string>;
  /** After Google refuses a current token: renews it, so a revoked account needs reconnecting. */
  /**
   * Renews when Google refused `refused`, the token a request used, while it is still the one held:
   * a newer sign-in since is never refreshed or invalidated for an older request's refusal.
   */
  recheck(connectionId: string, signal: AbortSignal, refused: string): Promise<void>;
  /** The owner chose to disconnect it: unusable from that moment, before Google has answered. */
  stopping(connectionId: string): boolean;
}

/** The keychain could not be read: nothing reached Google. */
export class KeychainUnavailable extends Error {}
type Attempt = {
  id: string;
  socket: AbortSignal;
  localOwner: boolean;
  cancel: AbortController;
  verifier: string;
  nonce: string;
  redirect: string;
  scopes: GoogleScope[];
  adding: boolean;
  account?: Account;
  privateKey?: KeyObject;
};

const keys = promisify(generateKeyPair);
const unavailable = "Connections cannot sign in yet.";
const failed = "The account could not be updated.";
const finishing = "Clawtrate is still finishing another account change. Try again in a moment.";

/** `work`'s answer, unless `signal` stops this caller first: `work` itself goes on for others. */
function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
const stale = "The account has changed.";
const removalOnly = "This account can only be disconnected.";
const inFlight = "This account is being disconnected. Try again once that ends.";

/** The socket's signal is also its identity. Only one live browser return can be spent. */
export function googleAccounts(
  record: EngineRecord,
  options?: GoogleOptions,
  /** Does what clears up after the last start, now unless the engine waits with it (`copied.ts`). */
  later: (work: () => void) => void = (work) => work(),
) {
  const clientId = options?.clientId.trim() ?? "";
  const allowed = options?.groups.filter(isGoogleGroup) ?? [];
  const store = options?.keychain;
  const provider = googleProvider(clientId, options?.clientSecret ?? "", options?.testOrigin);
  const closing = new AbortController();
  let pending: Attempt | undefined;
  let busy: Promise<unknown> | undefined;
  // Whether the change running signs in or renews, rather than ends an account's access.
  let signing = false;

  function account(id: unknown): Account {
    if (typeof id !== "string") throw new Error();
    return record.view((state) => {
      const row = state.connection(id);
      if (!row) throw new Error();
      return { ...row, reported: state.connectionReport(row.id)! };
    });
  }

  /** The email cards open on the account now, each still waiting for the person. */
  const waitingMail = (id: string) => record.view((state) => state.waitingMail(id));

  /**
   * Records the account as it is now. One that needs to sign in again, whoever ended its sign-in,
   * closes each email still waiting on it in the same transaction. Their calls are told once it is
   * kept.
   */
  function report(
    previous: Account | undefined,
    data: Pick<ShellConnection, "address" | "scopes" | "state" | "connectedAt" | "scopeLoss">,
    created?: NewConnection,
    subjectKey?: string,
    more: Payload = {},
  ) {
    const waiting = previous && data.state === "needs-reconnect" ? waitingMail(previous.id) : [];
    const { receipt } = record.commit({
      id: randomUUID(),
      kind: "connection.record",
      at: Date.now(),
      payload: {
        provider: "google",
        ...(subjectKey && { subjectKey }),
        address: data.address,
        state: data.state,
        connectedAt: data.connectedAt,
        scopes: data.scopes,
        ...(data.scopeLoss?.length && { scopeLoss: data.scopeLoss }),
        ...(previous ? { id: previous.id, ifChange: previous.reported } : { connectedBy: created }),
        ...(waiting.length && {
          closes: waiting.map(({ turnId, id }) => ({ turnId, requestId: id })),
        }),
        ...more,
      },
    });
    if (receipt.status !== "accepted") throw new Error();
  }

  // Accounts whose revocation or removal is under way. The record already stops their use; this
  // also refuses a new sign-in, or the finish of one begun before, until it ends, and says why.
  const stopping = new Set<string>();
  const leaving = (id: unknown) => typeof id === "string" && stopping.has(id);
  // One account's Keychain writes and the record they go with, one at a time: a refresh's late
  // answer and the owner's disconnect or sign-in never interleave, so neither writes over the other.
  const writing = new Map<string, Promise<unknown>>();
  function inAccount<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    const settled = next.catch(() => {});
    writing.set(id, settled);
    void settled.then(() => {
      if (writing.get(id) === settled) writing.delete(id);
    });
    return next;
  }

  async function save(
    target: Account | NewConnection,
    value: GoogleToken,
    scopes: GoogleScope[],
    requested: GoogleScope[],
    signal: AbortSignal,
    subjectKey?: string,
    refreshing?: GoogleToken,
  ) {
    const previous = target instanceof NewConnection ? undefined : target;
    const created = target instanceof NewConnection ? target : undefined;
    const id = previous?.id ?? created!.connectionId;
    const loss =
      previous?.scopeLoss?.filter((item) => !requested.some((scope) => scope === item.scope)) ?? [];
    for (const scope of previous?.scopes ?? []) {
      if (!requested.some((s) => s === scope)) loss.push({ scope, reason: "removed" });
    }
    for (const scope of requested) {
      if (!scopes.includes(scope)) loss.push({ scope, reason: "not-granted" });
    }
    return inAccount(id, async () => {
      // A refresh answer that comes after a disconnect or a newer connection reads nothing.
      if (refreshing && account(id).reported !== previous!.reported) throw new Error();
      const old =
        previous &&
        (await store!.get(id).catch(() => {
          throw new KeychainUnavailable();
        }));
      signal.throwIfAborted();
      // A refresh answer that comes after a newer connection never replaces it.
      if (
        refreshing &&
        (old?.refresh !== refreshing.refresh || account(id).reported !== previous!.reported)
      )
        throw new Error();
      // Nothing else would say this entry is there if the engine stops before the record has it.
      if (created) record.signInStarted(id);
      await store!.set(id, value);
      try {
        signal.throwIfAborted();
        if (leaving(id)) throw new Error();
        if (!refreshing || scopes.length !== previous?.scopes.length) {
          report(
            previous,
            {
              address: value.address,
              scopes,
              state: "connected",
              scopeLoss: loss,
              connectedAt: refreshing ? previous!.connectedAt : Date.now(),
            },
            created,
            subjectKey,
          );
        }
      } catch {
        // Disconnected meanwhile: the newest sign-in stays, only to be revoked with the account.
        if (leaving(id)) return { refused: inFlight };
        if (old) await store!.set(id, old);
        else await store!.delete(id);
        if (created) record.signInEnded(id);
        throw new Error();
      }
      if (created) record.signInEnded(id);
      return { value: { connectionId: id } };
    });
  }

  /**
   * Deletes each new account's sign-in the engine kept and stopped before recording. An account the
   * record has keeps its own. One the keychain can't delete now is tried again at the next sign-in
   * or start.
   */
  async function clearUnfinished() {
    for (const id of record.signInsUnfinished()) {
      await inAccount(id, async () => {
        if (!record.view((state) => state.connection(id))) await store!.delete(id);
        record.signInEnded(id);
      }).catch(() => {});
    }
  }

  /**
   * Google gave a sign-in for an account disconnected here, so it lists Clawtrate again. The record
   * says its removal is pending before the sign-in is kept: whatever ends it, and even if the
   * keychain refuses it, the owner sees that and chooses what happens next.
   */
  function removable(previous: Account): Account {
    if (previous.state !== "disconnected") return previous;
    report(previous, { ...previous, state: "needs-reconnect" }, undefined, undefined, {
      revokePending: true,
    });
    return account(previous.id);
  }

  /**
   * A sign-in belongs to the client id it was made with. One made with another than this build's is
   * never used or renewed: its account needs signing in again, and says so from the start. So does
   * one whose sign-in isn't in the keychain any more, as on another Mac. Google isn't asked. One the
   * keychain can't read now is told apart at its first use.
   */
  async function endUnusable() {
    for (const { id } of record.shell().connections ?? []) {
      await inAccount(id, async () => {
        if (account(id).state !== "connected") return;
        const value = await store!.get(id);
        const now = account(id);
        if (value?.clientId === clientId || now.state !== "connected") return;
        report(now, { ...now, state: "needs-reconnect" });
      }).catch(() => {});
    }
  }

  function stop(attempt: Attempt) {
    if (pending === attempt) pending = undefined;
    attempt.cancel.abort();
  }

  function refuseGroup(reason = "group-unavailable") {
    const { receipt } = record.commit({
      id: randomUUID(),
      kind: "connection.unavailable",
      at: Date.now(),
      payload: {},
    });
    return { refused: reason, kind: receipt.refusedKind! };
  }

  function begin(kind: string): DirectCall {
    return async (payload, socket, caller) => {
      if (!store || !clientId || !allowed.length) return refuseGroup(unavailable);
      if (kind !== "connection.connect" && leaving(payload.connectionId))
        return { refused: inFlight };
      if (pending || busy || closing.signal.aborted || socket.aborted) return { refused: failed };
      const { port, connectionId, scope, group, groups } = payload;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
        return { refused: failed };
      const previous = kind === "connection.connect" ? undefined : account(connectionId);
      // An account with no confirmed identity can only lose access.
      if (previous && !previous.confirmed) return { refused: removalOnly };
      let scopes: GoogleScope[];
      if (kind === "connection.scope.add" || kind === "connection.scope.remove") {
        if (previous?.state !== "connected" || !previous.scopes.every(isGoogleScope))
          return { refused: failed };
        const selected =
          isGoogleGroup(group) && scope === undefined
            ? googleScopes.filter((s) => googleGroup(s) === group)
            : isGoogleScope(scope) && group === undefined
              ? [scope]
              : [];
        if (!selected.length) return { refused: failed };
        // Installed apps need fresh consent to the union. Keep only the scopes
        // actually held, so adding Calendar cannot restore a declined mail scope.
        const adding = kind === "connection.scope.add";
        const held = previous.scopes;
        scopes = googleScopes.filter((s) => (selected.includes(s) ? adding : held.includes(s)));
        if (scopes.length === held.length) return { refused: stale };
      } else {
        if (
          !Array.isArray(groups) ||
          !groups.length ||
          groups.length > 2 ||
          !groups.every(isGoogleGroup) ||
          new Set(groups).size !== groups.length
        )
          return { refused: failed };
        scopes = googleScopes.filter((s) => groups.includes(googleGroup(s)));
      }
      if (!scopes.length) return { refused: failed };
      if (scopes.some((s) => !allowed.includes(googleGroup(s)))) return refuseGroup();
      const attempt: Attempt = {
        id: randomUUID(),
        socket,
        localOwner: caller?.localOwner === true,
        cancel: new AbortController(),
        nonce: randomBytes(32).toString("base64url"),
        verifier: randomBytes(32).toString("base64url"),
        redirect: "http://127.0.0.1:" + port + "/",
        scopes,
        adding: kind === "connection.scope.add",
        ...(previous && { account: previous }),
      };
      pending = attempt;
      const timeout = setTimeout(() => stop(attempt), 300_000).unref();
      const abort = () => stop(attempt);
      socket.addEventListener("abort", abort, { once: true });
      attempt.cancel.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timeout);
          socket.removeEventListener("abort", abort);
        },
        { once: true },
      );
      try {
        await clearUnfinished();
        const pair = await keys("rsa", { modulusLength: 3072 });
        attempt.cancel.signal.throwIfAborted();
        attempt.privateKey = pair.privateKey;
        return {
          value: {
            id: attempt.id,
            nonce: attempt.nonce,
            ...(previous && { loginHint: previous.address }),
            clientId,
            scopes,
            challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
            publicKey: pair.publicKey.export({ format: "pem", type: "spki" }),
          },
        };
      } catch {
        stop(attempt);
        return { refused: failed };
      }
    };
  }

  const finish: DirectCall = async ({ id, sealed }, socket, caller) => {
    const attempt = pending;
    if (!attempt?.privateKey || attempt.socket !== socket || attempt.id !== id)
      return { refused: failed };
    const key = attempt.privateKey;
    delete attempt.privateKey;
    try {
      if (typeof sealed !== "string" || sealed.length !== 512) return { refused: failed };
      const code = privateDecrypt(
        { key, oaepHash: "sha256" },
        Buffer.from(sealed, "base64"),
      ).toString();
      if (!code) return { refused: failed };
      const { account: previous, redirect, verifier, scopes: requested } = attempt;
      const signal = attempt.cancel.signal;
      if (previous && account(previous.id).reported !== previous.reported)
        return { refused: stale };
      const { value, scopes, subjectKey } = await provider.exchange(
        code,
        verifier,
        attempt.nonce,
        redirect,
        requested,
        signal,
      );
      signal.throwIfAborted();
      const { known, occupied } = record.view((state) => ({
        known: state.connectionBySubject(subjectKey),
        occupied: state.connectionFor(value.address),
      }));
      // Google lists Clawtrate again for this account, whatever comes of the sign-in. One no bot can
      // use keeps this newest sign-in, only for the owner to end: Google may refuse an older one.
      const listed = known && removable(known.id === previous?.id ? previous : account(known.id));
      let kept = true;
      if (listed && listed.state !== "connected")
        kept = await inAccount(listed.id, () => store!.set(listed.id, value)).then(
          () => true,
          () => false,
        );
      if ((previous && listed?.id !== previous.id) || (occupied && occupied.id !== listed?.id))
        return { refused: "account-mismatch", kind: "account-mismatch" };
      // Connect chose an account already kept, by its verified subject: name its row.
      if (!previous && listed)
        return { refused: stale, kind: "already-connected", connectionId: listed.id };
      if (!kept) return { refused: failed };
      // Adding access cannot trade away the credential that still serves the existing grants.
      if (attempt.adding && previous?.scopes.some((s) => !isGoogleScope(s) || !scopes.includes(s)))
        return { refused: failed };
      const target = listed ?? new NewConnection(attempt.localOwner && caller?.localOwner === true);
      return await save(target, value, scopes, requested, signal, subjectKey);
    } catch (error) {
      if (error instanceof IdentityUnavailable)
        return { refused: "identity-unavailable", kind: "identity-unavailable" };
      if (error instanceof NothingGranted) return { refused: failed, kind: "nothing-granted" };
      throw error;
    } finally {
      stop(attempt);
    }
  };

  /**
   * The owner's refresh, or a bot's use that needs a fresh token (`required`). Never for an account
   * that isn't connected, so a sign-in kept only for a pending revocation is never read here.
   */
  async function update(payload: Payload, force = false, required = false) {
    const previous = account(payload.connectionId);
    if (!store || !clientId || !allowed.length) return { refused: unavailable };
    if (!previous.confirmed) return { refused: removalOnly };
    if (previous.state !== "connected") return { refused: stale };
    if (previous.scopes.some((s) => !isGoogleScope(s) || !allowed.includes(googleGroup(s)))) {
      // Renewing would need a group this build no longer offers. A use that needs it ends as an
      // ordinary reconnect: its scopes as they are, its grants gone, and the bot told why.
      if (required && !stopping.has(previous.id))
        report(previous, { ...previous, state: "needs-reconnect" });
      return refuseGroup();
    }
    const id = previous.id;
    const signal = closing.signal;
    const read = async () => {
      const value = await store.get(id).catch(() => {
        throw new KeychainUnavailable();
      });
      signal.throwIfAborted();
      if (value && (!validToken(value) || value.address !== previous.address)) throw new Error();
      return value;
    };
    const value = await read();
    if (value && value.clientId === clientId) {
      if (!force && value.expires > Date.now() + 60_000) return { value: { connectionId: id } };
      try {
        const next = await provider.refresh(value, previous.scopes, signal);
        // The owner's disconnect under way decides what the account becomes, not this answer.
        if (stopping.has(id)) return { refused: failed };
        if (!next.scopes.length) {
          report(previous, {
            ...previous,
            state: "needs-reconnect",
            scopes: [],
            scopeLoss: [
              ...(previous.scopeLoss ?? []),
              ...previous.scopes.map((scope) => ({ scope, reason: "not-granted" as const })),
            ],
          });
          return { refused: "Reconnect this account." };
        }
        return await save(
          previous,
          next.value,
          next.scopes,
          previous.scopes.filter(isGoogleScope),
          signal,
          undefined,
          value,
        );
      } catch (error) {
        if (!(error instanceof Revoked)) throw error;
      }
    }
    if (stopping.has(id)) return { refused: failed };
    report(previous, { ...previous, state: "needs-reconnect" });
    return { refused: "Reconnect this account." };
  }

  // The record closed a card nobody answered, as a disconnect, a sign-in that ended or the owner
  // turning sending off does: its call is told once that is kept, and only its call.
  const unsubscribe = record.subscribe(({ kind, payload }) => {
    if (kind !== "request.changed" || payload.status !== "dismissed") return;
    if ((payload.action as RequestAction | undefined)?.mail?.state === "refused")
      record.pendingMail.get(String(payload.requestId))?.stop?.();
  });
  const reviewedNow = (id: string, reviewed: unknown) =>
    typeof reviewed === "number" &&
    Number.isSafeInteger(reviewed) &&
    record.view((state) => state.connectionCurrent(id, reviewed));

  // The owner's question before a disconnect: the last one asked, good once, on its own socket,
  // for the sequence it was asked with. A closed socket's question is forgotten with it.
  type Question = {
    id: string;
    socket: AbortSignal;
    connectionId: string;
    reviewed: number;
    action: "disconnect" | "forget";
    forget: () => void;
  };
  let question: Question | undefined;
  const spend = () => {
    const asked = question;
    question = undefined;
    asked?.socket.removeEventListener("abort", asked.forget);
    return asked;
  };
  /**
   * Asked as the question opens, by the local owner alone: how many emails wait on the account
   * now, across every bot, and the confirmation that the disconnect on this socket must bring.
   * With exactly one, also its bot's name and its subject, from the record, and nothing else.
   */
  const ask: DirectCall = async ({ connectionId, reviewed, action }, socket, caller) => {
    if (!store || caller?.localOwner !== true || socket.aborted) return { refused: failed };
    if (action !== "disconnect" && action !== "forget") return { refused: failed };
    const previous = account(connectionId);
    if (previous.state === "disconnected" || !reviewedNow(previous.id, reviewed))
      return { refused: stale };
    spend();
    const asked: Question = {
      id: randomUUID(),
      socket,
      connectionId: previous.id,
      reviewed: reviewed as number,
      action,
      forget: () => {
        if (question === asked) question = undefined;
      },
    };
    socket.addEventListener("abort", asked.forget, { once: true });
    question = asked;
    const waiting = waitingMail(previous.id);
    const email =
      waiting.length === 1
        ? record.view((state) => {
            const request = waiting[0]!;
            const task = state.task(request.taskId);
            const bot = task && state.bot(task.botId);
            const subject = request.action?.mail?.subject;
            return bot && subject !== undefined ? { bot: bot.name, subject } : undefined;
          })
        : undefined;
    return { value: { confirmation: asked.id, waiting: waiting.length, ...(email && { email }) } };
  };
  /**
   * Only with the confirmation the last question gave this socket, for that account, action and
   * reviewed sequence, while the account is still as reviewed then. Emails that started or
   * stopped waiting since change nothing.
   */
  function answered(
    payload: Payload,
    socket: AbortSignal,
    caller: Caller | undefined,
    action: Question["action"],
  ) {
    const asked = spend();
    if (
      caller?.localOwner !== true ||
      payload.confirmed !== true ||
      asked?.socket !== socket ||
      asked.id !== payload.confirmation ||
      asked.action !== action ||
      asked.connectionId !== payload.connectionId ||
      asked.reviewed !== payload.reviewed
    )
      return { refused: failed };
    if (!reviewedNow(asked.connectionId, payload.reviewed)) return { refused: stale };
    if (!store) return { refused: unavailable };
    const previous = account(asked.connectionId);
    if (previous.state === "disconnected" || stopping.has(previous.id)) return { refused: stale };
    return previous;
  }

  /**
   * The confirmed disconnect's first step, one record transaction: the account needs reconnecting
   * with its revocation pending, which takes away its grants, and each email still waiting on it
   * closes. Their calls are told once it is kept. No use, refresh or start reads its sign-in from
   * here, before or after a restart; only an explicit retry or removal does.
   */
  function stopAccess(previous: Account) {
    report(previous, { ...previous, state: "needs-reconnect" }, undefined, undefined, {
      revokePending: true,
    });
  }

  /** The account, revocation done or given up on: no sign-in, no scopes, nothing pending. */
  const ended = (id: string) => {
    const now = account(id);
    report(now, {
      address: now.address,
      connectedAt: now.connectedAt,
      state: "disconnected",
      scopes: [],
    });
  };

  /**
   * Access stops for good first, whatever other change is with Google. Once that one ends, a
   * `disconnect` asks Google to revoke, which ends it on every computer; a `forget` never asks
   * Google. An answer that isn't about the sign-in, or none, leaves the revocation pending with the
   * sign-in kept for an explicit retry: `google-unconfirmed`. `credential-kept` is a sign-in the
   * keychain couldn't delete. Only Google ending the access is `disconnected`. It is `removed-here`
   * when Google was not asked, there was no sign-in here to revoke, or it was already invalid: that
   * happens after a changed password too, and Google may still list Clawtrate.
   */
  const removal =
    (action: Question["action"]): DirectCall =>
    async (payload, socket, caller) => {
      if (closing.signal.aborted || socket.aborted) return { refused: failed };
      const previous = answered(payload, socket, caller, action);
      if (!("id" in previous)) return previous;
      const id = previous.id;
      if (!previous.revokePending) stopAccess(previous);
      stopping.add(id);
      const remove = async () => {
        try {
          let revoked = false;
          if (action === "disconnect") {
            try {
              const value = await store!.get(id);
              closing.signal.throwIfAborted();
              // Whatever address it carries: only a verified sign-in to this account writes here,
              // and one renamed at Google may have reached the keychain but not the record.
              if (value && !validToken(value)) throw new Error();
              if (value) revoked = await provider.revoke(value, closing.signal);
            } catch {
              return { value: { outcome: "google-unconfirmed" } };
            }
          }
          try {
            await store!.delete(id);
          } catch {
            return { value: { outcome: "credential-kept" } };
          }
          ended(id);
          return { value: { outcome: revoked ? "disconnected" : "removed-here" } };
        } finally {
          stopping.delete(id);
        }
      };
      return inTurn(() => inAccount(id, remove));
    };

  // A bot's use refreshes an account's token by itself, one refresh per account at a time; a
  // second use of that account waits for it. Accounts refresh side by side.
  const renewing = new Map<string, Promise<boolean | "keychain">>();
  /** Runs `work` once the owner's changes before it end, one at a time. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    const done = () => {
      if (busy === mine) busy = undefined;
    };
    busy = mine;
    mine.then(done, done);
    return mine;
  }
  // Never queue a second mutation behind one for an older version of the account. Only a removal
  // waits its turn (`inTurn`): its account's access has already ended.
  function exclusive(call: DirectCall, refreshes = false): DirectCall {
    return async (payload, signal, caller) => {
      if (closing.signal.aborted || signal.aborted) return { refused: failed };
      if (busy) return { refused: finishing };
      // A use's refresh in flight holds back only the owner's own refresh of that account. A
      // disconnect or a sign-in goes ahead: the account's writes are one at a time (`inAccount`),
      // and the refresh's late answer is refused by the account's revision.
      if (refreshes && renewing.has(String(payload.connectionId))) return { refused: failed };
      signing = true;
      return inTurn(() =>
        call(payload, signal, caller).finally(() => {
          signing = false;
        }),
      );
    };
  }
  const handlers: Record<string, DirectCall> = {
    "connection.connect": begin("connection.connect"),
    "connection.reconnect": begin("connection.reconnect"),
    "connection.scope.add": begin("connection.scope.add"),
    "connection.scope.remove": begin("connection.scope.remove"),
    "connection.finish": async (payload, socket, caller) =>
      pending?.socket === socket && leaving(pending.account?.id)
        ? { refused: inFlight }
        : exclusive(finish)(payload, socket, caller),
    "connection.cancel": async ({ id }, socket) => {
      if (!pending || pending.socket !== socket || pending.id !== id) return { refused: failed };
      stop(pending);
      return { value: {} };
    },
    "connection.disconnect.ask": ask,
    "connection.disconnect": removal("disconnect"),
    "connection.forget": removal("forget"),
    "connection.refresh": exclusive(async (payload) => update(payload), true),
  };
  // No provider response, keychain exception or callback detail reaches the socket or lastError.
  const callers: Record<string, DirectCall> = {};
  for (const [kind, handler] of Object.entries(handlers)) {
    callers[kind] = (payload, socket, caller) =>
      handler(payload, socket, caller).catch(() => ({ refused: failed }));
  }
  // One refresh per account, shared by every use of it that needs one; never while the owner signs
  // in or renews, nor for an account being removed. Another account's removal holds nothing back.
  // It goes on for the others when one caller gives up, and gives none of them more than its own
  // grant: each checks that again before the token is used.
  /** True once renewed; "keychain" when the Keychain couldn't be read for it; false otherwise. */
  function renew(id: string, force = false): Promise<boolean | "keychain"> {
    let going = renewing.get(id);
    if (going === undefined) {
      if (signing || stopping.has(id) || closing.signal.aborted) return Promise.resolve(false);
      going = Promise.resolve()
        .then(() => update({ connectionId: id }, force, true))
        .then(
          (answer) => !("refused" in answer),
          (error: unknown) =>
            error instanceof KeychainUnavailable ? ("keychain" as const) : false,
        )
        .finally(() => renewing.delete(id));
      renewing.set(id, going);
    }
    return going;
  }
  async function access(id: string, signal: AbortSignal): Promise<string> {
    const { address } = account(id);
    const read = async () => {
      // A sign-in kept only for a pending revocation is never read for a use.
      if (stopping.has(id) || account(id).state !== "connected") throw new Error();
      const value = await store!.get(id).catch(() => {
        throw new KeychainUnavailable();
      });
      signal.throwIfAborted();
      if (value && (!validToken(value) || value.address !== address)) throw new Error();
      return value;
    };
    const held = await read();
    // Another client's sign-in goes on to `renew`, which never sends it, and so does one that is
    // gone: the account needs signing in again.
    if (held?.clientId === clientId && held.expires > Date.now() + 60_000) return held.access;
    const renewed = await waitFor(renew(id), signal);
    if (renewed === "keychain") throw new KeychainUnavailable();
    if (renewed !== true) throw new Error();
    const value = await read();
    if (value?.clientId !== clientId || value.expires <= Date.now()) throw new Error();
    return value.access;
  }
  const use: GoogleUse | undefined =
    store && clientId && allowed.length
      ? {
          groups: allowed,
          api: googleApi(options?.testOrigin),
          access,
          stopping: (id) => stopping.has(id),
          recheck: async (id, signal, refused) => {
            if (stopping.has(id) || account(id).state !== "connected") return;
            const held = await store.get(id).catch(() => undefined);
            if (held?.access !== refused) return;
            await waitFor(renew(id, true), signal);
          },
        }
      : undefined;
  if (store) later(() => void clearUnfinished().catch(() => {}));
  if (use) later(() => void endUnusable().catch(() => {}));
  return {
    callers,
    ...(use && { use }),
    /** What only the local owner's welcome says: new sign-in groups, and whether Disconnect works. */
    offered: { groups: offeredGroups(options), disconnect: store !== undefined },
    stopping: (id: string) => stopping.has(id),
    async close() {
      closing.abort();
      unsubscribe();
      if (pending) stop(pending);
      await busy?.catch(() => {});
      await Promise.all(renewing.values());
    },
  };
}
