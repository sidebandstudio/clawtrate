// The Work pane's Computer tab on fixed data, for the fixture and the visual
// checks: the engine's own `ComputerViews`, answered by a scripted computer
// plugin instead of a gateway, and a page drawn here as the stream's frames.
// Everything is invented. The address picks how the scripted plugin answers:
//
//   &computer=noplugin|unconfigured|unused|closed|ended|tabclosed|browsergone|
//             draining|control|busy|unsettled|conflict|stuck|active|elsewhere|
//             releasefail|releaseunknown|complexquestion|offline|nodeunknown|desktop|watching|
//             conflict-window|conflict-ends|tabsunknown|laterquestion|complexlater|resized|
//             machinefirstfail (the first machine read fails as a whole, later ones answer)
//             nopluginfailed (no plugin; the task's last four browser calls failed alike)
//             viewfail (the plugin refuses to open a view of the tab: the view can't be shown)
//             nopluginempty (no plugin; the task has no browser or command action)
//             desktopfail (the gateway's desktop isn't available, and preparing it fails)
//             desktopidle (the gateway's desktop is only idle: not prepared, no reason given)
//             desktophold (as desktopfail, but the prepare answers only on releasePrepare(); reads
//               meanwhile find it idle, and after desktopUp() they find it available)
//             desktoprefused (the gateway's desktop isn't available, and the prepare is refused)
//             desktopholdok (the prepare answers only on releasePrepare(), and works; reads
//               meanwhile find the desktop not available, with a reason, and answer only on
//               releaseReads(); a node Otto's task names besides media-box is read as connected)
//             (desktopfail and desktoprefused: as the gateway does, a read after a prepare finds the
//               desktop not available with no reason)
//             nopluginemptydesktop (no plugin, no action; the gateway's desktop isn't available)
//             nopluginemptyfail (no plugin, no action; the first machine read fails as a whole)
//             native (no plugin; the gateway's own browser route, and this device holds admin)
//             nativeneedsadmin (no plugin; the gateway's own browser route, and no admin here)
//             (complexlater: complexquestion with laterquestion's later answered card)
//             (resized: typed text makes the page half as wide, in a frame that can't be decoded)
//   &desktop=off|signin|password|live|working|unreachable|needsadmin|same
//                     the gateway's own computer (its hello lists `desktop.observe`): Host Desktop
//                     off, on and asking for the computer's Apple account or its VNC password
//                     (the fixture takes any but "wrong"), on and watched (a `computer`
//                     call running, for working), unreachable, this device without admin, or this
//                     app on the gateway's own computer. The picture is the scripted desktop's.
//   &thismac=off|settingup|needsscreen|needsaccessibility|failed|needsadmin|awake|working
//                     this Mac for the bot (`this-mac.ts`): the row on the gateway's own computer,
//                     in that state; working is Juniper's. The row's press shows its few words.
//   &takerace=grant   a grant that arrives after the take was cancelled
//   &access=read      a read-only connection
//
// The scenes themselves (watching, the full view, control) are reached by
// clicking, as a person would; the address only decides the plugin's answers.

import {
  ComputerViews,
  initialComputerState,
  noThisMac,
  RawTable,
  browserUse,
  finishRun,
  newRun,
  readCommandPlace,
  settleQuestionsOfEndedRuns,
  utf8Bytes,
  type ClawtrateState,
  type ComputerState,
  type DesktopSignIn,
  type QuestionCard,
  type Run,
  type Step,
  type ThisMacStatus,
  type Transcript,
  type WebSocketLike,
} from "@clawtrate/core";
import { vncResponse } from "../../../../packages/core/src/des.ts";
import { OPEN_TASK } from "./data.ts";
import {
  desktopSession,
  type DesktopSession,
} from "../../../../tools/dev-gateway/src/scripted-desktop.ts";

export const COMPUTER_STATES = [
  "noplugin",
  "unconfigured",
  "unused",
  "closed",
  "watching",
  "ended",
  "tabclosed",
  "browsergone",
  "viewfail",
  "draining",
  "control",
  "busy",
  "unsettled",
  "conflict",
  "conflict-window",
  "conflict-ends",
  "stuck",
  "stuck-refused",
  "active",
  "elsewhere",
  "elsewhere-taking",
  "releasefail",
  "complexreleasefail",
  "complexreleaseslow",
  "tabslater",
  "tabsfail",
  "controlended",
  "controldropped",
  "releaseunknown",
  "complexquestion",
  "offline",
  "nodeunknown",
  "machinefail",
  "desktop",
  "tabsunknown",
  "laterquestion",
  "complexlater",
  "resized",
  "machinefirstfail",
  "nopluginfailed",
  "nopluginempty",
  "desktopfail",
  "desktopidle",
  "desktophold",
  "desktoprefused",
  "desktopholdok",
  "nopluginemptydesktop",
  "nopluginemptyfail",
  "native",
  "nativeneedsadmin",
] as const;
export type ComputerMode = (typeof COMPUTER_STATES)[number];

export const DESKTOP_STATES = [
  "off",
  "signin",
  "password",
  "live",
  "working",
  "unreachable",
  "needsadmin",
  "same",
] as const;
export type DesktopMode = (typeof DESKTOP_STATES)[number];

export const THIS_MAC_STATES = {
  off: "off",
  settingup: "setting-up",
  needsscreen: "needs-screen",
  needsaccessibility: "needs-accessibility",
  failed: "failed",
  needsadmin: "needs-admin",
  awake: "awake",
  working: "working",
} as const;

export type ComputerParams = {
  mode: ComputerMode | null;
  desktop: DesktopMode | null;
  thisMac: ThisMacStatus | null;
  firstWatch: boolean;
  takeRace: boolean;
  readOnly: boolean;
};

export function computerParams(params: URLSearchParams): ComputerParams {
  const mode = params.get("computer");
  return {
    mode: (COMPUTER_STATES as readonly string[]).includes(mode ?? "")
      ? (mode as ComputerMode)
      : null,
    desktop: (DESKTOP_STATES as readonly string[]).includes(params.get("desktop") ?? "")
      ? (params.get("desktop") as DesktopMode)
      : null,
    thisMac: THIS_MAC_STATES[params.get("thismac") as keyof typeof THIS_MAC_STATES] ?? null,
    firstWatch: params.get("firstwatch") === "1",
    takeRace: params.get("takerace") === "grant",
    readOnly: params.get("access") === "read",
  };
}

/** Juniper's research task, whose run uses the browser and waits on the person. */
export const COMPUTER_TASK = "agent:clawtrate-main-bot:ebook-apps";
export const FIXTURE_VIEWER = "fixture-viewer";
const MINUTE = 60_000;
const TABS = [
  {
    targetId: "T1A2B3C4D5E6F708192A3B4C5D6E7F80",
    title: "Your account",
    url: "https://library.example/account",
  },
  {
    targetId: "T9F8E7D6C5B4A39281706F5E4D3C2B1A",
    title: "Lending apps",
    url: "https://shelfwise.example/apps",
  },
];

function step(
  callId: string,
  toolName: string,
  title: string,
  at: number,
  status: Step["status"],
  args: Record<string, unknown>,
  details: Record<string, unknown> | null,
): Step {
  return {
    id: `tool:${callId}`,
    kind: "tool",
    title,
    toolName,
    toolCallId: callId,
    status,
    startedAt: at,
    endedAt: status === "running" ? null : at + 1200,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    args,
    ...(details ? { details } : {}),
    ...(toolName === "exec" ? { commandBearing: true } : {}),
  };
}

function question(now: number, runId: string, complex: boolean): QuestionCard {
  const options = [
    { index: 0, label: "I'm done", description: "I signed in. Carry on.", value: null },
    { index: 1, label: "Skip", description: "Check the holds another way.", value: null },
  ];
  return {
    id: "ask_library_sign_in",
    runId,
    status: "pending",
    questions: [
      {
        id: "q1",
        header: "Sign in",
        question: "Sign in to your library account, then hand the browser back.",
        options,
        optionsOmitted: 0,
        multiSelect: complex,
        allowsOther: true,
      },
    ],
    createdAt: now - MINUTE,
    expiresAt: now + 14 * MINUTE,
    answers: null,
    submitting: false,
    error: null,
    raw: null,
    ordinary: true,
    sent: null,
    settledBy: [],
  };
}

/** The runs and the question the Computer scenes add to Juniper's research task and Otto's disk task. */
export function withComputerRuns(
  transcripts: Record<string, Transcript>,
  now: number,
  params: ComputerParams,
): Record<string, Transcript> {
  if (params.mode === null) return transcripts;
  const out = { ...transcripts };
  const own = out[COMPUTER_TASK];
  if (own && params.desktop === "working") {
    const run = newRun(
      "fixture-desktop-1",
      { state: "running", origin: "gateway", bound: true },
      now - MINUTE,
    );
    run.steps = [
      step("c1", "computer", "Computer", now - 20_000, "running", { action: "screenshot" }, null),
    ];
    out[COMPUTER_TASK] = { ...own, runs: [...own.runs, run] };
  }
  const research = out[COMPUTER_TASK];
  if (
    research &&
    params.mode !== "unused" &&
    params.mode !== "nopluginempty" &&
    params.mode !== "nopluginemptydesktop" &&
    params.mode !== "nopluginemptyfail"
  ) {
    const active = params.mode === "active";
    const run = newRun(
      "fixture-computer-1",
      { state: active ? "running" : "waiting", origin: "gateway", bound: true },
      now - 3 * MINUTE,
    );
    run.steps = [
      step(
        "b1",
        "browser",
        "Browser",
        now - 2 * MINUTE,
        "done",
        { action: "open", url: TABS[0]!.url },
        { ok: true },
      ),
      step(
        "b2",
        "browser",
        "Browser",
        now - 100_000,
        "done",
        { action: "act", kind: "type", ref: "search" },
        { ok: true },
      ),
      // Four calls in a row that couldn't reach the browser, as a gateway without it set up says.
      ...(params.mode === "nopluginfailed"
        ? [70_000, 60_000, 50_000, 40_000].map((ago, i) =>
            step(
              `f${i + 1}`,
              "browser",
              "Browser",
              now - ago,
              "failed",
              { action: "open", url: TABS[1]!.url },
              {
                error:
                  "Can't reach the browser control service. Run `browser doctor` and check the logs.",
              },
            ),
          )
        : []),
      ...(active
        ? [
            step(
              "b3",
              "browser",
              "Browser",
              now - 10_000,
              "running",
              { action: "open", url: TABS[1]!.url },
              null,
            ),
          ]
        : []),
    ];
    const complex =
      params.mode === "complexquestion" ||
      params.mode === "complexreleasefail" ||
      params.mode === "complexreleaseslow" ||
      params.mode === "complexlater";
    const asking = active ? [] : [question(now, run.id, complex)];
    // A question asked after the pending one and already answered: its card comes later.
    if (params.mode === "laterquestion" || params.mode === "complexlater")
      asking.push({
        ...question(now, run.id, false),
        id: "ask_holds_checked",
        status: "answered",
        createdAt: now - 20_000,
        answers: { q1: ["Skip"] },
        questions: [
          {
            id: "q1",
            header: "Holds",
            question: "Check the holds page too?",
            options: [
              { index: 0, label: "Yes", description: null, value: null },
              { index: 1, label: "Skip", description: null, value: null },
            ],
            optionsOmitted: 0,
            multiSelect: false,
            allowsOther: false,
          },
        ],
      });
    out[COMPUTER_TASK] = {
      ...research,
      runs: [...research.runs, run],
      questions: [...research.questions, ...asking],
      live: { runId: run.id, text: "" },
    };
  }
  const disk = out[OPEN_TASK];
  if (disk) {
    const run: Run = newRun(
      "fixture-computer-2",
      { state: "completed", origin: "history", bound: true },
      now - 20 * MINUTE,
    );
    run.steps = [
      step(
        "x1",
        "exec",
        "Run a command",
        now - 19 * MINUTE,
        "done",
        { command: "du -sh /var/lib/*" },
        { exitCode: 0, durationMs: 6200, nodeId: "media-box" },
      ),
      step(
        "x2",
        "exec",
        "Run a command",
        now - 14 * MINUTE,
        "done",
        { command: "mv /var/lib/transcode-cache /var/lib/transcode-cache.old" },
        { exitCode: 0, durationMs: 400, nodeId: "media-box" },
      ),
    ];
    out[OPEN_TASK] = { ...disk, runs: [...disk.runs, run] };
  }
  return out;
}

// The page the bot's browser shows ----------------------------------------------------------

const PAGE = { width: 1280, height: 720 };

/** A frame as the plugin sends it: the 4-byte length, the JSON header, the JPEG. */
async function drawPage(tab: number, typed: string, scale = 1): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(PAGE.width * scale, PAGE.height * scale);
  const c = canvas.getContext("2d")!;
  // The gateway's own screencast sends the picture asked for (960 × 540): the page drawn smaller.
  c.scale(scale, scale);
  const font = (size: number, weight = 400) => `${weight} ${size}px "Figtree Variable", sans-serif`;
  if (tab === 1) {
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, 1280, 720);
    c.fillStyle = "#1f3b2c";
    c.fillRect(0, 0, 1280, 72);
    c.fillStyle = "#ffffff";
    c.font = font(26, 600);
    c.fillText("Shelfwise", 48, 46);
    for (let i = 0; i < 3; i++) {
      c.fillStyle = "#f0f0ee";
      c.beginPath();
      c.roundRect(48, 120 + i * 170, 1184, 140, 16);
      c.fill();
      c.fillStyle = "#c9cbc6";
      c.fillRect(80, 150 + i * 170, 380 - i * 60, 22);
      c.fillStyle = "#dedfdb";
      c.fillRect(80, 190 + i * 170, 620, 14);
    }
  } else {
    c.fillStyle = "#f7f5f0";
    c.fillRect(0, 0, 1280, 720);
    c.fillStyle = "#24425f";
    c.fillRect(0, 0, 1280, 80);
    c.fillStyle = "#ffffff";
    c.font = font(28, 600);
    c.fillText("Riverbend Library", 48, 50);
    c.fillStyle = "#cfd8e3";
    c.font = font(18);
    c.fillText("Catalog   Events   Account", 900, 50);
    c.fillStyle = "#ffffff";
    c.strokeStyle = "#e1ddd3";
    c.beginPath();
    c.roundRect(440, 150, 400, 430, 18);
    c.fill();
    c.stroke();
    c.fillStyle = "#1d1f22";
    c.font = font(26, 600);
    c.fillText("Sign in to your account", 480, 210);
    c.fillStyle = "#55575b";
    c.font = font(16);
    c.fillText("Library card number", 480, 262);
    c.fillText("PIN", 480, 356);
    c.lineWidth = 2;
    c.strokeStyle = typed ? "#24425f" : "#c8c3b6";
    c.strokeRect(480, 274, 320, 48);
    c.strokeStyle = "#c8c3b6";
    c.strokeRect(480, 368, 320, 48);
    c.fillStyle = "#1d1f22";
    c.font = `18px "JetBrains Mono Variable", monospace`;
    c.fillText(typed, 496, 305);
    c.fillStyle = "#24425f";
    c.beginPath();
    c.roundRect(480, 448, 320, 52, 26);
    c.fill();
    c.fillStyle = "#ffffff";
    c.font = font(18, 600);
    c.fillText("Sign in", 606, 481);
  }
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  const header = new TextEncoder().encode(
    JSON.stringify({
      url: TABS[tab]!.url,
      cssWidth: PAGE.width,
      cssHeight: PAGE.height,
      scrollX: 0,
      scrollY: 0,
      ts: Date.now() / 1000,
    }),
  );
  const out = new Uint8Array(4 + header.length + jpeg.length);
  new DataView(out.buffer).setUint32(0, header.length);
  out.set(header, 4);
  out.set(jpeg, 4 + header.length);
  return out;
}

// The scripted plugin ---------------------------------------------------------------------------

type Refusal = Error & { gatewayCode: string; details: { reason: string } };
const refuse = (code: string, reason: string): Refusal =>
  Object.assign(new Error(reason.replace(/_/g, " ")), { gatewayCode: code, details: { reason } });
const forever = new Promise<never>(() => {});
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const GEN = (n: number) => n.toString(16).padStart(32, "0");

/**
 * The engine on the fixture's state, answered by the scripted plugin. `get`
 * and `set` are the fixture's state; `commands` answers the Computer tab's
 * bridge commands as a viewer's session would.
 */
export function computerFixture(
  params: ComputerParams,
  now: number,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
) {
  const mode = params.mode;
  const native = mode === "native" || mode === "nativeneedsadmin";
  let typed = "";
  let takes = 0;
  /** Takes the engine has applied as refused because the bot is still acting (`refusals`). */
  let refusals = 0;
  let releases = 0;
  let tabReads = 0;
  let shownTab = 0;
  let prepared = false;
  /** A prepare was asked for: the gateway retires a desktop whose prepare failed, reason and all. */
  let probed = false;
  let machineReads = 0;
  /** `desktophold`: the prepare still out, its answer waiting; and whether the desktop came up. */
  let heldPrepare: (() => void) | null = null;
  /** `desktopholdok`: the reads made while the prepare is out, their answers waiting. */
  const heldReads: Array<() => void> = [];
  let preparing = false;
  let desktopUp = false;
  /** `conflict-ends`: the other request on the tab ends a moment after the take is refused. */
  let conflictEnded = false;
  const sockets = new Set<FakeStream>();
  const generation = { current: "" };

  // The gateway's own computer (`&desktop=`): Host Desktop's setting, and the sign-in it asked for.
  const desktop = params.desktop;
  let hostDesktop = desktop !== null && desktop !== "off";
  let signIn: DesktopSignIn | null = null;

  const engine: ComputerViews = new ComputerViews({
    request: (method, p) => answer(method, (p ?? {}) as Record<string, unknown>),
    openStream: (url) => {
      if (url.includes("/desktop/observe?")) return new FakeDesktop();
      const socket = new FakeStream();
      sockets.add(socket);
      void socket.run();
      return socket;
    },
    // The fixture's stream sends no challenge: nothing is ever signed here.
    sign: async () => "",
    gatewayUrl: () => get().connection.gatewayUrl,
    canWrite: () => get().connection.canWrite,
    online: () => get().connection.status === "connected",
    now: () => Date.now(),
    get: () =>
      get().computer ?? {
        plugin: null,
        native: null,
        takeable: null,
        desktop: null,
        control: [],
        panes: {},
        thisMac: noThisMac,
      },
    // The native scenes: admin already held, or not, whatever the connection's tier says.
    canAdmin: () =>
      native
        ? mode === "native"
        : desktop !== null
          ? desktop !== "needsadmin"
          : get().connection.canAdmin,
    sameComputer: () => desktop === "same",
    signIns: {
      load: async () => signIn,
      save: async (next) => {
        signIn = next;
      },
      clear: async () => {
        signIn = null;
      },
    },
    set: (computer: ComputerState) => set({ ...get(), computer }),
    pendingQuestion: (key) =>
      get().transcripts[key]?.questions.find((q) => q.status === "pending") ?? null,
    questionStatus: (key, id) =>
      get().transcripts[key]?.questions.find((q) => q.id === id)?.status ?? null,
    withdraw: () => {},
    answer: async (key, id, answers) => {
      await wait(300);
      const t = get().transcripts[key];
      if (!t?.questions.some((question) => question.id === id && question.status === "pending"))
        throw new Error("The question is no longer pending.");
      // The option the person chose, by its label, as the gateway records it.
      const chosen = (q: QuestionCard) =>
        Object.fromEntries(
          Object.entries(answers).map(([itemId, list]) => {
            const item = q.questions.find((each) => each.id === itemId);
            return [
              itemId,
              list.map((answer) =>
                typeof answer === "string"
                  ? answer
                  : (item?.options.find((option) => option.index === answer.option)?.label ??
                    String(answer.option)),
              ),
            ];
          }),
        );
      set({
        ...get(),
        transcripts: {
          ...get().transcripts,
          [key]: {
            ...t,
            questions: t.questions.map((q) =>
              q.id === id ? { ...q, status: "answered" as const, answers: chosen(q) } : q,
            ),
          },
        },
      });
    },
    // The conversation's Stop, played: each run stopping, then its own end (or, for
    // `stuck-refused`, the gateway's refusal, which puts it back as it was).
    stopTask: async (key) => {
      const runIds = (get().transcripts[key]?.runs ?? [])
        .filter((run) => run.state === "running" || run.state === "waiting")
        .map((run) => run.id);
      const update = (change: (run: Run) => Run) => {
        const t = get().transcripts[key];
        if (!t) return;
        const runs = t.runs.map((run) => (runIds.includes(run.id) ? change(run) : run));
        const { questions } = settleQuestionsOfEndedRuns({ ...t, runs });
        set({
          ...get(),
          transcripts: {
            ...get().transcripts,
            [key]: {
              ...t,
              runs,
              questions,
            },
          },
        });
      };
      update((run) => ({ ...run, state: "stopping", stopRequestedAt: Date.now() }));
      await wait(200);
      if (mode === "stuck-refused")
        update((run) => ({
          ...run,
          state: "waiting",
          stopRequestedAt: null,
          stopError: "The gateway refused to stop this run.",
        }));
      else
        setTimeout(() => {
          const ctx = { sessionKey: key, now: Date.now(), raw: new RawTable() };
          update((run) => finishRun(run, "stopped", ctx));
        }, 1200);
      return { runIds, aborted: null };
    },
    log: () => {},
  });
  // This Mac for the bot (`&thismac=`): the row's state, as this-mac.ts would have written it.
  if (params.thisMac)
    set({
      ...get(),
      computer: {
        ...(get().computer ?? initialComputerState),
        thisMac: { status: params.thisMac, bot: params.thisMac === "working" ? "Juniper" : null },
      },
    });

  const event = (state: string, gen: string, reason?: string) =>
    engine.controlEvent({
      agentId: "clawtrate-main-bot",
      profile: "bot-juniper",
      targetId: TABS[shownTab]!.targetId,
      holder: state === "draining" || state === "granted" ? "user" : "bot",
      state,
      generation: gen,
      ...(reason ? { reason } : {}),
    });

  async function answer(method: string, p: Record<string, unknown>): Promise<unknown> {
    await wait(120);
    switch (method) {
      // The gateway's own computer (`&desktop=`).
      case "config.get":
        return {
          hash: hostDesktop ? "on" : "off",
          valid: true,
          config: { desktop: { host: { enabled: hostDesktop, port: 19209 } } },
          configRevisionHash: "r",
          appliedConfigHash: "r",
        };
      case "config.patch":
        hostDesktop = true;
        return { ok: true };
      case "desktop.observe":
        if (desktop === "unreachable") throw refuse("UNAVAILABLE", "desktop_unavailable");
        // A Mac asks for its account once: on the first press, or already asking.
        if ((desktop === "signin" || desktop === "off") && !signIn)
          throw Object.assign(new Error("macOS account credentials are required"), {
            gatewayCode: "INVALID_REQUEST",
            details: { code: "DESKTOP_CREDENTIALS_REQUIRED", auth: "ard-account" },
          });
        return {
          transport: "rfb",
          // An invented ticket of the gateway's shape (48 hex).
          wsPath: `/desktop/observe?token=${"0123abcd".repeat(6)}`,
          expiresAtMs: Date.now() + 60_000,
          control: p.control === true,
          ...(desktop === "password"
            ? { auth: "vnc-password" }
            : { auth: "ard-account", preauthenticated: true }),
        };
      case "desktop.release":
        return { released: true };
      // The gateway's own browser route (native scenes): the task's tab, and a ticket for it.
      case "browser.request": {
        if (!native) throw new Error("unknown method: browser.request");
        if (p.method === "GET" && p.path === "/tabs")
          return { running: true, tabs: [{ ...TABS[0]!, type: "page" }] };
        if (p.method === "POST" && p.path === "/screencast") {
          const token = "0".repeat(48);
          return {
            token,
            wsPath: `/browser/screencast?token=${token}`,
            expiresAtMs: Date.now() + 60_000,
            targetId: (p.body as Record<string, unknown>).targetId,
            url: TABS[0]!.url,
          };
        }
        throw new Error("unscripted browser request");
      }
      case "clawtrate-computer.tabs": {
        if (mode === "unconfigured") throw refuse("UNAVAILABLE", "bot_not_configured");
        const key = String(p.sessionKey ?? "");
        if (!key.startsWith("agent:clawtrate-main-bot:"))
          throw Object.assign(new Error("policy"), {
            gatewayCode: "FORBIDDEN",
            details: { code: "SESSION_RESOURCE_TOOL_POLICY" },
          });
        if (mode === "closed")
          return {
            agentId: "clawtrate-main-bot",
            profile: "bot-juniper",
            browser: "running",
            tabs: [],
          };
        // The plugin's list timed out: it couldn't look (`tabslater`: every read after the first).
        tabReads += 1;
        // `tabsfail`: every read after the first is refused.
        if (mode === "tabsfail" && tabReads > 1) throw refuse("UNAVAILABLE", "plugin_busy");
        if (mode === "tabsunknown" || (mode === "tabslater" && tabReads > 1))
          return {
            agentId: "clawtrate-main-bot",
            profile: "bot-juniper",
            browser: "not-running",
            reason: "discovery_timeout",
            tabs: [],
          };
        return {
          agentId: "clawtrate-main-bot",
          profile: "bot-juniper",
          browser: "running",
          tabs: TABS.map((tab, i) => ({
            ...tab,
            lease:
              mode === "elsewhere" && i === 0
                ? { state: "granted", mine: false }
                : mode === "elsewhere-taking" && i === 0
                  ? { state: "draining", mine: false }
                  : (mode === "conflict" ||
                        mode === "conflict-window" ||
                        mode === "conflict-ends") &&
                      i === shownTab &&
                      takes > 0 &&
                      !conflictEnded
                    ? { state: "draining", mine: mode === "conflict-window" }
                    : generation.current && i === shownTab
                      ? { state: "granted", mine: true }
                      : null,
          })),
        };
      }
      case "clawtrate-computer.view.open": {
        if (mode === "viewfail") throw refuse("UNAVAILABLE", "view_unavailable");
        shownTab = TABS.findIndex((tab) => tab.targetId === p.targetId);
        return {
          streamId: "fixture-stream",
          wsPath: "/clawtrate-computer/stream?ticket=fixture-ticket-never-shown",
          expiresAtMs: Date.now() + 60_000,
          renewWithinMs: 20_000,
          targetId: p.targetId,
        };
      }
      case "clawtrate-computer.view.renew":
        return {
          ok: true,
          renewWithinMs: 20_000,
          streamRenewed: true,
          leaseRenewed: generation.current !== "" && p.generation === generation.current,
        };
      case "clawtrate-computer.control.take": {
        if (
          (mode === "elsewhere" || mode === "elsewhere-taking") &&
          p.targetId === TABS[0]!.targetId
        )
          throw refuse("UNAVAILABLE", "control_held");
        if (
          mode === "conflict" ||
          mode === "conflict-window" ||
          (mode === "conflict-ends" && !conflictEnded)
        ) {
          // Another request is draining on the tab; in `conflict-ends` it ends after a moment.
          takes += 1;
          if (mode === "conflict-ends")
            setTimeout(() => {
              conflictEnded = true;
              event("busy", "c".repeat(32), "bot-still-acting");
            }, 1500);
          throw refuse("UNAVAILABLE", "control_held");
        }
        takes += 1;
        const gen = GEN(takes);
        event("draining", gen);
        if (mode === "draining") return forever;
        await wait(params.takeRace ? 1500 : 700);
        const activeCall = mode === "active" && browserUse(get().transcripts[COMPUTER_TASK]).active;
        if (activeCall || mode === "busy" || mode === "stuck" || mode === "stuck-refused")
          return {
            state: "busy",
            reason: "the bot is still acting in this browser",
            cause: "bot-still-acting",
            runningCalls: 1,
            generation: gen,
          };
        if (mode === "unsettled")
          return {
            state: "busy",
            reason: "the bot's browser is still loading a page",
            cause: "browser-not-quiet",
            runningCalls: 0,
            generation: gen,
          };
        generation.current = gen;
        event("granted", gen);
        // `controldropped`: the connection drops soon after the grant; the lease is unknown.
        if (mode === "controldropped") setTimeout(() => engine.connectionLost(), 600);
        // `controlended`: the stream ends soon after the grant, while control is still held.
        if (mode === "controlended")
          setTimeout(() => {
            for (const socket of [...sockets]) socket.end(4006);
          }, 600);
        return {
          state: "granted",
          generation: gen,
          renewWithinMs: 20_000,
          targetId: p.targetId,
          guarantee: [
            "Input from the person reaches the page.",
            "New browser calls from this bot are refused while control is held.",
            "Work the bot had already started can still affect the page.",
          ],
        };
      }
      case "clawtrate-computer.control.release": {
        releases += 1;
        if ((mode === "releasefail" || mode === "complexreleasefail") && releases === 1)
          throw refuse("FORBIDDEN", "not_holder");
        if (mode === "releaseunknown" && releases === 1) return forever;
        // `complexreleaseslow`: the hand-back is confirmed 3 s after it is asked.
        if (mode === "complexreleaseslow") await wait(3_000);
        const gen = String(p.generation);
        if (gen === generation.current) generation.current = "";
        event("released", gen);
        return { state: "released", generation: gen, targetId: p.targetId };
      }
      case "clawtrate-computer.input": {
        if (p.kind === "text") {
          typed += String(p.text);
          for (const socket of sockets)
            void (mode === "resized" ? socket.undrawable() : socket.frame());
        }
        return { ok: true };
      }
      default:
        throw new Error(`${method} is not scripted`);
    }
  }

  /** The plugin's stream, as the engine's socket sees it. */
  /** The scripted desktop's picture, as the gateway gives it once it signed in on the computer. */
  class FakeDesktop implements WebSocketLike {
    readyState = 0;
    binaryType = "arraybuffer";
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    private session: DesktopSession | null = null;
    constructor() {
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({});
        // Begun once open: what it says first would otherwise be lost.
        this.session = desktopSession({
          start: "version",
          // A still picture: the scenes are compared with their baselines.
          tick: 3,
          // The computer's own VNC password sign-in, which the app does; any password is taken.
          ...(desktop === "password"
            ? {
                password: {
                  challenge: new Uint8Array(16),
                  // Every password but "wrong".
                  check: (answer: Uint8Array) =>
                    !vncResponse(utf8Bytes("wrong"), new Uint8Array(16)).every(
                      (byte, i) => byte === answer[i],
                    ),
                  // After the refusal it sent: bytes go on the next turn too.
                  close: () => setTimeout(() => this.close(), 0),
                },
              }
            : {}),
          // On the next turn, as a network delivers it.
          send: (bytes) => {
            const data = bytes.slice().buffer;
            setTimeout(() => {
              if (this.readyState === 1) this.onmessage?.({ data });
            }, 0);
          },
        });
      }, 0);
    }
    send(data: string): void {
      this.session?.receive(data as unknown as Uint8Array);
    }
    close(): void {
      this.readyState = 3;
    }
  }

  class FakeStream implements WebSocketLike {
    readyState = 1;
    binaryType = "arraybuffer";
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    send(): void {}
    close(): void {
      this.readyState = 3;
      sockets.delete(this);
    }
    async run(): Promise<void> {
      await wait(250);
      if (this.readyState !== 1) return;
      const tab = TABS[shownTab]!;
      this.onmessage?.({
        data: JSON.stringify({
          type: "ready",
          targetId: tab.targetId,
          url: tab.url,
          title: tab.title,
        }),
      });
      await this.frame();
      if (mode === "ended" || mode === "tabclosed" || mode === "browsergone") {
        // Long enough for a check to open the full view on its picture first, on a slow machine.
        await wait(2_500);
        if (this.readyState !== 1) return;
        this.readyState = 3;
        sockets.delete(this);
        this.onclose?.({
          code: mode === "tabclosed" ? 4004 : mode === "browsergone" ? 1011 : 4006,
          reason: "",
        });
      }
    }
    end(code: number): void {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      sockets.delete(this);
      this.onclose?.({ code, reason: "" });
    }
    async frame(): Promise<void> {
      const bytes = await drawPage(shownTab, typed, native ? 0.75 : 1);
      if (this.readyState === 1) this.onmessage?.({ data: bytes.buffer });
    }
    /** A frame of a page half as wide whose picture can't be decoded: it is never drawn. */
    async undrawable(): Promise<void> {
      const header = new TextEncoder().encode(
        JSON.stringify({
          url: TABS[shownTab]!.url,
          cssWidth: PAGE.width / 2,
          cssHeight: PAGE.height / 2,
          scrollX: 0,
          scrollY: 0,
          ts: Date.now() / 1000,
        }),
      );
      const jpeg = [0xff, 0xd8, 1, 2, 3, 4, 0xff, 0xd9];
      const out = new Uint8Array(4 + header.length + jpeg.length);
      new DataView(out.buffer).setUint32(0, header.length);
      out.set(header, 4);
      out.set(jpeg, 4 + header.length);
      if (this.readyState === 1) this.onmessage?.({ data: out.buffer });
    }
  }

  const desktopMethods = desktop === null ? [] : ["desktop.observe", "desktop.release"];
  engine.hello([
    ...desktopMethods,
    ...(native
      ? ["browser.request"]
      : mode === "noplugin" ||
          mode === "nopluginfailed" ||
          mode === "nopluginempty" ||
          mode === "nopluginemptydesktop" ||
          mode === "nopluginemptyfail"
        ? []
        : // As on a development instance, where the plugin offers taking control too.
          [
            "clawtrate-computer.tabs",
            "clawtrate-computer.control.take",
            "clawtrate-computer.control.release",
            "clawtrate-computer.input",
          ]),
  ]);
  void now;

  return {
    engine,
    /** Take control as the viewer's session does; a refusal counts once the pane shows it. */
    take: async (viewer: string) => {
      await engine.take(viewer);
      if (get().computer?.panes[viewer]?.control.status === "busy") refusals += 1;
    },
    /** How many takes the pane has shown refused as busy: a check waits for this, not a timer. */
    refusals: () => refusals,
    /** Machine facts the scripted gateway gives for `readMachine`; `probe` prepares its desktop. */
    machine: (key: string, probe: boolean, nodes: string[] = []) => {
      // `machinefail`: the first read answers, every later one fails as a whole.
      machineReads += 1;
      if (mode === "machinefail" && machineReads > 1) throw new Error("The gateway didn't answer.");
      if ((mode === "machinefirstfail" || mode === "nopluginemptyfail") && machineReads === 1)
        throw new Error("The gateway didn't answer.");
      if (probe) probed = true;
      if (probe && mode === "desktoprefused")
        throw new Error("The gateway refused to prepare its desktop.");
      if (probe && (mode === "desktophold" || mode === "desktopholdok")) {
        preparing = true;
        const answer = facts(key, probe, nodes);
        return new Promise<typeof answer>((resolve) => {
          heldPrepare = () => resolve(answer);
        });
      }
      // What the gateway found when asked, given only once the check lets it through.
      if (mode === "desktopholdok" && heldPrepare) {
        const answer = facts(key, probe, nodes);
        return new Promise<typeof answer>((resolve) => {
          heldReads.push(() => resolve(answer));
        });
      }
      if (probe) prepared = true;
      return facts(key, probe, nodes);
    },
    /** `desktophold`: the prepare that is out answers. */
    releasePrepare: () => {
      if (mode === "desktopholdok") desktopUp = true;
      heldPrepare?.();
      heldPrepare = null;
    },
    /** `desktophold`: later reads find the desktop available. */
    desktopUp: () => {
      desktopUp = true;
    },
    /** `desktopholdok`: the reads held while the prepare was out answer; how many there were. */
    releaseReads: () => {
      const held = heldReads.splice(0);
      for (const each of held) each();
      return held.length;
    },
  };

  function facts(key: string, probe: boolean, named: string[]) {
    const otto = key.startsWith("agent:otto:");
    const others =
      otto && mode === "desktopholdok"
        ? Object.fromEntries(
            named
              .filter((id) => id !== "media-box")
              .map((id) => [
                id,
                {
                  nodeId: id,
                  name: id,
                  connected: true,
                  lastSeenAtMs: Date.now() - 20_000,
                  lastSeenReason: null,
                  stats: null,
                },
              ]),
          )
        : {};
    return {
      // As the gateway reads it: Otto's own node; Juniper sets nothing, so the gateway chooses.
      setting: readCommandPlace(
        otto
          ? {
              agents: {
                entries: { otto: { tools: { exec: { host: "node", node: "media-box" } } } },
              },
            }
          : {},
        otto ? "otto" : "clawtrate-main-bot",
        [],
      ),
      nodes: otto
        ? {
            "media-box":
              mode === "nodeunknown"
                ? ("unknown" as const)
                : {
                    nodeId: "media-box",
                    name: "media-box",
                    connected: mode !== "offline",
                    lastSeenAtMs:
                      mode === "offline" ? Date.now() - 30 * MINUTE : Date.now() - 40_000,
                    lastSeenReason: mode === "offline" ? "while going to sleep" : null,
                    stats:
                      mode === "offline"
                        ? null
                        : {
                            cpuCount: 4,
                            loadAverage: 0.6,
                            memoryTotalBytes: 8 * 1024 ** 3,
                            memoryFreeBytes: 3.1 * 1024 ** 3,
                            diskTotalBytes: 2 * 1024 ** 4,
                            diskAvailableBytes: 780 * 1024 ** 3,
                            updatedAtMs: Date.now() - 2 * MINUTE,
                          },
                  },
            ...others,
          }
        : {},
      sharedWith: otto ? { "media-box": ["Pip"] } : {},
      desktop:
        mode === "desktop"
          ? { available: prepared, error: prepared ? null : "No display is attached." }
          : mode === "desktophold"
            ? probe
              ? {
                  available: false,
                  error: "DESKTOP_START_FAILED: The display didn't start in time.",
                }
              : desktopUp
                ? { available: true, error: null }
                : preparing
                  ? { available: false, error: null }
                  : { available: false, error: "No display is attached." }
            : mode === "desktopholdok"
              ? probe || desktopUp
                ? { available: true, error: null }
                : { available: false, error: "No display is attached." }
              : mode === "desktopfail" ||
                  mode === "desktoprefused" ||
                  mode === "nopluginemptydesktop"
                ? {
                    available: false,
                    // What the prepare itself answered: a code, a reason, and a command to run. A
                    // read after a prepare finds the desktop retired, with no reason.
                    error: probe
                      ? "DESKTOP_START_FAILED: The display didn't start in time. Run `desktop restart` to try again."
                      : probed
                        ? null
                        : "No display is attached.",
                  }
                : mode === "desktopidle"
                  ? { available: false, error: null }
                  : null,
      readAt: Date.now(),
    };
  }
}
