import type {
  BotHome,
  ClawtrateState,
  DesktopUpdateSnapshot,
  Store,
  UpdateComputer,
} from "@clawtrate/core";
import {
  EngineRefusal,
  NotAvailable,
  OutcomeUnknownError,
  updateFailure,
  type EngineClient,
} from "@clawtrate/engine-client";
import { homeHere } from "../../host/other-computer.ts";
import { computerVersions } from "./computer-versions.ts";
import { isNewer, parseVersion } from "./version.ts";

type Client = Pick<EngineClient, "state" | "call">;
type Options = {
  store: Pick<Store<ClawtrateState>, "get" | "subscribe">;
  clients(): ReadonlyMap<string, Client>;
  desktop(): DesktopUpdateSnapshot;
  directory: string;
  platform: string;
  now?: () => number;
  changed?: () => void;
  /** Last check before loading the optional module. A newer read can finish while loading. */
  previous?: string | null;
};
type Reason = UpdateComputer["reason"];
type Answer = Pick<UpdateComputer, "offered" | "reason">;
type Check = Answer & { version: string; checkedAt: number | null; pending?: Client };
type Seen = { engine: string; start: string | null; version: string; connected: boolean };

/** Check the requesting page before reading even a single chat title. */
export function computerListHandler<Event>(
  fromAppPage: (event: Event) => boolean,
  read: () => UpdateComputer[],
) {
  return (event: Event) => (fromAppPage(event) ? read() : null);
}

function appReason({ state, install, runningVersion }: DesktopUpdateSnapshot): Reason {
  if (!runningVersion) return "unknown-version";
  switch (state.kind) {
    case "not-checked":
      return "unchecked";
    case "checking":
      return "checking";
    case "nothing-newer":
      return "current";
    case "failed":
    case "handoff-failed":
      return "failed";
    case "offered":
    case "verified":
      if (install.kind === "unavailable-in-this-build") return install.reason;
      return state.kind === "verified" && install.offerId === state.offerId ? null : "not-verified";
    default:
      return "in-progress";
  }
}

function unavailable(home: BotHome): Reason {
  if (home.replaced) return "replaced";
  if (home.ended) return "ended";
  if (home.keyFound) return home.keyFound === "other" ? "key-changed" : "key-missing";
  if (home.passphrase) return "passphrase";
  if (!home.connected) return home.connecting ? "connecting" : "offline";
  return null;
}

function route(home: BotHome, client: Client | undefined) {
  const connection = client?.state.connection;
  const engine = home.gatewayId ?? home.engineId ?? null;
  const problem = unavailable(home);
  const live =
    !problem && engine && connection?.status === "connected" && connection.gatewayId === engine
      ? connection
      : null;
  const start = live?.engineStartId || null;
  const version = live?.serverVersion || null;
  const phase = home.engineUpdate?.phase;
  const active = phase === "waiting" || phase === "updating" || phase === "restarting";
  const allowed = live?.scopes.includes("manage") && live.canManage && !live.cantRunComputer;
  let reason = problem;
  if (!reason) {
    if (!live) reason = "not-connected";
    else if (active) reason = "in-progress";
    else if (!allowed) reason = "not-allowed";
    else if (!start || !version) reason = "unknown-version";
    else if (phase === "checking") reason = "checking";
  }
  return {
    home,
    client,
    engine,
    start,
    version,
    reason,
    bundle: home.kind === "here" && connection?.bundledEngine === true,
    identity: start ? JSON.stringify([engine, start]) : null,
  };
}
type Route = ReturnType<typeof route>;

function priority({ reason, client }: Route) {
  if (reason === "in-progress" || reason === "checking") return 3;
  if (reason) return 0;
  return client?.state.connection.scopes.includes("owner") ? 2 : 1;
}

/** A dropped route may join a known start, but an engine id on its own never identifies a copy. */
function computers(routes: Route[], seen: ReadonlyMap<string, Seen>) {
  const distinct = new Map<string, Route>();
  for (const item of routes) {
    const last = seen.get(item.home.id);
    const away =
      item.reason === "offline" || item.reason === "connecting" || item.reason === "not-connected";
    const known =
      away && last?.start && (!item.engine || item.engine === last.engine)
        ? JSON.stringify([last.engine, last.start])
        : null;
    const key = item.identity ?? known ?? JSON.stringify([item.home.id]);
    const first = distinct.get(key);
    if (!first) {
      distinct.set(key, item);
      continue;
    }
    // Keep the live route. Prefer the bundled engine, then a route already checking or installing.
    const prefer =
      !!item.identity &&
      (!first.identity || item.bundle || (!first.bundle && priority(item) > priority(first)));
    const chosen = prefer ? item : first;
    distinct.set(key, first.bundle || item.bundle ? { ...chosen, bundle: true } : chosen);
  }
  return [...distinct.values()];
}

function work(home: BotHome): UpdateComputer["work"] {
  if (!home.connected || !home.tasksRead) return [];
  return home.bots.flatMap((bot) =>
    (home.tasksByBot[bot.id] ?? []).flatMap(({ status, title }) =>
      status === "running" || status === "waiting" || status === "queued"
        ? [{ bot: bot.name, title }]
        : [],
    ),
  );
}

function answer(value: unknown, running: string): Answer {
  if (value && typeof value === "object") {
    const reply = value as Record<string, unknown>;
    if (reply.result === "failed") return { reason: updateFailure(reply).reason, offered: null };
    if (reply.result === "updated" && reply.from === running && parseVersion(reply.to))
      return { reason: "next-start", offered: null };
    if (reply.current === running) {
      if (reply.result === "current") return { reason: "current", offered: null };
      const from = parseVersion(running),
        to = parseVersion(reply.newest);
      if (
        reply.result === "available" &&
        typeof reply.newest === "string" &&
        from &&
        to &&
        isNewer(to, from)
      )
        return { reason: null, offered: reply.newest };
    }
  }
  return { reason: "failed", offered: null };
}

/** A silent computer cannot keep its row checking forever. Never repeat a timed out call. */
async function ask(client: Client) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      client.call("engine.update.check", {}),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 60_000);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** No installs, selection or focus changes. A completed desktop feed read is the only check trigger. */
export async function startUpdateList(options: Options) {
  const { store, desktop, clients, directory, platform, now = Date.now } = options;
  const { previous = desktop().lastCheck?.readAt } = options;
  const history = await computerVersions(directory);
  // A null entry is an interrupted or retired check. It still spent this start's one call.
  const checks = new Map<string, Check | null>();
  const seen = new Map<string, Seen>();
  let last: string | undefined;
  let closed = false;
  const routes = () => {
    const state = store.get();
    const homes = state.botHomes ?? [
      homeHere(state.botHomeId!, state.connection.computer ?? "This computer", true, state),
    ];
    const byId = clients();
    return homes.map((home) => route(home, byId.get(home.id)));
  };
  function remember(all: Route[]) {
    const ids = new Set(all.map((r) => r.home.id));
    for (const id of seen.keys()) if (!ids.has(id)) seen.delete(id);
    history.record(
      ids,
      all.flatMap(({ home, engine, start, version, identity }) => {
        const was = seen.get(home.id);
        const phase = home.engineUpdate?.phase;
        if (phase === "updating" || phase === "restarting") {
          const key = identity ?? (was?.start && JSON.stringify([was.engine, was.start]));
          if (key && checks.has(key)) checks.set(key, null);
        }
        if (!engine || !version) {
          if (!was?.connected) return [];
          was.connected = false;
          return [{ home: home.id, engine: was.engine, version: was.version, at: now() }];
        }
        if (
          was?.connected &&
          was.engine === engine &&
          was.start === start &&
          was.version === version
        )
          return [];
        if (!parseVersion(version)) {
          seen.delete(home.id);
          return [];
        }
        seen.set(home.id, { engine, start, version, connected: true });
        return [{ home: home.id, engine, version, at: now() }];
      }),
    );
    // Do not accept a response cut off on the way out, even if another route stayed up.
    for (const [key, check] of checks) {
      if (
        check?.pending &&
        !all.some(
          (r) => r.identity === key && r.client === check.pending && r.version === check.version,
        )
      )
        checks.set(key, null);
    }
  }

  function engineRow({ home, engine, start, version, reason, identity }: Route): UpdateComputer {
    const saved = identity ? checks.get(identity) : null;
    const check = saved && saved.version === version && !reason ? saved : null;
    return {
      kind: "engine",
      name: home.name,
      thisMac: home.kind === "here" || home.thisMac === true,
      homeId: home.id,
      engineId: engine,
      engineStartId: start,
      running: version,
      engineVersion: version,
      lastSeen: version ? null : history.get(home.id, engine),
      work: version ? work(home) : [],
      checkedAt: check?.checkedAt ?? null,
      offered: check?.offered ?? null,
      reason: check ? check.reason : (reason ?? "unchecked"),
    };
  }

  function rows(all: Route[]): UpdateComputer[] {
    const app = desktop();
    const bundled = all.find((r) => r.bundle);
    const local = bundled && engineRow(bundled);
    const { state, lastCheck } = app;
    const row: UpdateComputer = {
      kind: local ? "bundle" : "app",
      thisMac: true,
      name: platform === "darwin" ? "This Mac" : "This PC",
      homeId: local?.homeId ?? null,
      engineId: local?.engineId ?? null,
      engineStartId: local?.engineStartId ?? null,
      running: app.runningVersion,
      engineVersion: local?.engineVersion ?? null,
      lastSeen: local?.lastSeen ?? null,
      offered: "version" in state ? state.version : null,
      work: local?.work ?? [],
      checkedAt: lastCheck ? Date.parse(lastCheck.readAt) : null,
      reason: appReason(app) ?? (bundled && !bundled.version ? bundled.reason : null),
    };
    return [row, ...all.filter((r) => !r.bundle).map(engineRow)];
  }

  const read = () => rows(computers(routes(), seen));
  let published = "";
  function notify(all?: Route[]) {
    if (closed || !options.changed) return;
    const next = JSON.stringify(all ? rows(all) : read());
    if (next === published) return;
    published = next;
    try {
      options.changed();
    } catch {
      /* A closing page cannot interrupt a check. */
    }
  }

  async function checkOne({ identity, client, version, reason, bundle }: Route) {
    if (!last || !identity || bundle || reason || !client || !version || checks.has(identity))
      return;
    const current: Check = {
      pending: client,
      version,
      reason: "checking",
      offered: null,
      checkedAt: null,
    };
    checks.set(identity, current);
    // The single-computer controls own their state. This call never dismisses or starts an update.
    try {
      const response = await ask(client);
      if (checks.get(identity) !== current) return;
      const result = answer(response, version);
      Object.assign(current, result);
      if (result.reason === null || result.reason === "current" || result.reason === "next-start")
        current.checkedAt = now();
    } catch (error) {
      if (checks.get(identity) !== current) return;
      current.reason =
        error instanceof OutcomeUnknownError
          ? "unchecked"
          : error instanceof NotAvailable
            ? "not-available"
            : error instanceof EngineRefusal && error.reason === "not allowed"
              ? "not-allowed"
              : "failed";
    }
    delete current.pending;
    notify();
  }

  async function observe() {
    if (closed) return;
    const all = routes();
    remember(all);
    const distinct = computers(all, seen);
    const pending = last ? distinct.map(checkOne) : [];
    notify(distinct);
    await Promise.all(pending);
  }
  // Opening the list, and an old check date read from disk, start nothing.
  remember(routes());
  const stop = store.subscribe(() => {
    void observe().catch(() => {});
  });
  async function check() {
    const checked = desktop().lastCheck;
    if (closed) return;
    if (checked && checked.readAt !== previous && checked.readAt !== last) {
      last = checked.readAt;
      checks.clear();
    }
    await observe();
  }
  return {
    read,
    check,
    close() {
      closed = true;
      stop();
      checks.clear();
      return history.flush();
    },
  };
}
