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

import type { ComputerUse, Hands, InvokedCall, NodeClose, NodeRefusal } from "./computer-node.ts";
import { REFUSAL_KINDS, startComputerNode, ThisComputer } from "./computer-node.ts";
import type { DeviceSigner, KeyValueStore, WebSocketFactory } from "./host.ts";
import type { ClawtrateState } from "./types.ts";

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
  /**
   * The pill: shown while a bot uses this computer, its Stop calls `stop`. For a pill it puts up,
   * it returns true once the pill is on the screen, false if it closed first; the use's input
   * waits for that.
   */
  onUse(use: { bot: string | null } | null): Promise<boolean> | void;
  version: string;
};

/** A task, and its bot's name. */
export type ComputerTask = { key: string; bot: string | null };

/**
 * What ties a use of this computer to a task, as the node itself knows it: the task key the
 * gateway's call carried, when it carried one, and this node's own id, which the gateway's tool
 * names as the node of each `computer` call it made (its result's `details.node`).
 */
export type UseTie = {
  sessionKey: string | null;
  nodeId: string;
  /** When this use began: a `computer` step answered before it belongs to another use. */
  since: number;
};

export type ThisMacContext = {
  host: ThisMacHost;
  storage: KeyValueStore;
  /** This app runs on the gateway's own computer (local connect's proof), with its address. */
  gatewayHere(): string | null;
  /** That gateway's own id, by which the person's yes is kept; its address stands in without one. */
  gatewayId?(): string | null;
  /** The proved sockets to that gateway. */
  createSocket(url: string): WebSocketFactory | null;
  canAdmin(): boolean;
  /** This app's own pairing or a scope request of its own waits on the gateway. */
  pairingWaits(): boolean;
  /** A node-only setup code (`device.pair.setupCode`), from this app's admin connection. */
  nodeCode(url: string): Promise<string | null>;
  /**
   * The one task this use belongs to: the task the call named, or else the one task whose running
   * run's latest `computer` call the gateway sent to this node. Null when nothing ties it, or when
   * more than one does.
   */
  tiedTask(tie: UseTie): ComputerTask | null;
  stopTask(key: string): Promise<void>;
  set(pane: ThisMacPane): void;
  get(): ThisMacPane;
  /** Tests give a double; otherwise the node of computer-node.ts. */
  startNode?: typeof startComputerNode;
  /** The set-up's own account of itself, in `THIS_MAC_NOTES`'s words only, for the app's log. */
  note?(words: ThisMacNote): void;
};

/**
 * Every note the set-up writes to the app's log: fixed words, never a key, address or the
 * gateway's own text; the one number is a socket's close code (`closeNote`). The packaged walk
 * (e2e-packaged/first-run/this-mac.ts) publishes those it finds (`isThisMacNote`), nothing else.
 */
export const THIS_MAC_NOTES = [
  "the row's press starts the set-up",
  "the helper did not answer",
  "the helper reads Screen Recording as granted",
  "the helper reads Screen Recording as missing",
  "the helper reads Accessibility as granted",
  "the helper reads Accessibility as missing",
  "the helper reads posting events as granted",
  "the helper reads posting events as missing",
  "the app reads Accessibility as granted",
  "the app reads Accessibility as missing",
  "the app's own pairing or a scope request waits",
  "nothing of the app's own pairing waits",
  "this connection doesn't hold admin",
  "the node's setup code was made",
  "the node's setup code was not made",
  "the node starts with its setup code",
  "the node starts on its saved pairing",
  "the node has no proved socket",
  "the node's socket opened",
  "the node could not make its connect",
  "the gateway confirmed the node's pairing",
  "the gateway waits for an approval of the node's pairing",
  "the gateway refused the node's pairing",
  "the node's connection closed",
  "the gateway did not confirm the node's pairing in 30 seconds",
  "a bot took the computer",
  "the bot's use of the computer ended",
] as const;
type CloseNote =
  `the node's socket closed before the gateway answered: by ${NodeClose["by"]}, code ${number}, its connect ${"sent" | "not sent"}`;
type InvokeNote =
  | `the gateway invoked ${string}`
  | `the node answered ${string}`
  | `the node refused ${string}: ${string}, ${NodeRefusal["kind"]}`;
export type ThisMacNote = (typeof THIS_MAC_NOTES)[number] | CloseNote | InvokeNote;

const invokeNote = ({ command, action }: InvokedCall, answer: null | "answered" | NodeRefusal) => {
  const call = action === null ? command : `${command} ${action}`;
  return (
    answer === null
      ? `the gateway invoked ${call}`
      : answer === "answered"
        ? `the node answered ${call}`
        : `the node refused ${call}: ${answer.code}, ${answer.kind}`
  ) as InvokeNote;
};

const CALL = "(screen\\.snapshot|another command|computer\\.act (?:[a-z_]{1,32}|another action))";
const KIND = `(${REFUSAL_KINDS.map((kind) => kind.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
const INVOKED = new RegExp(`^(the gateway invoked|the node answered) ${CALL}$`);
const REFUSED = new RegExp(`^the node refused ${CALL}: [A-Z][A-Z_]{2,40}, ${KIND}$`);

const closeNote = ({ by, code, connectSent }: NodeClose): CloseNote =>
  `the node's socket closed before the gateway answered: by ${by}, code ${Math.trunc(code)}, its connect ${connectSent ? "sent" : "not sent"}`;

/** One of the set-up's notes, word for word. */
export function isThisMacNote(words: string): boolean {
  return (
    (THIS_MAC_NOTES as readonly string[]).includes(words) ||
    /^the node's socket closed before the gateway answered: by the (node|gateway), code \d{1,4}, its connect (sent|not sent)$/.test(
      words,
    ) ||
    INVOKED.test(words) ||
    REFUSED.test(words)
  );
}

/**
 * Saved for a gateway once the node first paired with it: the node then starts with the app, for
 * that gateway only. Not a credential.
 */
export const thisMacSetUpKey = (gateway: string) => `thisMac:setUp:${encodeURIComponent(gateway)}`;

/** The gateways a run keeps the person's yes for in memory; the oldest goes past this. */
export const MAX_WANTED_GATEWAYS = 16;

/** A pairing refused for this long is not retried by itself. */
const NODE_START_MS = 30_000;

export class ThisMac {
  private readonly ctx: ThisMacContext;
  private computer: ThisComputer | null = null;
  private node: { stop(): void } | null = null;
  /** The gateway the node runs for: it stops when that is no longer this computer's. */
  private nodeUrl: string | null = null;
  /**
   * The gateways the person pressed set-up for, or whose set-up was done: refresh carries those on.
   * A refusal takes its gateway out; only a press there puts it back.
   */
  private readonly wanted = new Set<string>();
  /** The gateway the node runs for, as the person's yes is kept (`gatewayOf`). */
  private nodeGateway: string | null = null;
  /** Counts the app leaving a gateway or quitting: a pairing begun before either starts nothing. */
  private leaves = 0;
  /** The pairing under way: one at a time, whatever reads the row meanwhile. */
  private pairing: Promise<void> | null = null;
  /** The current use, and when it began. */
  private useBegan: { executionId: string; at: number } | null = null;
  private turn = 0;
  private stopping: Promise<string | null> | null = null;
  /** Every node of this run letting go of what it held: quitting waits for all of them. */
  private releasing: Promise<unknown> = Promise.resolve();
  /** A node ran in this run: quitting asks it to let go, whatever the row says now. */
  private ran = false;
  /** The gateway confirmed the node's pairing on its connection now: only then is it Awake. */
  private connected = false;
  /** This node's own id, read from its key when it starts. */
  private nodeId: string | null = null;
  private lastNote: ThisMacNote | null = null;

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

  /** A note for the app's log; one said just before is not said again. */
  private note(words: ThisMacNote): void {
    if (words === this.lastNote) return;
    this.lastNote = words;
    this.ctx.note?.(words);
  }

  /** The person's yes for a gateway, the newest last, at most `MAX_WANTED_GATEWAYS`. */
  private want(gateway: string): void {
    this.wanted.delete(gateway);
    this.wanted.add(gateway);
    for (const oldest of this.wanted) {
      if (this.wanted.size <= MAX_WANTED_GATEWAYS) break;
      this.wanted.delete(oldest);
    }
  }

  /** How the person's yes for a gateway is kept: by its id, else its address. */
  private gatewayOf(url: string): string {
    return this.ctx.gatewayId?.() ?? url;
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
    const gateway = this.gatewayOf(url);
    // A node runs for one gateway: another one at this address stops it.
    if (this.nodeGateway !== null && this.nodeGateway !== gateway) this.stopNode();
    if (!status) {
      if (this.wanted.has(gateway)) this.note("the helper did not answer");
      return this.patch({ status: "unavailable", bot: null });
    }
    if ((await this.ctx.storage.get(thisMacSetUpKey(gateway))) === "1") this.want(gateway);
    if (turn !== this.turn) return;
    // A set-up this gateway refused stays "Couldn't set up" until its press.
    if (!this.wanted.has(gateway))
      return this.patch({ status: this.ctx.get().status === "failed" ? "failed" : "off" });
    const appAccessibility = this.ctx.host.accessibility(false);
    if (!this.node) {
      this.note(`the helper reads Screen Recording as ${status.screen ? "granted" : "missing"}`);
      this.note(
        `the helper reads Accessibility as ${status.accessibility ? "granted" : "missing"}`,
      );
      this.note(`the helper reads posting events as ${status.postEvent ? "granted" : "missing"}`);
      this.note(`the app reads Accessibility as ${appAccessibility ? "granted" : "missing"}`);
    }
    if (!status.screen) return this.patch({ status: "needs-screen" });
    // What the helper itself reports counts: Accessibility, and posting events, as it posts them.
    if (!status.accessibility || !status.postEvent || !appAccessibility)
      return this.patch({ status: "needs-accessibility" });
    if (this.node) return this.patch({ status: this.readyWord() });
    // One pairing at a time: a refresh while one is under way waits for it, and starts none.
    this.pairing ??= this.pair(url, gateway).finally(() => (this.pairing = null));
    await this.pairing;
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
        this.note("the row's press starts the set-up");
        this.want(this.gatewayOf(url));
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

  /** Awake or Working once the gateway confirmed the pairing; Setting up until then. */
  private readyWord(): ThisMacStatus {
    return !this.connected ? "setting-up" : this.inUse ? "working" : "awake";
  }

  private async pair(url: string, gateway: string): Promise<void> {
    // Never while this app's own pairing or a scope request of its own waits, on any start, a
    // saved set-up's included: the next refresh.
    if (this.ctx.pairingWaits()) {
      this.note("the app's own pairing or a scope request waits");
      return this.patch({ status: "setting-up" });
    }
    this.note("nothing of the app's own pairing waits");
    // After each wait: still this gateway, the app hasn't left it, and no node is held.
    const leaves = this.leaves;
    const still = () =>
      leaves === this.leaves &&
      this.ctx.gatewayHere() === url &&
      this.node === null &&
      this.wanted.has(gateway);
    const setUp = (await this.ctx.storage.get(thisMacSetUpKey(gateway))) === "1";
    if (!still()) return;
    let code: string | null = null;
    if (!setUp) {
      if (!this.ctx.canAdmin()) {
        this.note("this connection doesn't hold admin");
        return this.patch({ status: "needs-admin" });
      }
      this.patch({ status: "setting-up" });
      code = await this.ctx.nodeCode(url);
      if (!still()) return;
      this.note(code ? "the node's setup code was made" : "the node's setup code was not made");
      if (!code) return this.patch({ status: "failed" });
    }
    this.startNode(url, gateway, code);
  }

  private startNode(url: string, gateway: string, setupCode: string | null): void {
    // Never a second node: the one held is the one Stop and quit reach.
    if (this.node) return;
    const createSocket = this.ctx.createSocket(url);
    const hands = this.ctx.host.hands();
    if (!createSocket) this.note("the node has no proved socket");
    if (!createSocket || !hands) return this.patch({ status: "unavailable" });
    this.note(
      setupCode ? "the node starts with its setup code" : "the node starts on its saved pairing",
    );
    this.computer = new ThisComputer({
      hands,
      ownPids: () => this.ctx.host.ownPids(),
      onUse: (use) => this.used(use),
      onCall: (use) => this.used(use),
      onPermission: (missing) => {
        if (missing)
          this.patch({ status: missing === "screen" ? "needs-screen" : "needs-accessibility" });
      },
    });
    this.nodeUrl = url;
    this.nodeGateway = gateway;
    this.ran = true;
    // A helper that dies ends the use at once: the pill comes down, and what was held is let go on
    // a fresh helper.
    this.unwatch = hands.onGone?.(() => void this.computer?.close()) ?? null;
    void this.ctx.host.signer.loadIdentity().then(({ deviceId }) => (this.nodeId = deviceId));
    // Kept by this node, whatever reads the row meanwhile (the app brought to the front, a hello):
    // a node the gateway never confirms ends, and the row says so.
    const timer = setTimeout(() => {
      if (this.node !== node || this.connected) return;
      this.note("the gateway did not confirm the node's pairing in 30 seconds");
      // Not asked again by itself: a saved set-up starts again with the app, a new one by a press.
      this.wanted.delete(gateway);
      this.stopNode();
      this.patch({ status: "failed", bot: null });
    }, NODE_START_MS);
    /** The gateway answered this node's pairing on its connection now. */
    let answered = false;
    const node = (this.ctx.startNode ?? startComputerNode)({
      url,
      createSocket,
      signer: this.ctx.host.signer,
      storage: this.ctx.storage,
      displayName: "Clawtrate on this Mac",
      version: this.ctx.host.version,
      computer: this.computer,
      generation: `${Date.now()}`,
      ...(setupCode ? { setupCode } : {}),
      onInvoke: (command, answer) => this.note(invokeNote(command, answer)),
      onState: (state, closed) => {
        if (state === "socket-open") {
          answered = false;
          this.note("the node's socket opened");
        } else if (state === "connect-unmade") {
          this.note("the node could not make its connect");
        } else if (state === "connected") {
          answered = true;
          this.note("the gateway confirmed the node's pairing");
          clearTimeout(timer);
          this.connected = true;
          void this.ctx.storage.set(thisMacSetUpKey(gateway), "1");
          this.patch({ status: this.readyWord() });
        } else if (state === "closed") {
          this.note(answered || !closed ? "the node's connection closed" : closeNote(closed));
          this.connected = false;
          if (this.node) this.patch({ status: "setting-up" });
        } else {
          answered = true;
          this.note(
            state === "pairing-waits"
              ? "the gateway waits for an approval of the node's pairing"
              : "the gateway refused the node's pairing",
          );
          clearTimeout(timer);
          this.stopNode();
          // This gateway's yes ends here: a new pairing with it is the person's press to start.
          this.wanted.delete(gateway);
          void this.ctx.storage.delete(thisMacSetUpKey(gateway));
          this.patch({ status: "failed", bot: null });
        }
      },
    });
    this.node = node;
  }

  /** The task this use is tied to (`ThisMacContext.tiedTask`), or null. */
  private tied(use: ComputerUse | null): ComputerTask | null {
    if (!use || this.nodeId === null || this.useBegan?.executionId !== use.executionId) return null;
    return this.ctx.tiedTask({
      sessionKey: use.sessionKey,
      nodeId: this.nodeId,
      since: this.useBegan.at,
    });
  }

  private used(use: ComputerUse | null): Promise<boolean> | void {
    if (use && this.useBegan?.executionId !== use.executionId)
      this.useBegan = { executionId: use.executionId, at: Date.now() };
    if (!use) {
      this.useBegan = null;
      if (this.ctx.get().status === "working") this.note("the bot's use of the computer ended");
      this.ctx.host.onUse(null);
      if (this.node) {
        // Working ends; a permission found missing during the use stays said. Then the state is
        // read again, so the row says what is true now.
        const status = this.ctx.get().status;
        this.patch(status === "working" ? { status: this.readyWord(), bot: null } : { bot: null });
        void this.refresh();
      }
      return;
    }
    // The pill names a bot only once the use is tied to its task; until then, "a bot".
    const bot = this.tied(use)?.bot ?? null;
    if (this.ctx.get().status === "working" && this.ctx.get().bot === bot) return;
    if (this.ctx.get().status !== "working") this.note("a bot took the computer");
    const pillUp = this.ctx.host.onUse({ bot });
    this.patch({ status: "working", bot });
    return pillUp;
  }

  /**
   * The pill's Stop: ends the use at once (nothing more of it is posted, what it held is let go),
   * then stops its task the way the app's own Stop does, when the use is tied to one
   * (`ThisMacContext.tiedTask`). Returns that task's key, or null when nothing ties it.
   */
  stop(): Promise<string | null> {
    this.stopping ??= (async () => {
      const task = this.tied(this.computer?.use ?? null);
      await this.computer?.stop();
      if (task) await this.ctx.stopTask(task.key).catch(() => {});
      return task?.key ?? null;
    })().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  /** Stops listening for the helper's end: set while a node runs. */
  private unwatch: (() => void) | null = null;

  private stopNode(): void {
    this.unwatch?.();
    this.unwatch = null;
    // What a use held is let go before the node goes (ThisComputer.close); quitting waits for it.
    if (this.computer) this.releasing = Promise.all([this.releasing, this.computer.close()]);
    this.node?.stop();
    this.node = null;
    this.connected = false;
    this.nodeUrl = null;
    this.nodeGateway = null;
    this.computer = null;
    this.ctx.host.onUse(null);
  }

  /**
   * The app leaves this gateway (another one chosen, a disconnect, a stop): its node ends first,
   * the use stopped and what it held let go. The next hello reads the row again.
   */
  leave(): void {
    this.turn++;
    this.leaves++;
    this.stopNode();
    if (this.ctx.get().status !== "unavailable") this.patch({ status: "unavailable", bot: null });
  }

  /** The app quits: every node of this run stops and lets go of what it held. */
  async close(): Promise<void> {
    this.turn++;
    this.leaves++;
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

/**
 * The task a use of this computer belongs to (`ThisMacContext.tiedTask`): the task its call named,
 * when the app follows it; or else the one task whose running run's latest `computer` call
 * answered since this use began the gateway's tool sent to this node, as that call's result names
 * it (`details.node`). A call answered before belongs to another use, so a task that used this
 * computer earlier is never taken for the one using it now. Null when nothing ties the use to a
 * task, or when more than one task does.
 */
export function tiedTaskOf(
  state: Pick<ClawtrateState, "transcripts" | "bots">,
  tie: UseTie,
): ComputerTask | null {
  const task = (key: string) => {
    const agentId = /^agent:([^:]+):/.exec(key)?.[1];
    return { key, bot: state.bots.find((bot) => bot.id === agentId)?.name ?? null };
  };
  if (tie.sessionKey && state.transcripts[tie.sessionKey]) return task(tie.sessionKey);
  const keys = Object.entries(state.transcripts).flatMap(([key, transcript]) => {
    const run = transcript.runs.find(
      (each) => each.state === "running" || each.state === "waiting",
    );
    const last = run?.steps.findLast(
      (step) =>
        step.toolName === "computer" &&
        step.details &&
        step.endedAt !== null &&
        step.endedAt >= tie.since,
    );
    return last?.details?.node === tie.nodeId ? [key] : [];
  });
  return keys.length === 1 ? task(keys[0]!) : null;
}
