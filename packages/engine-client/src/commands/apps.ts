// The apps' commands and reads, each one of the engine's own, on the connection the window drew them
// on. A write goes once under its caller's id and answers with what became of it: the session of
// the open app (`app-session.ts`) decides whether it goes again.
import {
  APP_RECORDS_PAGE,
  PAGE_ENGINE_UPDATE,
  type AppActivity,
  type AppChangesRead,
  type AppDetail,
  type AppExport,
  type AppRecordsPage,
  type AppSource,
  type AppWriteOutcome,
  type GatewayStamp,
  type RemovedApp,
} from "@clawtrate/core";
import type { Payload } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

function keepsApps(client: EngineClient, stamp: GatewayStamp): void {
  heldTo(client, stamp);
  if (client.state.connection.apps !== true) throw new NotAvailable();
}

async function read<T>(
  client: EngineClient,
  stamp: GatewayStamp,
  kind: string,
  payload: Payload,
): Promise<T> {
  keepsApps(client, stamp);
  return (await client.read(kind, payload)) as T;
}

/** A write by the outcome its session goes on from. */
async function written(
  client: EngineClient,
  stamp: GatewayStamp,
  kind: string,
  payload: Payload,
  writeId: string,
  pairingId: string | null | undefined,
): Promise<AppWriteOutcome> {
  keepsApps(client, stamp);
  if (pairingId !== undefined && pairingId !== (client.state.connection.pairingId ?? null))
    return { outcome: "unsent" };
  if (!client.sendsNow()) return { outcome: "unsent" };
  if (kind === "app.values.set" && !client.state.connection.pageEdits)
    return { outcome: "refused", why: PAGE_ENGINE_UPDATE };
  try {
    const { made } = await client.commandOnce(kind, payload, writeId);
    const revision = kind === "app.write" ? Number(made[0]) : NaN;
    return {
      outcome: "taken",
      ...(Number.isSafeInteger(revision) && revision > 1 && { revision }),
    };
  } catch (error) {
    // Taken, though the shell never caught up to it.
    if (error instanceof OutcomeUnknownError)
      return { outcome: error.made === undefined ? "unknown" : "taken" };
    if (!(error instanceof EngineRefusal)) return { outcome: "unsent" };
    const { reason: why, record } = error;
    return { outcome: "refused", why, ...(record && { record }) };
  }
}

export const APP_COMMANDS = {
  async saveApp({ appId, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.save", { appId });
  },
  async savePageAsApp({ key, artifactId, values, stamp }, { client, mine }) {
    keepsApps(client, stamp);
    const page = { taskId: mine(key), fileId: artifactId, values };
    const { made } = await client.command("app.save-page", page);
    return { appId: made[0]! };
  },
  async renameApp({ appId, name, icon, tint, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.rename", { appId, name, icon, tint });
  },
  async pinApp({ appId, pinned, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.pin", { appId, pinned });
  },
  async openedApp({ appId, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.opened", { appId });
  },
  async removeApp({ appId, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.remove", { appId });
  },
  async restoreApp({ appId, removedAt, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.restore", { appId, ...(removedAt !== undefined && { removedAt }) });
  },
  async purgeApp({ appId, removedAt, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.purge", { appId, removedAt });
  },
  async useAppVersion({ appId, n, proposalOnly, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.version.use", { appId, n, proposalOnly });
  },
  async setAsideAppVersion({ appId, n, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.version.setAside", { appId, n });
  },
  async setAppAccess({ appId, botId, level, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.access.set", { appId, botId, level });
  },
  async undoAppChange({ appId, change, stamp }, { client }) {
    keepsApps(client, stamp);
    await client.command("app.undo", { appId, change });
  },
  writeApp: ({ appId, writeId, ops, stamp, pairingId }, { client }) =>
    written(client, stamp, "app.write", { appId, ops }, writeId, pairingId),
  setAppValues: ({ appId, writeId, was, set, stamp, pairingId }, { client }) =>
    written(client, stamp, "app.values.set", { appId, was, set }, writeId, pairingId),
  listRemovedApps: async ({ stamp }, { client }) =>
    (await read<{ apps: RemovedApp[] }>(client, stamp, "apps.removed", {})).apps,
  readApp: ({ appId, stamp }, { client }) => read<AppDetail>(client, stamp, "app.get", { appId }),
  readAppSource: ({ appId, n, stamp }, { client }) =>
    read<AppSource>(client, stamp, "app.source", { appId, ...(n !== undefined && { n }) }),
  exportApp: ({ appId, after, stamp }, { client }) =>
    read<AppExport>(client, stamp, "app.export", { appId, ...(after !== undefined && { after }) }),
  readAppRecords: ({ appId, after, stamp }, { client }) =>
    read<AppRecordsPage>(client, stamp, "app.records", {
      ...{ appId, limit: APP_RECORDS_PAGE },
      ...(after !== undefined && { after }),
    }),
  readAppChanges: ({ appId, after, stamp }, { client }) =>
    read<AppChangesRead>(client, stamp, "app.changes", { appId, after }),
  readAppActivity: ({ appId, before, stamp }, { client }) =>
    read<AppActivity>(client, stamp, "app.activity", {
      appId,
      ...(before !== undefined && { before }),
    }),
} satisfies Handlers;
