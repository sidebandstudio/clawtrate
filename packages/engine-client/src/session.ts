// One viewer's side of the engine (a window, a tab, the phone): the same `BridgeSession` a host
// gets from core, answered by the engine. What it answers is the one table `ANSWERED`;
// every other command is refused with `NotAvailable`.
import {
  FileTransfers,
  MAX_VIEWER_OPEN_TASKS,
  MAX_VIEWER_PENDING_COMMANDS,
  NOT_OPEN_IN_VIEW,
  type BridgeCommand,
  type BridgePolicy,
  type BridgeResultFor,
  type BridgeSession,
  type GatewayStamp,
  type OutgoingAttachmentInfo,
  type RoutineRunNow,
} from "@clawtrate/core";
import type { EngineClient } from "./client.ts";
import { ACCOUNT_COMMANDS } from "./commands/accounts.ts";
import { AGENT_COMMANDS } from "./commands/agents.ts";
import { APP_COMMANDS } from "./commands/apps.ts";
import { ASK_COMMANDS } from "./commands/ask.ts";
import { BOT_ADMIN_COMMANDS } from "./commands/bot-admin.ts";
import { BOT_COPY_COMMANDS } from "./commands/bot-copy.ts";
import { BOT_TEAM_COMMANDS } from "./commands/bot-teams.ts";
import { BOT_COMMANDS } from "./commands/bots.ts";
import { CALL_COMMANDS } from "./commands/calls.ts";
import { CONNECTION_COMMANDS } from "./commands/connections.ts";
import { SERVICE_LINK_COMMANDS } from "./commands/service-links.ts";
import { ENGINE_UPDATE_COMMANDS } from "./commands/engine-update.ts";
import { LINE_COMMANDS } from "./commands/lines.ts";
import { FILE_COMMANDS } from "./commands/files.ts";
import { EXTRA_COMMANDS } from "./commands/extras.ts";
import { EXCHANGE_COMMANDS } from "./commands/exchange.ts";
import { HANDED_COMMANDS } from "./commands/handed.ts";
import { HELP_COMMANDS } from "./commands/help.ts";
import { WORK_MACHINE_COMMANDS } from "./commands/work-machines.ts";
import { IMPORT_COMMANDS } from "./commands/imports.ts";
import { RETRY_COMMANDS } from "./commands/retry.ts";
import { LINK_COMMANDS } from "./commands/links.ts";
import { MENU_COMMANDS } from "./commands/menus.ts";
import { MODEL_COMMANDS } from "./commands/models.ts";
import { MOVE_COMMANDS } from "./commands/move-bots.ts";
import { JOIN_COMMANDS } from "./commands/joining.ts";
import { PEOPLE_COMMANDS } from "./commands/people.ts";
import { ROUTINE_COMMANDS } from "./commands/routines.ts";
import { SKILL_COMMANDS } from "./commands/skills.ts";
import { TASK_LIST_COMMANDS } from "./commands/task-list.ts";
import { TASK_COMMANDS } from "./commands/tasks.ts";
import { USAGE_COMMANDS } from "./commands/usage.ts";
import { WORK_FILE_COMMANDS } from "./commands/work-files.ts";
import { SYSTEM_CLOCK, type EngineClock } from "./clock.ts";
import { NotAvailable } from "./errors.ts";
import type { StartRecovery } from "./start-recovery.ts";

const BUSY = "Too many requests are waiting; try again when they finish.";

export type Kind = BridgeCommand["type"];
type Of<K extends Kind> = Extract<BridgeCommand, { type: K }>;

/** What a command's handler may use of its viewer. */
export interface Viewer {
  client: EngineClient;
  /** A renderer may disappear before its dialog gets a close event. */
  mac?: { key: string; view: string; leave(): void };
  /** This viewer's call, from the moment the start goes to the engine. */
  call?: {
    key: string;
    leave(): void;
    end(id: string, incomplete?: boolean): Promise<void> | undefined;
  };
  /** Only this viewer knows which outstanding call its Cancel belongs to. */
  question?: { sampleId: string | undefined; stop(): Promise<void> };
  /** Only subscriptions that offered image input on this connection. */
  imageOffers: Map<string, { agent: string; illustration?: true; connectedAt: number | null }>;
  policy: BridgePolicy;
  /** Unconfirmed Run now presses on this phone, by engine and routine, across reconnects. */
  routineStarts?: Map<string, { id: string; pending?: Promise<RoutineRunNow> }>;
  /** The key of a task this viewer has open; any other throws. */
  mine(key: string): string;
  /**
   * Opens a task for this viewer, within its limit. A `preview` only holds it, and counts as no
   * one reading it until the viewer opens it as its own. A `spare` one is closed when another needs
   * room.
   */
  open(key: string, preview?: boolean, spare?: boolean): void;
  close(key: string): void;
  /** A task this viewer creates counts against its limit from the start, and is open once made. */
  created(make: () => Promise<string>): Promise<{ key: string }>;
  /** The engine's id of each file put for a message and not sent yet, by the host's attachment id. */
  put: Map<string, string>;
  /**
   * The files the engine keeps with this viewer's drafts, a taken-back or refused message's, by
   * their engine ids, so a message sends them without putting them again: what each is, and the
   * message it was taken back from, if this viewer took it. `engineId` is the engine that has it.
   */
  taken: Map<string, { info: OutgoingAttachmentInfo; engineId: string | null; from?: string }>;
  /** Pictures on their way to this viewer, a chunk at a time. */
  transfers: FileTransfers;
  /** The engine's mark for each folder page this viewer may ask for next, on one connection. */
  pages: { stamp: GatewayStamp | null; marks: Map<string, string> };
  /** Aborted once the viewer has gone: what waits for it stops. */
  signal: AbortSignal;
  /** What times this viewer's waits. */
  clock: EngineClock;
  /**
   * The starts of bringing bots over whose answer never came, as the host keeps them for this
   * viewer's window; none where the host keeps none.
   */
  recovery?: StartRecovery;
}

export type Handlers = {
  [K in Kind]?: (command: Of<K>, viewer: Viewer) => Promise<BridgeResultFor<Of<K>>>;
};

/** Every command this slice answers. */
export const ANSWERED: Handlers = {
  ...USAGE_COMMANDS,
  ...TASK_COMMANDS,
  ...FILE_COMMANDS,
  ...HANDED_COMMANDS,
  ...EXCHANGE_COMMANDS,
  ...EXTRA_COMMANDS,
  ...RETRY_COMMANDS,
  ...LINK_COMMANDS,
  ...WORK_FILE_COMMANDS,
  ...TASK_LIST_COMMANDS,
  ...BOT_COMMANDS,
  ...BOT_TEAM_COMMANDS,
  ...APP_COMMANDS,
  ...BOT_ADMIN_COMMANDS,
  ...BOT_COPY_COMMANDS,
  ...SKILL_COMMANDS,
  ...LINE_COMMANDS,
  ...ACCOUNT_COMMANDS,
  ...AGENT_COMMANDS,
  ...ENGINE_UPDATE_COMMANDS,
  ...ASK_COMMANDS,
  ...IMPORT_COMMANDS,
  ...MODEL_COMMANDS,
  ...MENU_COMMANDS,
  ...ROUTINE_COMMANDS,
  ...CALL_COMMANDS,
  ...HELP_COMMANDS,
  ...CONNECTION_COMMANDS,
  ...SERVICE_LINK_COMMANDS,
  ...WORK_MACHINE_COMMANDS,
  ...MOVE_COMMANDS,
  ...JOIN_COMMANDS,
  ...PEOPLE_COMMANDS,
};

export function createEngineSession(
  client: EngineClient,
  policy: BridgePolicy & { retryRoutineStarts?: boolean } = {},
  /** What times this viewer's waits (a search's turn and its answer); the system's by default. */
  clock: EngineClock = SYSTEM_CLOCK,
  /** The host's starts for this viewer's window, kept across the sessions the window is given. */
  recovery?: StartRecovery,
): BridgeSession {
  const opened = new Set<string>();
  /** Of the tasks opened, those only a preview holds. */
  const previews = new Set<string>();
  /** The open tasks held only while there is room, the oldest first. */
  const spares = new Set<string>();
  const limit = Math.min(policy.maxOpenTasks ?? MAX_VIEWER_OPEN_TASKS, MAX_VIEWER_OPEN_TASKS);
  let creating = 0;
  let inFlight = 0;
  let disposed = false;
  /** The window is put away: what it holds open is followed unseen (#4760). */
  let away = false;
  /** It said somebody is at a chat (`present`), and hasn't said since that nobody is. */
  let present = false;
  const gone = new AbortController();

  const checkRoom = () => {
    const [spare] = spares;
    if (spare !== undefined && opened.size + creating >= limit) viewer.close(spare);
    if (opened.size + creating >= limit) {
      throw new Error(`A view can hold ${limit} tasks open at once.`);
    }
  };
  const viewer: Viewer = {
    client,
    imageOffers: new Map(),
    ...(policy.retryRoutineStarts && { routineStarts: new Map() }),
    policy,
    clock,
    mine(key) {
      if (!opened.has(key)) throw new Error(NOT_OPEN_IN_VIEW);
      return key;
    },
    open(key, preview = false, spare = false) {
      if (!opened.has(key)) {
        checkRoom();
        opened.add(key);
        if (preview) previews.add(key);
        client.follow(key, preview || away);
      } else if (!preview && previews.delete(key)) {
        // The preview's follow becomes the viewer's own: it reads the task from now on.
        client.follow(key, away);
        client.unfollow(key, true);
      } else if (preview && !previews.has(key)) {
        // Covered or left for a result: change the follow without dropping the transcript.
        previews.add(key);
        client.follow(key, true);
        client.unfollow(key, away);
      }
      if (spare) spares.add(key);
      else spares.delete(key);
    },
    close(key) {
      spares.delete(key);
      if (!opened.delete(key)) return;
      if (viewer.call?.key === key) viewer.call.leave();
      if (viewer.mac?.key === key) viewer.mac.leave();
      client.unfollow(key, previews.delete(key) || away);
    },
    async created(make) {
      checkRoom();
      creating += 1;
      let key: string;
      try {
        key = await make();
      } finally {
        creating -= 1;
      }
      if (!disposed && !opened.has(key)) {
        opened.add(key);
        client.follow(key, away);
      }
      return { key };
    },
    put: new Map(),
    taken: new Map(),
    transfers: new FileTransfers(() => Date.now()),
    pages: { stamp: null, marks: new Map() },
    signal: gone.signal,
    ...(recovery === undefined ? {} : { recovery }),
  };

  return {
    apply<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> {
      if (disposed) return Promise.reject(new Error("this viewer has disconnected"));
      const handler = ANSWERED[command.type] as
        | ((command: C, viewer: Viewer) => Promise<BridgeResultFor<C>>)
        | undefined;
      if (handler === undefined) return Promise.reject(new NotAvailable());
      if (inFlight >= MAX_VIEWER_PENDING_COMMANDS) return Promise.reject(new Error(BUSY));
      inFlight += 1;
      return Promise.resolve()
        .then(() => handler(command, viewer))
        .finally(() => {
          inFlight -= 1;
        });
    },
    openTasks: () => new Set(opened),
    away(on) {
      if (disposed || on === away) return;
      away = on;
      // Each task it reads is followed the other way first, so the engine never sees it unfollowed.
      for (const key of opened) {
        if (previews.has(key)) continue;
        client.follow(key, on);
        client.unfollow(key, !on);
      }
    },
    present(key) {
      if (disposed) return;
      const at = key !== null && opened.has(key) && !previews.has(key) && !away ? key : null;
      if (at === null && !present) return;
      present = at !== null;
      client.present(at);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (present) client.present(null);
      viewer.call?.leave();
      void viewer.question?.stop().catch(() => {});
      viewer.mac?.leave();
      for (const key of opened) client.unfollow(key, previews.has(key) || away);
      opened.clear();
      previews.clear();
      spares.clear();
      viewer.transfers.release(viewer);
      viewer.pages.marks.clear();
      viewer.routineStarts?.clear();
      gone.abort();
    },
  };
}
