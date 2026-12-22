import {
  createHash,
  generateKeyPair,
  privateDecrypt,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import { promisify } from "node:util";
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
  type ShellConnection,
} from "../wire/frames.ts";
import { googleProvider, Revoked, validToken, type GoogleToken } from "./google.ts";
import { googleApi, type GoogleApi } from "./google-api.ts";
import { IdentityUnavailable } from "./identity.ts";
import type { ConnectionKeychain } from "./keychain.ts";
import { NewConnection } from "./record.ts";

export interface GoogleOptions {
  clientId: string;
  groups: readonly GoogleGroup[];
  keychain: ConnectionKeychain<GoogleToken>;
  /** Only an engine started by a check supplies its local provider. */
  testOrigin?: string;
}

type Account = ShellConnection & { reported: number };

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

/** The socket's signal is also its identity. Only one live browser return can be spent. */
export function googleAccounts(record: EngineRecord, options?: GoogleOptions) {
  const clientId = options?.clientId.trim() ?? "";
  const allowed = options?.groups.filter(isGoogleGroup) ?? [];
  const store = options?.keychain;
  const provider = googleProvider(clientId, options?.testOrigin);
  const closing = new AbortController();
  let pending: Attempt | undefined;
  let busy: Promise<unknown> | undefined;

  function account(id: unknown): Account {
    if (typeof id !== "string") throw new Error();
    return record.view((state) => {
      const row = state.connection(id);
      if (!row) throw new Error();
      return { ...row, reported: state.connectionReport(row.id)! };
    });
  }

  function report(
    previous: Account | undefined,
    data: Pick<ShellConnection, "address" | "scopes" | "state" | "connectedAt" | "scopeLoss">,
    created?: NewConnection,
    subjectKey?: string,
  ) {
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
      },
    });
    if (receipt.status !== "accepted") throw new Error();
  }

  // Accounts a confirmed disconnect is under way for. No use reads or renews one meanwhile.
  const stopping = new Set<string>();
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
      await store!.set(id, value);
      try {
        signal.throwIfAborted();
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
        if (old) await store!.set(id, old);
        else await store!.delete(id);
        throw new Error();
      }
      return { value: { connectionId: id } };
    });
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
      if (pending || busy || closing.signal.aborted || socket.aborted) return { refused: failed };
      const { port, connectionId, scope, group, groups } = payload;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
        return { refused: failed };
      const previous = kind === "connection.connect" ? undefined : account(connectionId);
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
      if ((previous && known?.id !== previous.id) || (occupied && occupied.id !== known?.id))
        return { refused: "account-mismatch", kind: "account-mismatch" };
      if (!previous && known) return { refused: stale };
      // Adding access cannot trade away the credential that still serves the existing grants.
      if (attempt.adding && previous?.scopes.some((s) => !isGoogleScope(s) || !scopes.includes(s)))
        return { refused: failed };
      const target =
        previous ?? new NewConnection(attempt.localOwner && caller?.localOwner === true);
      return await save(target, value, scopes, requested, signal, subjectKey);
    } catch (error) {
      if (error instanceof IdentityUnavailable)
        return { refused: "identity-unavailable", kind: "identity-unavailable" };
      throw error;
    } finally {
      stop(attempt);
    }
  };

  async function update(payload: Payload, disconnect: boolean, force = false) {
    const previous = account(payload.connectionId);
    if (!store || (!disconnect && (!clientId || !allowed.length))) return { refused: unavailable };
    if (
      !disconnect &&
      previous.scopes.some((s) => !isGoogleScope(s) || !allowed.includes(googleGroup(s)))
    )
      return refuseGroup();
    if (disconnect && payload.confirmed !== true) return { refused: failed };
    if (previous.state === "disconnected" || (!disconnect && previous.state !== "connected"))
      return { refused: stale };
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
    if (disconnect) {
      // Unusable from now, before Google answers: no use reads or renews it meanwhile.
      stopping.add(id);
      return inAccount(id, async () => {
        try {
          // Stop local access even if Google or the keychain is unavailable. Keep the
          // credential for a retry until revocation has succeeded.
          try {
            const value = await read();
            if (value) await provider.revoke(value, signal);
            await store.delete(id);
          } catch {
            report(previous, { ...previous, state: "needs-reconnect" });
            throw new Error();
          }
          report(previous, {
            address: previous.address,
            connectedAt: previous.connectedAt,
            state: "disconnected",
            scopes: [],
          });
          return { value: {} };
        } finally {
          // Disconnected, or needs-reconnect when Google couldn't revoke it: the record keeps it
          // unusable from here, and a failed revocation can be tried again.
          stopping.delete(id);
        }
      });
    }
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

  // A bot's use refreshes an account's token by itself, one refresh per account at a time; a
  // second use of that account waits for it. Accounts refresh side by side.
  const renewing = new Map<string, Promise<boolean | "keychain">>();
  // Never queue a second mutation behind one for an older version of the account.
  function exclusive(call: DirectCall, refreshes = false): DirectCall {
    return async (payload, signal, caller) => {
      if (busy || closing.signal.aborted || signal.aborted) return { refused: failed };
      // A use's refresh in flight holds back only the owner's own refresh of that account. A
      // disconnect or a sign-in goes ahead: the account's writes are one at a time (`inAccount`),
      // and the refresh's late answer is refused by the account's revision.
      if (refreshes && renewing.has(String(payload.connectionId))) return { refused: failed };
      try {
        const work = Promise.resolve().then(() => call(payload, signal, caller));
        busy = work;
        return await work;
      } finally {
        busy = undefined;
      }
    };
  }
  const handlers: Record<string, DirectCall> = {
    "connection.connect": begin("connection.connect"),
    "connection.reconnect": begin("connection.reconnect"),
    "connection.scope.add": begin("connection.scope.add"),
    "connection.scope.remove": begin("connection.scope.remove"),
    "connection.finish": exclusive(finish),
    "connection.cancel": async ({ id }, socket) => {
      if (!pending || pending.socket !== socket || pending.id !== id) return { refused: failed };
      stop(pending);
      return { value: {} };
    },
    "connection.disconnect": exclusive(async (payload) => update(payload, true)),
    "connection.refresh": exclusive(async (payload) => update(payload, false), true),
  };
  // No provider response, keychain exception or callback detail reaches the socket or lastError.
  const callers: Record<string, DirectCall> = {};
  for (const [kind, handler] of Object.entries(handlers)) {
    callers[kind] = (payload, socket, caller) =>
      handler(payload, socket, caller).catch(() => ({ refused: failed }));
  }
  // One refresh per account, shared by every use of it that needs one; never while the owner's own
  // change runs. It goes on for the others when one caller gives up, and gives none of them more
  // than its own grant: each checks that again before the token is used.
  /** True once renewed; "keychain" when the Keychain couldn't be read for it; false otherwise. */
  function renew(id: string, force = false): Promise<boolean | "keychain"> {
    let going = renewing.get(id);
    if (going === undefined) {
      if (busy || stopping.has(id) || closing.signal.aborted) return Promise.resolve(false);
      going = Promise.resolve()
        .then(() => update({ connectionId: id }, false, force))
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
    if (stopping.has(id)) throw new Error();
    const { address } = account(id);
    const read = async () => {
      const value = await store!.get(id).catch(() => {
        throw new KeychainUnavailable();
      });
      signal.throwIfAborted();
      if (!value || !validToken(value) || value.address !== address || value.clientId !== clientId)
        throw new Error();
      return value;
    };
    const held = await read();
    if (held.expires > Date.now() + 60_000) return held.access;
    const renewed = await waitFor(renew(id), signal);
    if (renewed === "keychain") throw new KeychainUnavailable();
    if (renewed !== true) throw new Error();
    const value = await read();
    if (value.expires <= Date.now()) throw new Error();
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
            const held = await store.get(id).catch(() => undefined);
            if (held?.access !== refused) return;
            await waitFor(renew(id, true), signal);
          },
        }
      : undefined;
  return {
    callers,
    ...(use && { use }),
    async close() {
      closing.abort();
      if (pending) stop(pending);
      await busy?.catch(() => {});
      await Promise.all(renewing.values());
    },
  };
}
