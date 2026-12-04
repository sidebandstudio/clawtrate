// This Mac for the bot: when the app runs on the gateway's own computer (local connect's proof
// says so), the Computer row's one press lets the bot see and use this Mac. The person reads a few
// words, answers macOS's two prompts, and the app pairs its node (computer-node.ts) with a
// node-only setup code from its own admin connection. From then on the node starts with the app
// and stops with it, and never runs for another computer's gateway.
//
// What the row says comes from here (`ThisMacPane`): "Not set up", the set-up under way, a
// missing permission with the one press that fixes it, "Awake" once the node is paired and both
// permissions are granted, and "Working" while a bot is using the computer. A host that has no
// helper (a development build, or not a Mac) leaves the row as it was: `unavailable`.

import type { ComputerUse, Hands } from "./computer-node.ts";
import { startComputerNode, ThisComputer } from "./computer-node.ts";
import type { DeviceSigner, KeyValueStore, WebSocketFactory } from "./host.ts";

export type ThisMacStatus =
  /** No helper serves this app here, or the gateway is on another computer: the row is as before. */
  | "unavailable"
  | "off"
  | "setting-up"
  /** A permission is missing: the row's press asks again, or opens its place in System Settings. */
  | "needs-screen"
  | "needs-accessibility"
  /** The node-only setup code needs admin, which this connection doesn't hold. */
  | "needs-admin"
  /** The gateway refused the node's pairing: the row's press pairs it again. */
  | "failed"
  | "awake"
  | "working";

export type ThisMacPane = {
  status: ThisMacStatus;
  /** The bot using this computer while `working`, when the app knows which; null otherwise. */
  bot: string | null;
};

export const noThisMac: ThisMacPane = { status: "unavailable", bot: null };

/** What the app's host gives this Mac: the helper, the prompts, and the node's own key. */
export type ThisMacHost = {
  /** The helper, started on first use; null where there is none. */
  hands(): (Hands & { ask(): Promise<{ screen: boolean }>; close(): void }) | null;
  /** This app's processes: their windows are never seen, clicked or typed into. */
  ownPids(): number[];
  /** Whether Accessibility is granted; with `prompt`, macOS's own prompt naming the app. */
  accessibility(prompt: boolean): boolean;
  /** System Settings at the place of a permission macOS won't ask for again. */
  openSettings(which: "screen" | "accessibility"): void;
  /** The node's own key, kept apart from the operator's; `reset` makes a new one. */
  signer: DeviceSigner & { reset(): Promise<void> };
  /** The pill: shown while a bot uses this computer, its Stop calls `stop`. */
  onUse(use: { bot: string | null } | null): void;
  version: string;
};

/** The running task whose latest step is a `computer` call, as the app knows its tasks. */
export type ComputerTask = { key: string; bot: string | null };

export type ThisMacContext = {
  host: ThisMacHost;
  storage: KeyValueStore;
  /** This app runs on the gateway's own computer (local connect's proof), with its address. */
  gatewayHere(): string | null;
  /** The proved sockets to that gateway. */
  createSocket(url: string): WebSocketFactory | null;
  canAdmin(): boolean;
  /** This app's own pairing or a scope request of its own waits on the gateway. */
  pairingWaits(): boolean;
  /** A node-only setup code (`device.pair.setupCode`), from this app's admin connection. */
  nodeCode(url: string): Promise<string | null>;
  /** The tasks running a `computer` step now. */
  computerTasks(): ComputerTask[];
  stopTask(key: string): Promise<void>;
  set(pane: ThisMacPane): void;
  get(): ThisMacPane;
  /** Tests give a double; otherwise the node of computer-node.ts. */
  startNode?: typeof startComputerNode;
};

/** Saved once the node first paired: the node then starts with the app. Not a credential. */
export const THIS_MAC_SET_UP_KEY = "thisMac:setUp";

/** A pairing refused for this long is not retried by itself. */
const NODE_START_MS = 30_000;

export class ThisMac {
  private readonly ctx: ThisMacContext;
  private computer: ThisComputer | null = null;
  private node: { stop(): void } | null = null;
  /** The gateway the node runs for: it stops when that is no longer this computer's. */
  private nodeUrl: string | null = null;
  /** The person pressed set-up, or set-up was done: refresh carries it on. */
  private wanted = false;
  private turn = 0;
  private stopping: Promise<string | null> | null = null;
  /** Every node of this run letting go of what it held: quitting waits for all of them. */
  private releasing: Promise<unknown> = Promise.resolve();
  /** A node ran in this run: quitting asks it to let go, whatever the row says now. */
  private ran = false;

  constructor(ctx: ThisMacContext) {
    this.ctx = ctx;
  }

  /** A node ran in this run, so the app's quit lets go of whatever it may still hold. */
  get hasRun(): boolean {
    return this.ran;
  }

  /** A bot is using this computer through Clawtrate right now: the node stops with the app. */
  get inUse(): boolean {
    return this.computer?.use != null;
  }

  private patch(pane: Partial<ThisMacPane>): void {
    this.ctx.set({ ...this.ctx.get(), ...pane });
  }

  /**
   * Read again what the row says: at start, at each hello, when the app comes back to the front.
   * Starts the node once set up, on this computer's gateway only; stops it otherwise.
   */
  async refresh(): Promise<void> {
    const url = this.ctx.gatewayHere();
    const hands = url ? this.ctx.host.hands() : null;
    if (!url || !hands) {
      this.stopNode();
      return this.patch({ status: "unavailable", bot: null });
    }
    if (this.nodeUrl !== null && this.nodeUrl !== url) this.stopNode();
    const turn = ++this.turn;
    const status = await hands.status().catch(() => null);
    if (turn !== this.turn) return;
    // A helper that won't serve this app (not its signed build) leaves the row as it was.
    if (!status) return this.patch({ status: "unavailable", bot: null });
    this.wanted ||= (await this.ctx.storage.get(THIS_MAC_SET_UP_KEY)) === "1";
    if (turn !== this.turn) return;
    if (!this.wanted) return this.patch({ status: "off" });
    if (!status.screen) return this.patch({ status: "needs-screen" });
    if (!this.ctx.host.accessibility(false)) return this.patch({ status: "needs-accessibility" });
    if (this.node) return this.patch({ status: this.inUse ? "working" : "awake" });
    await this.pair(url);
  }

  /** The row's one press: set up, ask for a missing permission, or pair again. */
  async press(): Promise<void> {
    const pane = this.ctx.get();
    const hands = this.ctx.host.hands();
    const url = this.ctx.gatewayHere();
    if (!hands || !url) return;
    switch (pane.status) {
      case "off":
      case "failed":
        this.wanted = true;
        this.patch({ status: "setting-up" });
        if (pane.status === "failed") await this.ctx.host.signer.reset();
        break;
      case "needs-screen": {
        // macOS asks once; after a refusal it opens nothing, so the place in Settings is opened.
        const asked = await hands.ask().catch(() => ({ screen: false }));
        if (!asked.screen) this.ctx.host.openSettings("screen");
        break;
      }
      case "needs-accessibility":
        if (!this.ctx.host.accessibility(true)) this.ctx.host.openSettings("accessibility");
        break;
      default:
        return;
    }
    // A grant reaches a process started after it: the next read asks a fresh helper.
    hands.close();
    const fresh = this.ctx.host.hands();
    if (pane.status === "off" || pane.status === "failed") {
      const status = await fresh?.status().catch(() => null);
      if (status && !status.screen) await fresh!.ask().catch(() => {});
      if (!this.ctx.host.accessibility(false)) this.ctx.host.accessibility(true);
    }
    await this.refresh();
  }

  private async pair(url: string): Promise<void> {
    const setUp = (await this.ctx.storage.get(THIS_MAC_SET_UP_KEY)) === "1";
    let code: string | null = null;
    if (!setUp) {
      if (!this.ctx.canAdmin()) return this.patch({ status: "needs-admin" });
      // Never while this app's own pairing or a scope request of its own waits: the next refresh.
      if (this.ctx.pairingWaits()) return this.patch({ status: "setting-up" });
      this.patch({ status: "setting-up" });
      code = await this.ctx.nodeCode(url);
      if (!code) return this.patch({ status: "failed" });
    }
    this.startNode(url, code);
  }

  private startNode(url: string, setupCode: string | null): void {
    const createSocket = this.ctx.createSocket(url);
    const hands = this.ctx.host.hands();
    if (!createSocket || !hands) return this.patch({ status: "unavailable" });
    this.computer = new ThisComputer({
      hands,
      ownPids: () => this.ctx.host.ownPids(),
      onUse: (use) => this.used(use),
      onPermission: (missing) => {
        if (missing)
          this.patch({ status: missing === "screen" ? "needs-screen" : "needs-accessibility" });
      },
    });
    this.nodeUrl = url;
    this.ran = true;
    const turn = this.turn;
    const timer = setTimeout(() => {
      if (turn === this.turn && this.ctx.get().status === "setting-up")
        this.patch({ status: "failed" });
    }, NODE_START_MS);
    this.node = (this.ctx.startNode ?? startComputerNode)({
      url,
      createSocket,
      signer: this.ctx.host.signer,
      storage: this.ctx.storage,
      displayName: "Clawtrate on this Mac",
      version: this.ctx.host.version,
      computer: this.computer,
      generation: `${Date.now()}`,
      ...(setupCode ? { setupCode } : {}),
      onState: (state) => {
        if (state === "connected") {
          clearTimeout(timer);
          void this.ctx.storage.set(THIS_MAC_SET_UP_KEY, "1");
          this.patch({ status: this.inUse ? "working" : "awake" });
        } else if (state === "pairing-refused") {
          clearTimeout(timer);
          this.stopNode();
          void this.ctx.storage.delete(THIS_MAC_SET_UP_KEY);
          this.patch({ status: "failed", bot: null });
        }
      },
    });
  }

  private used(use: ComputerUse | null): void {
    if (!use) {
      this.ctx.host.onUse(null);
      if (this.node) this.patch({ status: "awake", bot: null });
      return;
    }
    // The node's calls name no task: the one task running a `computer` step is its task.
    const tasks = this.ctx.computerTasks();
    const bot = tasks.length === 1 ? tasks[0]!.bot : null;
    this.ctx.host.onUse({ bot });
    this.patch({ status: "working", bot });
  }

  /**
   * The pill's Stop: ends the use at once (nothing more of it is posted, what it held is let go),
   * then stops its task the way the app's own Stop does, when exactly one task is running a
   * `computer` step. Returns that task's key, or null when it can't be told.
   */
  stop(): Promise<string | null> {
    this.stopping ??= (async () => {
      const tasks = this.ctx.computerTasks();
      await this.computer?.stop();
      const task = tasks.length === 1 ? tasks[0]! : null;
      if (task) await this.ctx.stopTask(task.key).catch(() => {});
      return task?.key ?? null;
    })().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private stopNode(): void {
    // What a use held is let go before the node goes (ThisComputer.close); quitting waits for it.
    if (this.computer) this.releasing = Promise.all([this.releasing, this.computer.close()]);
    this.node?.stop();
    this.node = null;
    this.nodeUrl = null;
    this.computer = null;
    this.ctx.host.onUse(null);
  }

  /**
   * The app leaves this gateway (another one chosen, a disconnect, a stop): its node ends first,
   * the use stopped and what it held let go. The next hello reads the row again.
   */
  leave(): void {
    this.turn++;
    this.stopNode();
    if (this.ctx.get().status !== "unavailable") this.patch({ status: "unavailable", bot: null });
  }

  /** The app quits: every node of this run stops and lets go of what it held. */
  async close(): Promise<void> {
    this.turn++;
    this.stopNode();
    await this.releasing.catch(() => {});
    this.ctx.host.hands()?.close();
  }
}

/**
 * The one read for "a bot is using this computer through Clawtrate right now": the node stops
 * with the app, so a screen that says bots keep working while Clawtrate updates leaves that out.
 */
export function thisComputerInUse(state: { computer?: { thisMac: ThisMacPane } }): boolean {
  return state.computer?.thisMac.status === "working";
}
