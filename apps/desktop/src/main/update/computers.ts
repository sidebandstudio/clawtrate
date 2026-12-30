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
};
type Reason = UpdateComputer["reason"];
type Answer = Pick<UpdateComputer, "offered" | "reason">;
type Check = Answer & { client: Client; stamp: string; checkedAt: number | null };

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
    stamp: JSON.stringify([engine, start, version, live?.hello, live?.connectedAt]),
  };
}
type Route = ReturnType<typeof route>;

function priority({ reason, client }: Route) {
  if (reason === "in-progress" || reason === "checking") return 3;
  if (reason) return 0;
  return client?.state.connection.scopes.includes("owner") ? 2 : 1;
}

/** Collapse only two live greetings from the same start. Keep the app's own route first. */
function computers(routes: Route[]) {
  const distinct = new Map<string, Route>();
  for (const item of routes) {
    const key = item.start
      ? JSON.stringify([item.engine, item.start])
      : JSON.stringify([item.home.id]);
    const first = distinct.get(key);
    // A check or install over either route is already using this engine.
    if (!first || item.bundle || (!first.bundle && priority(item) > priority(first)))
      distinct.set(key, item);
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
  const history = await computerVersions(directory);
  const checks = new Map<string, Check>();
  const seen = new Map<string, string>();
  const routes = () => {
    const state = store.get();
    const homes = state.botHomes ?? [
      homeHere(state.botHomeId!, state.connection.computer ?? "This computer", true, state),
    ];
    const byId = clients();
    return homes.map((home) => route(home, byId.get(home.id)));
  };
  const observe = () => {
    const all = routes();
    const ids = new Set(all.map((r) => r.home.id));
    for (const id of seen.keys()) if (!ids.has(id)) seen.delete(id);
    for (const id of checks.keys()) if (!ids.has(id)) checks.delete(id);
    history.record(
      ids,
      all.flatMap(({ home, engine, stamp, version, reason, client }) => {
        const check = checks.get(home.id);
        if (check && (reason || check.stamp !== stamp || check.client !== client))
          checks.delete(home.id);
        if (!engine || !version) {
          seen.delete(home.id);
          return [];
        }
        if (seen.get(home.id) === stamp || !parseVersion(version)) return [];
        seen.set(home.id, stamp);
        return [{ home: home.id, engine, version, at: now() }];
      }),
    );
  };
  observe();
  const stop = store.subscribe(() => {
    try {
      observe();
    } catch {
      /* Never interrupt delivery of a home change to the windows. */
    }
  });

  function engineRow({
    home,
    client,
    engine,
    start,
    version,
    stamp,
    reason,
  }: Route): UpdateComputer {
    const saved = checks.get(home.id);
    const check =
      saved && saved.client === client && saved.stamp === stamp && !reason ? saved : null;
    return {
      kind: "engine",
      name: home.name,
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

  function read(): UpdateComputer[] {
    const app = desktop();
    const all = computers(routes());
    const bundled = all.find((r) => r.bundle);
    const local = bundled && engineRow(bundled);
    const { state, lastCheck } = app;
    const row: UpdateComputer = {
      kind: local ? "bundle" : "app",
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

  let last: string | undefined;
  let closed = false;
  async function check() {
    const checked = desktop().lastCheck;
    if (closed || !checked || checked.readAt === last) return;
    last = checked.readAt;
    checks.clear();
    await Promise.all(
      computers(routes()).map(async ({ home, client, stamp, bundle, version, reason }) => {
        if (bundle || reason || !client || !version) return;
        const current: Check = {
          client,
          stamp,
          reason: "checking",
          offered: null,
          checkedAt: null,
        };
        checks.set(home.id, current);
        // Use the released call without changing a single-computer check or dismissing its result.
        try {
          const response = await ask(client);
          if (checks.get(home.id) !== current) return;
          const result = answer(response, version);
          Object.assign(current, result);
          if (
            result.reason === null ||
            result.reason === "current" ||
            result.reason === "next-start"
          )
            current.checkedAt = now();
        } catch (error) {
          current.reason =
            error instanceof NotAvailable
              ? "not-available"
              : error instanceof EngineRefusal && error.reason === "not allowed"
                ? "not-allowed"
                : "failed";
        }
      }),
    );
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
