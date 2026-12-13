// A bridge that serves fixed state, for development and the visual tests. It
// implements the same ClawtrateBridge the desktop and web hosts do, holds
// everything in memory, and never opens a socket or makes a request.

import { otherComputerAnswer } from "./other-computer.ts";
import { onThisMac, phoneWifiAnswer } from "./phone-wifi.ts";
import { taskModelAnswer, withTaskModels } from "./task-model.ts";
import { holdableTimers } from "./timers.ts";
import { claudeCodeFixture } from "./claude-code.ts";
import { fixtureRoutines, routineCommands, type RoutineParams } from "./routines.ts";
import {
  applyApprovalResolved,
  applyQuestionResolved,
  beginDecision,
  beginReadback,
  decisionRefusal,
  decisionText,
  endDecision,
  endReadback,
  defaultApprovalInstructions,
  FULL_SCOPES,
  INTERACTIVE_SCOPES,
  INSTALL_OPENCLAW_VERSION,
  SETUP_TOKEN_METHOD,
  initialState,
  MAX_RAW_ENTRY_CHARS,
  noteSent,
  readbackPending,
  resolveRequest,
  markQuestion,
  PAIRING_ENDED,
  GATEWAY_CHANGED_MESSAGE,
  cleanGatewayName,
  handedFileList,
  type ApprovalCard,
  type BridgeCommand,
  type BridgeResultFor,
  type ClaudeCodeCheck,
  type ClaudeCodeMade,
  type ClaudeCodeMove,
  type ClawtrateBridge,
  noDesktopUpdates,
  HostReplyLost,
  type ClawtrateState,
  type ConnectionState,
  type DeviceDecision,
  type DeviceListRead,
  type DeviceRequest,
  type DeviceRequestsState,
  type HostInfo,
  type PhoneCodeAnswer,
  type PhoneCodeRead,
  type PairedDevicesRead,
  type PhoneCodeRemoval,
  type SetupCodeRead,
  type RunRawRead,
  type TaskActivity,
  type Transcript,
  hasUnsettledWork,
  gatewayStamp,
  NOT_OPEN_IN_VIEW,
  DISCOVERY_NOT_READY,
  cleanJob,
  NEEDS_A_JOB,
  sameStamp,
  helpChecks,
  initialSetupState,
  notRunCause,
  type BotFacts,
  type ConnectAttempt,
  repairOutcome,
  type HelpRead,
  type SetupState,
  initialComputerState,
} from "@clawtrate/core";
import {
  CARD_SCENES,
  cardScene,
  isCardScene,
  questionEvent,
  wholeApproval,
  type CardSceneName,
  type DecisionMode,
} from "./cards.ts";
import {
  FAILING_TASK,
  OPEN_TASK,
  fixtureBots,
  fixtureTasks,
  MAIN_BOT,
  fixtureTranscripts,
  withTaskStates,
} from "./data.ts";
import { FILE_COMMANDS, fileAnswers, withFileRuns, type FileParams } from "./files.ts";
import {
  accountCommand,
  fixtureAccounts,
  NO_ACCOUNT_PARAMS,
  withAccess,
  type AccountParams,
} from "./accounts.ts";
import { machineCommands, NO_MACHINE_PARAMS, type MachineParams } from "./machines.ts";
import { FIXTURE_T3_URL, t3CodeCommands } from "./t3-code.ts";
import { botDeleteCommands, NO_BOT_DELETE_PARAMS, type BotDeleteParams } from "./bot-delete.ts";
import { botCopyCommands, exportSave, NO_BOT_COPY_PARAMS, type BotCopyParams } from "./bot-copy.ts";
import {
  FAILED_EVENT,
  LIVE_SCENES,
  liveCommand,
  liveScene,
  longItems,
  type LiveScene,
} from "./live.ts";
import { emptyTranscript, isRailScene, RAIL_SCENES, railCommands, railScene } from "./rail.ts";
import { ACTION_SCENES, actionScene, earlierLoaded, isActionScene } from "./actions.ts";
import {
  isPictureScene,
  PICTURE_SCENES,
  pictureAnswers,
  pictureScene,
  sentPictureAnswers,
} from "./pictures.ts";
import { BOT_NAME_SCENES, botNameCommand, botNameScene, isBotNameScene } from "./bot-name.ts";
import { updateRunCommand, updateRunScene } from "./openclaw-update.ts";
import {
  BOT_FILE_SCENES,
  botFileAnswer,
  botFileSave,
  botFileScene,
  isBotFileScene,
  type SavedFile,
} from "./bot-files.ts";
import { BOT_PAGE_SCENES, botPageAnswer, botPageScene, isBotPageScene } from "./bot-pages.ts";
import {
  computerFixture,
  FIXTURE_VIEWER,
  withComputerRuns,
  type ComputerParams,
} from "./computer.ts";
import {
  isSetupState,
  REFUSED_RECONNECT,
  setupCommand,
  setupInfo,
  SETUP_STATES,
  SETUP_STEPS,
} from "./setup.ts";
import { removalFixture, type RemovalParam } from "./removal.ts";
import { checkInCommands, fixtureCheckIns, type CheckInParams } from "./check-ins.ts";
import { memoryCommands } from "./memory.ts";
import { voiceCommands, type VoiceParams } from "./voice.ts";
import { guidesCommands } from "./guides.ts";
import { NO_SKILLS_PARAMS, skillsCommands, type SkillsParams } from "./skills.ts";
import { fixtureUsage, NO_USAGE_PARAMS, usageCommand, type UsageParams } from "./usage.ts";
import {
  fixtureGatewaySettings,
  gatewaySettingsCommand,
  type SettingsParam,
} from "./gateway-settings.ts";
import {
  NO_SEARCH_PARAMS,
  searchCommands,
  searchHistories,
  withMessageIds,
  type SearchParams,
} from "./search.ts";

export const FIXTURE_INFO: HostInfo = {
  kind: "web",
  version: "0.1.0",
  devGateway: { url: "ws://127.0.0.1:19001" },
  deviceName: "Clawtrate Web",
  t3CodeAddress: FIXTURE_T3_URL,
};

export const GATEWAY_URL = "ws://127.0.0.1:18789";
/** Connect a phone's code in the fixture: plainly made up, not the shape of a real one. */
export const FIXTURE_PHONE_CODE = "made-up-code-for-pictures-only";
/** The fixture gateway's identity, as `gateway.identity.get` would give it. Invented. */
export const GATEWAY_ID = "6f3b0d2e9a41c7f58e2d4b1a0c9e7f3d5b8a2c4e6f1d0b9a8c7e5f4d3b2a1c0e";
const DEVICE_ID = "a41c9e02f7d84b19c6e2";

/** Every scene the fixture can show, by the name used in `?scene=`. */
export const SCENES = [
  "main",
  "connect",
  "connect-error",
  "connecting",
  "pairing",
  "reconnecting",
  "reconnecting-unloaded",
  "restarting",
  "restart-late",
  "offline",
  "offline-long-address",
  "catching-up",
  "synced",
  "sync-pending",
  "sync-failed",
  "refresh-failed",
  "load-failed",
  "loading",
  "discovery-error",
  "discovering",
  "empty",
  "partial",
  "zero-tasks",
  "first-bot",
  "first-bot-zero",
  "task-states",
  "protocol-mismatch",
  "pairing-ended",
  "connect-unreachable",
  "disconnected",
  "offline-unreachable",
  "offline-down",
  "help-refused",
  "help-attempts",
  "connect-full",
  "pairing-full",
  "access-narrowed",
  "access-offer",
  "access-plain",
  "access-plain-tailscale",
  "pairing-code",
  "device-request",
  "device-more",
  "device-more-settings",
  "phone-code",
  "devices-asking",
  "device-notice",
  ...LIVE_SCENES,
  ...RAIL_SCENES,
  ...ACTION_SCENES,
  ...PICTURE_SCENES,
  ...BOT_NAME_SCENES,
  ...BOT_FILE_SCENES,
  ...BOT_PAGE_SCENES,
] as const;

export type SceneName = (typeof SCENES)[number] | CardSceneName;

type Step = { after: number; change: (state: ClawtrateState) => ClawtrateState };

const connected: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: GATEWAY_URL,
  gatewayId: GATEWAY_ID,
  serverVersion: "2026.10.6",
  protocol: 4,
  scopes: ["operator.read"],
  deviceId: DEVICE_ID,
  paired: true,
  // The connection's hello count, as the client raises it at each hello.
  hello: 1,
  // What OpenClaw 2026.10.6 advertises by default: images 6 MiB, files the 25 MiB frame's
  // budget once base64-encoded (18.6 MiB), frames 25 MiB.
  sendLimits: {
    imageBytes: 6 * 1024 * 1024,
    fileBytes: 19_464_192,
    payloadBytes: 25 * 1024 * 1024,
    files: 20,
  },
};

function loaded(now: number): ClawtrateState {
  const bots = fixtureBots();
  return {
    connection: { ...connected, connectedAt: now - 1000 },
    discovery: {
      status: "ready",
      error: null,
      detail: null,
      partial: false,
      // The task list and the bot list were read on this connection, as the host stamps them.
      tasksRead: {
        gatewayId: connected.gatewayId,
        target: connected.target,
        connectedAt: now - 1000,
      },
      botsRead: {
        gatewayId: connected.gatewayId,
        target: connected.target,
        connectedAt: now - 1000,
      },
    },
    bots,
    tasksByBot: fixtureTasks(now, bots),
    transcripts: fixtureTranscripts(now, bots),
    unroutedApprovals: [],
    unroutedApprovalsOmitted: 0,
    creations: [],
    accounts: initialState.accounts,
    routines: initialState.routines,
    retention: initialState.retention,
  };
}

function idle(): ClawtrateState {
  return { ...initialState, connection: { ...initialState.connection, deviceId: DEVICE_ID } };
}

function pairing(): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "pairing",
      gatewayUrl: GATEWAY_URL,
      deviceId: DEVICE_ID,
      retryAt: Date.now() + 4000,
      pairing: {
        requestId: "5d2a90c4-1b7e-4f0a-9c3d-2e8f6a1b0c55",
        deviceId: DEVICE_ID,
        message: "pairing required",
        approveCommand: "openclaw devices approve 5d2a90c4-1b7e-4f0a-9c3d-2e8f6a1b0c55",
        // The words a real host shows for this address, from core.
        approveNote: defaultApprovalInstructions(
          GATEWAY_URL,
          "5d2a90c4-1b7e-4f0a-9c3d-2e8f6a1b0c55",
        ).note,
        requestedScopes: ["operator.read"],
      },
    },
  };
}

/** The waiting device's code, the same in the pairing scene and the approving sheet. Invented. */
const DEVICE_CODE = "K7QF-2MXA";
/** A waiting device as an admin connection lists it (`device-approval.ts`). Invented. */
const deviceRequest = (n: number, extra: Partial<DeviceRequest> = {}): DeviceRequest => ({
  requestId: `0c4f7a2e-91d3-4b6e-8a5f-${String(n).padStart(12, "0")}`,
  deviceId: `${n}e9b2d4f6a8c0e1f3b5d7a9c2e4f6b8d0a1c3e5f7b9d2a4c6e8f0b1d3a5c7e9f`.slice(0, 64),
  publicKey: "q3J8bW2xR5tY7uN0kP4sV6aD9fG1hL3zX8cB5nM2vQw",
  name: "Clawtrate Desktop",
  platform: "darwin",
  app: "gateway-client · ui",
  remoteIp: "203.0.113.7",
  origin: null,
  originDigest: null,
  roles: ["operator"],
  scopes: [...FULL_SCOPES],
  at: 1_000 + n,
  repair: false,
  paired: null,
  blocked: null,
  choices: ["4C7R-MZ2D", "9H3K-TQ8B", DEVICE_CODE, "WX5N-0PJ6"],
  spent: false,
  deciding: false,
  ...extra,
});
/** What a phone paired to read asks to add (F-621). */
const MORE_SCOPES = ["operator.read", "operator.write", "operator.approvals", "operator.questions"];
/** A phone already paired to read, asking for more (F-621). Invented. */
const moreRequest = (extra: Partial<DeviceRequest> = {}): DeviceRequest =>
  deviceRequest(1, {
    name: "Pip's phone",
    platform: "ios",
    app: "clawtrate-ios · ui",
    remoteIp: "192.0.2.41",
    scopes: [...MORE_SCOPES],
    repair: true,
    paired: { name: "Pip's phone", nameReported: true, scopes: ["operator.read"] },
    choices: [],
    ...extra,
  });
const deviceRequests = (change: Partial<DeviceRequestsState>): DeviceRequestsState => ({
  access: "admin",
  requests: [],
  omitted: 0,
  noticed: 0,
  prompt: null,
  error: null,
  listedOn: 1,
  approvals: 0,
  ...change,
});

/** The view the fixture's own page is; tests name any other view with `sendFrom`. */
const PAGE_VIEW = "page";

/**
 * A remote gateway refusing this device's token (#1756, F-677), its words with an address and an
 * email in them, as the client keeps a refusal's words: credentials out, addresses as said.
 * Everything here is made up, on documentation-only addresses.
 */
const REFUSED_URL = "wss://openclaw.example.com";
const REFUSED = {
  code: "AUTH_DEVICE_TOKEN_MISMATCH",
  message: `unauthorized: device token mismatch from ${["192", "0", "2", "44"].join(".")} for operator ${["pip", "example.com"].join("@")}`,
  hint: "Pair this device again from the gateway.",
};

const UNREACHABLE = {
  code: "UNREACHABLE",
  message: "Nothing answered at 127.0.0.1:18789.",
  hint: "Check that the gateway is running and that the address is right.",
};

/**
 * The failed attempts the client keeps, as `help-attempts` (F-688) has them: a
 * forward that stopped today, after a rejected pairing, a timeout and a refused token.
 */
const helpAttempts = (now: number): ConnectAttempt[] => [
  { at: now - 60_000, stage: "socket", kind: "not-listening", code: "ECONNREFUSED", close: 1006 },
  {
    at: now - 3 * 60_000,
    stage: "asked",
    kind: "refused",
    code: "PAIRING_REJECTED",
    close: 1000,
  },
  { at: now - 26 * 3_600_000, stage: "open", kind: "no-answer", code: null, close: 1008 },
  {
    at: now - 74 * 3_600_000,
    stage: "asked",
    kind: "credentials",
    code: "AUTH_DEVICE_TOKEN_MISMATCH",
    close: 1000,
  },
];

const withConnection = (state: ClawtrateState, change: Partial<ConnectionState>) => ({
  ...state,
  connection: { ...state.connection, ...change },
});

const reconnecting = (state: ClawtrateState) =>
  withConnection(state, { status: "reconnecting", retryAt: Date.now() + 4000 });

/**
 * Strictly increasing times, so "loaded after the latest connect" holds even
 * when a test fixes the page's clock.
 */
let tick = 0;
const stamp = () => Date.now() + (tick += 1);

/** The connection is back: what was loaded before is now out of date. */
const catchingUp = (state: ClawtrateState): ClawtrateState => ({
  ...withConnection(state, {
    status: "connected",
    retryAt: null,
    error: null,
    connectedAt: stamp(),
    hello: state.connection.hello + 1,
  }),
  discovery: { ...state.discovery, status: "loading" },
});

/** Bots and tasks have loaded again; open transcripts have not reloaded yet. */
const discovered = (state: ClawtrateState): ClawtrateState => ({
  ...state,
  discovery: {
    status: "ready",
    error: null,
    detail: null,
    partial: false,
    tasksRead: {
      gatewayId: state.connection.gatewayId,
      target: state.connection.target,
      connectedAt: state.connection.connectedAt,
    },
    botsRead: {
      gatewayId: state.connection.gatewayId,
      target: state.connection.target,
      connectedAt: state.connection.connectedAt,
    },
  },
});

/** Every transcript that did not fail has reloaded. */
const reloaded = (state: ClawtrateState): ClawtrateState => {
  const at = stamp();
  const transcripts = Object.fromEntries(
    Object.entries(state.transcripts).map(([key, transcript]) => [
      key,
      transcript.status === "error" ? transcript : { ...transcript, loadedAt: at },
    ]),
  );
  return { ...state, transcripts };
};

const caughtUp = (state: ClawtrateState): ClawtrateState => reloaded(discovered(state));

function failTranscript(state: ClawtrateState, key: string, keepItems: boolean): ClawtrateState {
  const transcript = state.transcripts[key];
  if (!transcript) return state;
  return {
    ...state,
    transcripts: {
      ...state.transcripts,
      [key]: {
        ...transcript,
        status: "error",
        items: keepItems ? transcript.items : [],
        live: null,
        error: "chat.history timed out after 15 seconds.",
      },
    },
  };
}

/** The scene's first state, and the changes that follow it. */
function scene(name: SceneName, now: number): { initial: ClawtrateState; steps: Step[] } {
  const base = loaded(now);
  if (isCardScene(name)) return { initial: cardScene(name, now).change(base), steps: [] };
  if (isRailScene(name)) return { initial: railScene(name, base, now), steps: [] };
  switch (name) {
    case "main":
      return { initial: base, steps: [] };
    case "connect":
      return { initial: idle(), steps: [] };
    // The packaged Mac app's address form, with a secure address typed (setup-effortless.md §2).
    case "connect-full":
      return {
        initial: withConnection(idle(), { gatewayUrl: "wss://gateway.example" }),
        steps: [],
      };
    // A first pairing at a secure address, waiting for the owner's one approval of all six.
    case "pairing-full": {
      const waiting = pairing();
      return {
        initial: withConnection(waiting, {
          gatewayUrl: "wss://gateway.example",
          pairing: {
            ...waiting.connection.pairing!,
            approveNote: defaultApprovalInstructions(
              "wss://gateway.example",
              waiting.connection.pairing!.requestId,
            ).note,
            requestedScopes: [...FULL_SCOPES],
          },
        }),
        steps: [],
      };
    }
    // A full pairing the gateway granted read alone (§8).
    case "access-narrowed":
      return {
        initial: withConnection(base, { gatewayUrl: "wss://gateway.example", fullPairing: true }),
        steps: [],
      };
    // Read-only at a plain ws:// address to another computer, where this device asked for read
    // (#1880): a LAN name, or a Tailscale address, where the way to full control is shown too.
    case "access-plain":
    case "access-plain-tailscale":
      return {
        initial: withConnection(base, {
          gatewayUrl:
            name === "access-plain"
              ? "ws://openclaw-box.lan:18789"
              : "ws://openclaw-box.tail1234.ts.net:18789",
          requestedScopes: ["operator.read"],
        }),
        steps: [],
      };
    // A device paired read-only before full control, offered it once (§6).
    // The waiting device's screen with its own code (§5); the other pairing scenes have none.
    case "pairing-code": {
      const waiting = pairing();
      return {
        initial: withConnection(waiting, {
          pairing: { ...waiting.connection.pairing!, code: DEVICE_CODE },
        }),
        steps: [],
      };
    }
    case "device-request":
      return {
        initial: {
          ...withConnection(base, {
            scopes: [...FULL_SCOPES],
            canWrite: true,
            canAnswer: true,
            canApprove: true,
            canAdmin: true,
            fullPairing: true,
          }),
          deviceRequests: deviceRequests({
            requests: [deviceRequest(1)],
            prompt: deviceRequest(1).requestId,
          }),
        },
        steps: [],
      };
    // F-621: a phone paired to read asks for more; `-settings`: it asks for the gateway's settings.
    case "device-more":
    case "device-more-settings": {
      const asked =
        name === "device-more"
          ? moreRequest()
          : moreRequest({
              scopes: [...MORE_SCOPES, "operator.admin"],
              blocked: "asks-settings",
            });
      return {
        initial: {
          ...withConnection(base, {
            scopes: [...FULL_SCOPES],
            canWrite: true,
            canAnswer: true,
            canApprove: true,
            canAdmin: true,
            fullPairing: true,
          }),
          deviceRequests: deviceRequests({ requests: [asked], prompt: asked.requestId }),
        },
        steps: [],
      };
    }
    // Connect a phone (F-506): an admin connection with nothing waiting yet.
    case "phone-code":
      return {
        initial: {
          ...withConnection(base, {
            scopes: [...FULL_SCOPES],
            canWrite: true,
            canAnswer: true,
            canApprove: true,
            canAdmin: true,
            fullPairing: true,
          }),
          deviceRequests: deviceRequests({}),
        },
        steps: [],
      };
    case "devices-asking":
      return {
        initial: {
          ...withConnection(base, {
            scopes: [...FULL_SCOPES],
            canWrite: true,
            canAnswer: true,
            canApprove: true,
            canAdmin: true,
            fullPairing: true,
          }),
          deviceRequests: deviceRequests({
            requests: [
              deviceRequest(3, { name: "Pixel 9", platform: "android", remoteIp: null }),
              deviceRequest(2, {
                name: "Work laptop",
                platform: "win32",
                remoteIp: "198.51.100.24",
              }),
              deviceRequest(1),
            ],
          }),
        },
        steps: [],
      };
    case "device-notice":
      return {
        initial: {
          ...withConnection(base, { scopes: ["operator.read", "operator.pairing"] }),
          deviceRequests: deviceRequests({ access: "notice", noticed: 1 }),
        },
        steps: [],
      };
    case "access-offer":
      return {
        initial: withConnection(base, { gatewayUrl: "wss://gateway.example", fullOffer: "offer" }),
        steps: [],
      };
    case "connect-error":
      return {
        initial: withConnection(idle(), {
          status: "error",
          gatewayUrl: GATEWAY_URL,
          error: {
            code: "ECONNREFUSED",
            message: "Nothing answered at 127.0.0.1:18789.",
            hint: "Check that the gateway is running and that the address and port are right.",
          },
        }),
        steps: [],
      };
    case "connecting":
      return {
        initial: withConnection(idle(), { status: "connecting", gatewayUrl: GATEWAY_URL }),
        steps: [],
      };
    case "pairing":
      return { initial: pairing(), steps: [] };
    case "reconnecting":
      return { initial: reconnecting(base), steps: [] };
    // The gateway said it is restarting (#913): within the wait, and past it.
    case "restarting":
      return {
        initial: withConnection(base, {
          status: "reconnecting",
          retryAt: null,
          restart: "restarting",
        }),
        steps: [],
      };
    case "restart-late":
      return {
        initial: withConnection(base, { status: "reconnecting", retryAt: null, restart: "late" }),
        steps: [],
      };
    case "reconnecting-unloaded": {
      const transcripts = { ...base.transcripts };
      delete transcripts[OPEN_TASK];
      return { initial: reconnecting({ ...base, transcripts }), steps: [] };
    }
    case "offline":
      return {
        initial: withConnection(base, {
          status: "error",
          retryAt: null,
          error: { code: "ECONNREFUSED", message: "Connection refused", hint: null },
        }),
        steps: [],
      };
    case "offline-long-address":
      return {
        initial: withConnection(base, {
          status: "error",
          gatewayUrl: "wss://gateway-in-the-basement-rack-two.example:18789",
          retryAt: null,
          error: { code: "ECONNREFUSED", message: "Connection refused", hint: null },
        }),
        steps: [],
      };
    case "catching-up":
      return { initial: reconnecting(base), steps: [{ after: 60, change: catchingUp }] };
    case "synced":
      return {
        initial: reconnecting(base),
        steps: [
          { after: 60, change: catchingUp },
          { after: 160, change: caughtUp },
        ],
      };
    case "sync-pending":
      // Bots and tasks are back, but the open task has not reloaded.
      return {
        initial: reconnecting(base),
        steps: [
          { after: 60, change: catchingUp },
          { after: 160, change: discovered },
        ],
      };
    case "sync-failed":
      return {
        initial: reconnecting(base),
        steps: [
          { after: 60, change: (s) => failTranscript(catchingUp(s), OPEN_TASK, true) },
          { after: 160, change: caughtUp },
        ],
      };
    case "refresh-failed":
      return { initial: failTranscript(base, OPEN_TASK, true), steps: [] };
    case "load-failed":
      return { initial: failTranscript(base, FAILING_TASK, false), steps: [] };
    case "loading": {
      const transcripts = { ...base.transcripts };
      delete transcripts[OPEN_TASK];
      return { initial: { ...base, transcripts }, steps: [] };
    }
    case "discovery-error":
      return {
        initial: {
          ...base,
          discovery: {
            status: "error",
            // As the app writes it when the gateway marked its answers as passing (#592): the plain
            // words, and the gateway's own behind the strip's disclosure.
            error: DISCOVERY_NOT_READY,
            detail:
              "Could not load bots: agents.list unavailable during gateway startup; tasks: sessions.subscribe unavailable during gateway startup",
            partial: false,
            tasksRead: base.discovery.tasksRead,
            botsRead: base.discovery.botsRead ?? null,
          },
        },
        steps: [],
      };
    case "discovering":
      return {
        initial: {
          ...initialState,
          connection: connected,
          discovery: { ...base.discovery, status: "loading" },
        },
        steps: [],
      };
    case "empty":
      return {
        initial: { ...initialState, connection: connected, discovery: base.discovery },
        steps: [],
      };
    case "partial":
      return { initial: { ...base, discovery: { ...base.discovery, partial: true } }, steps: [] };
    case "zero-tasks":
      return { initial: { ...base, tasksByBot: { ...base.tasksByBot, marlow: [] } }, steps: [] };
    case "first-bot":
    case "first-bot-zero":
      return {
        initial: {
          ...base,
          bots: name === "first-bot" ? base.bots.filter((bot) => bot.id === "main") : [],
          tasksByBot: name === "first-bot" ? { main: [] } : {},
          transcripts: {},
        },
        steps: [],
      };
    case "protocol-mismatch":
      return {
        initial: withConnection(base, {
          status: "error",
          retryAt: null,
          protocol: 5,
          serverVersion: "2027.2.1",
          error: {
            code: "PROTOCOL_MISMATCH",
            message: "This gateway speaks protocol 5. This version of Clawtrate speaks protocol 4.",
            hint: null,
            protocol: { gateway: 5, client: 4 },
          },
        }),
        steps: [],
      };
    case "pairing-ended":
      return {
        initial: withConnection(idle(), {
          status: "error",
          gatewayUrl: GATEWAY_URL,
          error: { ...PAIRING_ENDED, hint: null },
        }),
        steps: [],
      };
    case "connect-unreachable":
      return {
        initial: withConnection(idle(), {
          status: "connecting",
          gatewayUrl: GATEWAY_URL,
          retryAt: Date.now() + 4000,
          error: UNREACHABLE,
        }),
        steps: [],
      };
    case "disconnected":
      return { initial: withConnection(base, { status: "disconnected" }), steps: [] };
    case "offline-unreachable":
    case "offline-down":
      return {
        initial: withConnection(reconnecting(base), { error: UNREACHABLE }),
        steps: [],
      };
    case "help-attempts":
      // Greeted ten minutes ago, before the attempts that failed since (`helpAttempts`).
      return {
        initial: withConnection(reconnecting(base), {
          error: UNREACHABLE,
          connectedAt: now - 10 * 60_000,
        }),
        steps: [],
      };
    case "help-refused":
      return {
        initial: withConnection(reconnecting(base), {
          gatewayUrl: REFUSED_URL,
          serverVersion: "2026.11.13",
          error: REFUSED,
        }),
        steps: [],
      };
    case "task-states":
      return { initial: { ...base, tasksByBot: withTaskStates(base.tasksByBot) }, steps: [] };
    default:
      if (isActionScene(name)) return actionScene(name, base, now);
      if (isPictureScene(name)) return { initial: pictureScene(base, now, name), steps: [] };
      if (isBotFileScene(name)) return { initial: botFileScene(base, now, name), steps: [] };
      if (isBotPageScene(name)) return { initial: botPageScene(name, base, now), steps: [] };
      if (isBotNameScene(name)) return { initial: botNameScene(name, base, now), steps: [] };
      return liveScene(name as LiveScene, base, now);
  }
}

export function isScene(value: string | null): value is SceneName {
  return value !== null && [...SCENES, ...CARD_SCENES].includes(value as SceneName);
}

/** Change one task's live state, as the engine would. */
function inTask(
  state: ClawtrateState,
  key: string,
  change: (activity: TaskActivity) => TaskActivity,
): ClawtrateState {
  const transcript = state.transcripts[key];
  if (!transcript) return state;
  return {
    ...state,
    transcripts: {
      ...state.transcripts,
      [key]: { ...transcript, ...change(transcript) } as Transcript,
    },
  };
}

/** A read-back that found the request still pending, as the engine applies it. */
function readBack(activity: TaskActivity, approvalId: string): TaskActivity {
  const card = activity.approvals.find((each) => each.id === approvalId);
  if (!card || card.status !== "pending" || card.decisionError === null) return activity;
  const begun = beginReadback(activity, approvalId);
  const read = readbackPending(begun.activity, approvalId, begun.attempt);
  return endReadback(read.activity, approvalId, begun.attempt);
}

/** The strings the gateway would report for an answer: each chosen option's value or label. */
function answerStrings(
  transcript: Transcript | undefined,
  questionId: string,
  answers: Record<string, Array<string | { option: number }>>,
): Record<string, string[]> {
  const card = transcript?.questions.find((each) => each.id === questionId);
  return Object.fromEntries(
    Object.entries(answers).map(([id, list]) => {
      const item = card?.questions.find((each) => each.id === id);
      return [
        id,
        list.map((answer) => {
          if (typeof answer === "string") return answer;
          const option = item?.options.find((each) => each.index === answer.option);
          return option?.value ?? option?.label ?? String(answer.option);
        }),
      ];
    }),
  );
}

export function createFixtureBridge(
  name: SceneName,
  /** `setup`: the desktop's first screen and a state of setup (`setup.ts`), over the connect scene. */
  options: {
    desktopUpdates?: ClawtrateBridge["desktopUpdates"];
    files?: FileParams;
    accounts?: AccountParams;
    setup?: string | null;
    routines?: RoutineParams;
    usage?: UsageParams;
    /** OpenClaw's settings waiting in Settings › OpenClaw's foot (`gateway-settings.ts`). */
    settings?: SettingsParam;
    machines?: MachineParams;
    /** What the gateway holds of T3 Code (`t3-code.ts`): `t3=` in the address. */
    t3Code?: string | null;
    botDelete?: BotDeleteParams;
    botCopy?: BotCopyParams;
    computer?: ComputerParams;
    checkIns?: CheckInParams;
    search?: SearchParams;
    voice?: VoiceParams;
    /** The bots' guides (guides.ts): `guides=` in the address. */
    guides?: string | null;
    /** `full=1`: the scene's connection is a full pairing, on a host that pairs with full control. */
    fullPairing?: boolean;
    /**
     * What the right code's approval ends as (`?device=`): approved unless `unknown` (the
     * gateway's answer was lost; a denial too), `undone`, `undo-failed` or `undo-unknown` (the
     * paired device had other access), `lost` (the host's reply was lost with its link) or
     * `host-error` (the host refused it before sending anything). For a device already paired
     * asking for more (F-621), `differs`: it holds other access afterwards than shown.
     */
    device?: string | null;
    /** `?deviceread=fail`: a read of the waiting devices fails, and the last list stays. */
    deviceRead?: string | null;
    /**
     * Connect a phone (`?phone=`, F-506): the host offers it, and Make a code answers with a made-up
     * limited code (`made`), the loopback answer (`loopback`), a refusal (`refused`), a code for an
     * address Clawtrate's phone refuses (`unusable`), an answer that disagrees with its own code
     * (`mismatch`) or No in the host's dialog (`cancelled`); `used`: the code, then a device the
     * code let in by itself; `expiring`: a code that expires a moment after it is shown; `asking`:
     * the phone asks, approved by its code here; `elsewhere`: the code, then a device approved
     * elsewhere; `unreadable`: a code whose use can't be read.
     */
    phone?: string | null;
    /** Bots on another computer (`?other=`, `other-computer.ts`): the desktop host answers them. */
    other?: string | null;
    /** The host runs on the engine from its start (`?engine=on`): its connection screen is the engine's. */
    engine?: boolean;
    /** A phone on the same Wi-Fi (`?wifi=`, `phone-wifi.ts`): this Mac's engine answers it. */
    wifi?: string | null;
    /**
     * A pasted setup code (`?code=`, F-508): what the host finds in whatever is pasted (`ready`
     * unless `cleartext`, `unsafe-address`, `expired`, `invalid` or `full-access`; `port`, one at port 8443), and with `refused`, a ready
     * code whose Connect the gateway refuses.
     */
    code?: string | null;
    /** A name given to the fixture gateway on this device (`?gatewayName=`). */
    gatewayName?: string | null;
    /** The OpenClaw Clawtrate set up on this Mac, and how removing it goes (`?removal=`, `removal.ts`). */
    removal?: RemovalParam | null;
    /**
     * "Show the gateway's own bot" (F-562). Off, as a person starts, so the gateway's own bot
     * `main` is out of view beside Juniper, the Main Bot; `gatewaybot=on` shows it.
     */
    showGatewayBot?: boolean;
    skills?: SkillsParams;
    /** A task's own model and effort (`?taskmodel=`, `task-model.ts`). */
    taskModel?: string | null;
    /**
     * `pictures=desktop`: the host saves and opens pictures as the desktop app's does, recording
     * what it was handed (`savedFiles`, `openedPictures`) and opening nothing (#1385).
     */
    desktopPictures?: boolean;
  } = {},
): ClawtrateBridge & {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  /** With `claudelate=1`: the held check of Claude Code answers now; and every one held since. */
  answerClaudeCheck(): void;
  /** From now on, every check of Claude Code waits for `answerClaudeCheck()`. */
  holdClaudeChecks(): void;
  /** How many checks of Claude Code are held now. */
  claudeChecksHeld(): number;
  /** Claude Code's sign-in waiting ends so; `found` signs it in to the plan first. */
  endClaudeSignIn(ended: "found" | "changed" | "unfinished" | "stopped"): void;
  /** Ends the install under way (#1657): found, Claude Code is there and signed out. */
  endClaudeSetUp(ended: "found" | "failed"): void;
  /** The next read of the install's state fails, as one the host couldn't answer. */
  failClaudeSetUpRead(): void;
  /** The gateway can't be proven on this Mac now (F-681), or it is again (the plan found). */
  setClaudeElsewhere(on: boolean): void;
  claudeSetUps(): number;
  /** How many sign-ins of Claude Code the host started, and whether one waits. */
  claudeSignIns(): { started: number; waiting: boolean };
  /** Every command the interface sent, for tests that check what was asked of the host. */
  sent: BridgeCommand[];
  /** The task of every history read, in order. */
  reads: string[];
  /** How many views hold a task open. */
  holds(key: string): number;
  /** Send a command as another view of the same host, such as a second web tab, named `view`. */
  sendFrom(view: string, command: BridgeCommand): Promise<void>;
  /**
   * The host refuses, with `error`, to open a task again for this page after the web bridge
   * reconnected: the page no longer holds it, and its snapshot leaves the task out.
   */
  refuseReopen(key: string, error: string): void;
  /** The last unread count the interface gave for the dock badge. */
  badge: number | null;
  /** From now on, refuse the rail's commands of this type, as a gateway refuses a change. */
  refuse(type: string): void;
  /** Answer the rail's commands of this type again. */
  allow(type: string): void;
  /** Hold the answers of the rail's commands of this type until `releaseRail`. */
  holdRail(type: string): void;
  releaseRail(): void;
  /** The next plain archive meets a run that had just started, and stops it. */
  raceArchive(): void;
  /**
   * Hold the fixture's timed scene steps and delayed answers (a decision applied, refused, or read
   * back; a reconnect answered; admin or device access granted; a machine setting read or saved)
   * until `release`: a test that must see a state lasting only until the answer comes holds it,
   * looks, then lets the answer through.
   * An answer asked for while held comes on release without waiting for a page timer, which a
   * loaded machine can leave unfired for longer than a check waits.
   */
  hold(): void;
  release(): void;
  /** Hold state snapshots from reaching subscribers until `releaseSnapshots`, as IPC/WS can delay them. */
  holdSnapshots(): void;
  releaseSnapshots(): void;
  /** Takes the Computer pane has shown refused as busy so far (`computerFixture`'s `refusals`). */
  computerRefusals(): number;
  /** `computer=desktophold`: the prepare that is out answers; later reads find the desktop up. */
  releasePrepare(): void;
  desktopUp(): void;
  /** `computer=desktopholdok`: the reads held while the prepare was out answer; how many. */
  releaseReads(): number;
  /** What the host's own save wrote, in the scenes that have one (`bot-files`). */
  savedFiles: SavedFile[];
  /** What the host was asked to open in the default app, with `pictures=desktop`. */
  openedPictures: SavedFile[];
} {
  const now = Date.now();
  const setupName = isSetupState(options.setup ?? null) ? options.setup! : null;
  const { initial: sceneInitial, steps: sceneSteps } = scene(setupName ? "connect" : name, now);
  const steps = [
    ...sceneSteps,
    // The host's result for the scene's own look at start: applied only while that look is still
    // the one shown, never over a look or Connect the person started since.
    ...(setupName ? (SETUP_STEPS[setupName] ?? []) : []).map(({ after, setup }) => ({
      after,
      change: (state: ClawtrateState) =>
        state.setup === SETUP_STATES[setupName!] ? { ...state, setup } : state,
    })),
  ];
  // The `local-refused` scenes: a gateway saved through This computer, whose reconnect was
  // refused, with the app behind it (`-bots`) or nothing kept.
  const refused = setupName?.startsWith("local-refused") === true;
  const refusedToken = setupName === "local-refused-token";
  const base = setupName === "local-refused-bots" ? loaded(now) : sceneInitial;
  const initial = setupName
    ? {
        ...(refused
          ? withConnection(base, {
              ...REFUSED_RECONNECT,
              gatewayUrl: refusedToken ? "wss://remote.example.test" : GATEWAY_URL,
            })
          : base),
        setup: SETUP_STATES[setupName]!,
      }
    : sceneInitial;
  // The Work pane's Files scenes add the disk task's file runs, and answer the file commands.
  const fileParams = options.files ?? { state: null, checkout: false, failFirstOpen: false };
  const fileAnswer = fileAnswers(now, fileParams);
  const pictureAnswer = pictureAnswers(name);
  const sentPictureAnswer = sentPictureAnswers(name);
  const accountParams = options.accounts ?? NO_ACCOUNT_PARAMS;
  // Claude Code on the gateway's Mac, and the host's moves onto it (#1657).
  const claudeCode = claudeCodeFixture(accountParams.claude);
  // `claudelate=1`: the first check of Claude Code waits for `answerClaudeCheck()`; with
  // `holdClaudeChecks()`, every one after that too, until it is called.
  let answerClaudeCheck = () => {};
  let claudeLate: Promise<void> | null = null;
  const holdClaudeChecks = () =>
    void (claudeLate = new Promise<void>(
      (done) =>
        (answerClaudeCheck = () => {
          claudeLate = null;
          done();
        }),
    ));
  if (accountParams.claudelate) holdClaudeChecks();
  let claudeHeld = 0;
  const routineParams = options.routines ?? { state: "none" };
  const firstBotScene = name === "first-bot" || name === "first-bot-zero";
  /** A task of Wren's, for `newbot=written`: someone wrote to it. */
  const WREN_TASK = {
    key: "agent:wren:list",
    botId: "wren",
    sessionId: "wren-list",
    title: "This week's reading",
    preview: "Start with the essay you saved on Monday.",
    updatedAt: 0,
    status: "done" as const,
    unread: false,
  };
  // The seeded bots' jobs, made up; `nojob=1` gives every bot none, as one made before #1444.
  const SEEDED_JOBS: Record<string, string> = {
    main: "Answers on the gateway's own channels.",
    "clawtrate-main-bot": "Helps me find things out and keeps the other bots on track.",
    marlow: "Edits what I write and keeps my drafts in one place.",
    otto: "Looks after the home server and tells me when something needs me.",
    pip: "Plans my week and reminds me of what's coming up.",
    quartermaster: "Keeps the family calendar and the errands list.",
  };
  // Each bot's job as New bot or Settings wrote it, by bot id (a plain record: replaced whole).
  let jobs: Record<string, string> = {};
  let jobReads = 0;
  let state =
    fileParams.state === null
      ? initial
      : { ...initial, transcripts: withFileRuns(initial.transcripts, now, fileParams) };
  // Juniper's main conversation after a request for a new bot (F-628): its main conversation, and
  // for `made` and `written` the bot it made, Wren, with no conversation yet.
  if (accountParams.newbot) {
    const kind = accountParams.newbot;
    const juniperMain = `agent:${MAIN_BOT}:main`;
    const made = kind === "made" || kind === "written";
    const wren = {
      id: "wren",
      name: "Wren",
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: "openai/gpt-5.5",
      isDefault: false,
    };
    state = {
      ...state,
      bots: made ? [...state.bots, wren] : state.bots,
      tasksByBot: {
        ...state.tasksByBot,
        [MAIN_BOT]: [
          {
            key: juniperMain,
            botId: MAIN_BOT,
            sessionId: `${MAIN_BOT}-main`,
            title: "Main",
            preview: "Made Wren",
            updatedAt: now - 60_000,
            status: "done",
            unread: false,
            isMain: true,
          },
          ...(state.tasksByBot[MAIN_BOT] ?? []),
        ],
        ...(made ? { wren: kind === "written" ? [{ ...WREN_TASK, updatedAt: now }] : [] } : {}),
      },
      botRequests: [
        {
          botId: MAIN_BOT,
          run: "run-new-bot",
          stamp: gatewayStamp(state.connection),
          status: made ? "made" : "refused",
          name: "Wren",
          job: "Keeps my reading list and tells me what to read next.",
          made: made ? "wren" : null,
          createdAt: made ? now - 60_000 : null,
          reason: made ? null : "not-asked",
          error: null,
          stays: false,
          filesKept: false,
        },
      ],
    };
  }
  // Every scene with bots has the gateway's accounts; the address can give it more access.
  if (state.bots.length > 0 || firstBotScene)
    state = withAccess(
      {
        ...state,
        accounts: {
          ...fixtureAccounts(now, accountParams),
          ...(firstBotScene
            ? {
                modelsStatus: "ready",
                readOn: {
                  ...gatewayStamp(state.connection),
                  connectedAt: state.connection.connectedAt,
                },
              }
            : {}),
        },
        routines: fixtureRoutines(now, routineParams),
      },
      accountParams,
    );
  if (options.taskModel) state = withTaskModels(state, options.taskModel);
  if (accountParams.openclaw)
    state = {
      ...state,
      connection: {
        ...state.connection,
        openclawUpdate:
          accountParams.openclaw === "beta"
            ? { current: "2026.10.6", latest: "2026.11.10-beta.1", channel: "beta" }
            : { current: "2026.10.6", latest: "2026.11.6", channel: "latest" },
      },
    };
  if (accountParams.openclawRun) state = updateRunScene(accountParams.openclawRun, state);
  if (accountParams.version)
    state = { ...state, connection: { ...state.connection, serverVersion: accountParams.version } };
  const checkInParams = options.checkIns ?? {
    checkins: null,
    defaultPrompt: false,
    scheduler: true,
    save: null,
  };
  const checkInCommand = checkInCommands(checkInParams);
  if (state.bots.length > 0)
    state = {
      ...state,
      checkIns: fixtureCheckIns(now, checkInParams, gatewayStamp(state.connection)),
    };
  // And the usage the gateway reports, with this person's budgets.
  const usageParams = options.usage ?? NO_USAGE_PARAMS;
  if (state.bots.length > 0) state = { ...state, usage: fixtureUsage(now, usageParams) };
  const gatewaySettings = fixtureGatewaySettings(
    options.settings ?? null,
    now,
    state.connection.gatewayId,
  );
  if (gatewaySettings) state = { ...state, gatewaySettings };
  if (options.gatewayName && state.connection.gatewayUrl)
    state = withConnection(state, { gatewayName: cleanGatewayName(options.gatewayName) || null });
  // The Computer scenes: a connection that may send and answer (unless read-only is asked for),
  // Juniper's research run that uses the browser, and the engine answered by a scripted plugin.
  const computerParams = options.computer ?? {
    mode: null,
    desktop: null,
    thisMac: null,
    firstWatch: false,
    takeRace: false,
    readOnly: false,
  };
  if (computerParams.mode !== null) {
    const write = !computerParams.readOnly;
    state = {
      ...state,
      connection: {
        ...state.connection,
        scopes: write
          ? ["operator.read", "operator.write", "operator.approvals", "operator.questions"]
          : ["operator.read"],
        canWrite: write,
        canAnswer: write,
        canApprove: write,
      },
      transcripts: withComputerRuns(state.transcripts, now, computerParams),
    };
  }
  if (options.fullPairing)
    state = { ...state, connection: { ...state.connection, fullPairing: true } };
  // The host keeps the choice across every state it sets, as it keeps the target below.
  let showGatewayBot = options.showGatewayBot ?? false;
  state = { ...state, showGatewayBot };
  const search = options.search ?? NO_SEARCH_PARAMS;
  if (search.ids) state = { ...state, transcripts: withMessageIds(state.transcripts) };
  // The histories a dropped or failed transcript is read again from; pairing loads its own.
  let histories = { ...searchHistories(search), ...state.transcripts };
  const listeners = new Set<(state: ClawtrateState) => void>();
  // Tasks whose shared transcript is still kept (another view or unsettled work),
  // but omitted from this page's view after a refused reopen.
  const pageOmitted = new Set<string>();
  const pageState = (source: ClawtrateState): ClawtrateState => {
    if (pageOmitted.size === 0) return source;
    let transcripts: ClawtrateState["transcripts"] | null = null;
    for (const key of pageOmitted) {
      if (!(key in source.transcripts)) continue;
      transcripts ??= { ...source.transcripts };
      delete transcripts[key];
    }
    return transcripts ? { ...source, transcripts } : source;
  };
  // Last, over what the scene and its access set: this Mac's engine, as its owner.
  if (options.wifi) state = onThisMac(state, options.wifi);
  let snapshot = pageState(state);
  let holdSnapshots = false;
  let snapshotPending = false;
  const publish = () => {
    if (holdSnapshots) {
      snapshotPending = true;
      return;
    }
    snapshot = pageState(state);
    for (const listener of listeners) listener(snapshot);
  };
  // The host's target (`ConnectionState.target`), as the host keeps it: raised when the person
  // points it at a gateway anew (Connect, Disconnect, setup's connect, a new pairing), kept across
  // an ordinary reconnect, and carried into every state set here, from `idle()`, `pairing()` and
  // `loaded()` too, so a stamp taken before such a change no longer matches.
  let target = state.connection.target;
  const set = (next: ClawtrateState) => {
    // A state that already carries a higher target (a test's own) raises the counter with it.
    target = Math.max(target, next.connection.target);
    if (next.showGatewayBot === undefined) next = { ...next, showGatewayBot };
    else showGatewayBot = next.showGatewayBot;
    state = next.connection.target === target ? next : withConnection(next, { target });
    publish();
  };
  const computer =
    computerParams.mode !== null ? computerFixture(computerParams, now, () => state, set) : null;
  // This Mac's state (`&thismac=`) in any scene, first-run setup's too: the computer fixture
  // writes it itself where it runs.
  if (computer === null && computerParams.thisMac)
    state = {
      ...state,
      computer: {
        ...(state.computer ?? initialComputerState),
        thisMac: { status: computerParams.thisMac, bot: null },
      },
    };
  // A scene's later steps are timed from when the interface first listens, after it has drawn
  // the first state: timed from here, a slow machine could draw its first frame after them,
  // and never show the state the scene starts from.
  let started = false;
  const startSteps = () => {
    if (started) return;
    started = true;
    for (const step of steps) deferred(() => set(step.change(state)), step.after);
  };
  let pairingChecks = 0;
  const sent: BridgeCommand[] = [];
  // The views holding each task, and every history read, as the engine counts them. As in
  // the bridge, a view holds a task once however often it opens it.
  const holds = new Map<string, Set<string>>();
  const releaseHold = (key: string, view: string): boolean => {
    const viewers = holds.get(key);
    if (!viewers?.delete(view) || viewers.size > 0) return false;
    holds.delete(key);
    // As the engine: the last view to leave releases the task, unless it holds work.
    const current = state.transcripts[key];
    if (!current || hasUnsettledWork(current)) return false;
    // The gateway keeps what was read; opening the task again reads it back.
    if (current.status === "ready") histories = { ...histories, [key]: current };
    pageOmitted.delete(key);
    const transcripts = { ...state.transcripts };
    delete transcripts[key];
    set({ ...state, transcripts });
    return true;
  };
  const reopenRefusals = new Set<(key: string, error: string) => void>();
  const reads: string[] = [];
  // How this scene's gateway answers a decision: it applies it, refuses it, or never answers.
  const decisions: DecisionMode = isCardScene(name) ? cardScene(name, now).decisions : "apply";
  const timers = holdableTimers();
  const savedFiles: SavedFile[] = [];
  const openedPictures: SavedFile[] = [];
  const { deferred } = timers;
  const searchCommand = searchCommands(search, deferred);
  const later = (ms: number, change: (state: ClawtrateState) => ClawtrateState) =>
    deferred(() => set(change(state)), ms);
  const removal = options.removal
    ? removalFixture(
        options.removal,
        () => state,
        set,
        (ms, run) => deferred(run, ms),
      )
    : null;
  const approval = (key: string, id: string): ApprovalCard | undefined =>
    state.transcripts[key]?.approvals.find((each) => each.id === id);

  const files = new Map<
    string,
    { fileName: string; mimeType: string; sizeBytes: number; bytes?: Uint8Array }
  >();
  let nextFileId = 0;
  // The rail's task actions, answered as the engine would.
  const railRefused = new Set<string>();
  // Rail commands whose answers wait for the test to let them go (`holdRail`, `releaseRail`).
  const railHeld = new Set<string>();
  const railWaiting: Array<() => void> = [];
  const railRace = { archive: false };
  const railCommand = railCommands(now, railRefused, railRace);
  const machineCommand = machineCommands(now, options.machines ?? NO_MACHINE_PARAMS);
  const t3Command = t3CodeCommands(options.t3Code ?? null);
  const botDeleteCommand = botDeleteCommands(options.botDelete ?? NO_BOT_DELETE_PARAMS);
  const botCopyCommand = botCopyCommands(options.botCopy ?? NO_BOT_COPY_PARAMS);
  const memory = memoryCommands(now);
  const voice = voiceCommands(
    options.voice ?? { voice: null, save: null },
    () => state.connection.canWrite,
    () => gatewayStamp(state.connection),
    now,
  );
  const guides = guidesCommands(options.guides ?? null, () => gatewayStamp(state.connection));
  const skills = skillsCommands(
    now,
    options.skills ?? NO_SKILLS_PARAMS,
    () => gatewayStamp(state.connection),
    (id) => {
      const entry = files.get(id);
      if (!entry?.bytes) return null;
      files.delete(id);
      return entry.bytes;
    },
    () => state.connection.canWrite,
  );
  const routineCommand = routineCommands(now, routineParams);
  let latestAccessRequest = 0;
  async function apply(command: BridgeCommand, view = PAGE_VIEW): Promise<unknown> {
    const searched = searchCommand(command, () => state);
    if (searched) {
      sent.push(command);
      return searched;
    }
    if (command.type === "readDeviceRequests") {
      sent.push(command);
      return readDevices();
    }
    const checkIn = checkInCommand(command, () => state, set);
    if (checkIn) {
      sent.push(command);
      return checkIn;
    }
    if (command.type === "readBotVoice" || command.type === "setBotVoice") {
      sent.push(command);
      return voice(command);
    }
    if (command.type === "readBotGuides") {
      sent.push(command);
      return guides();
    }
    if (
      command.type === "listSkillLibrary" ||
      command.type === "importLibrarySkill" ||
      command.type === "activateSkillLibrary"
    ) {
      sent.push(command);
      return skills(command);
    }
    // A bot's job (#1444): kept here as the host keeps it in the bot's instructions.
    if (command.type === "readBotJob") {
      sent.push(command);
      if (jobReads++ < accountParams.jobfail) throw new Error("The bot's job couldn't be read.");
      return {
        job:
          jobs[command.botId] ??
          (accountParams.nojob ? null : (accountParams.job ?? SEEDED_JOBS[command.botId] ?? null)),
        stamp: gatewayStamp(state.connection),
      };
    }
    if (command.type === "setBotJob") {
      sent.push(command);
      if (!sameStamp(command.stamp, gatewayStamp(state.connection)))
        throw new Error("This change was made for another gateway, so nothing was sent.");
      if (!state.connection.canAdmin) throw new Error("Changing a bot's job needs admin access.");
      const job = cleanJob(command.job);
      if (!job) throw new Error(NEEDS_A_JOB);
      jobs = { ...jobs, [command.botId]: job };
      return { job };
    }
    // Undo and Close of a Made line (F-628): the bot made goes, as the delete would take it.
    if (command.type === "undoNewBot" || command.type === "dismissNewBot") {
      sent.push(command);
      const line = state.botRequests?.find((each) => each.run === command.run);
      if (command.type === "dismissNewBot" || !line?.made) {
        set({
          ...state,
          botRequests: (state.botRequests ?? []).filter((each) => each.run !== command.run),
        });
        return;
      }
      const madeId = line.made;
      const { [madeId]: _gone, ...tasksByBot } = state.tasksByBot;
      set({
        ...state,
        bots: state.bots.filter((bot) => bot.id !== madeId),
        tasksByBot,
        botRequests: (state.botRequests ?? []).map((each) =>
          // As Undo does: the bot goes, and its files stay where they are.
          each.run === command.run ? { ...each, status: "undone" as const, filesKept: true } : each,
        ),
      });
      return;
    }
    // A bot made on the plan (#1657): only while the check finds the plan, made as New bot makes
    // one, then moved as any bot, as the desktop host does.
    if (command.type === "createClaudeCodeBot") {
      sent.push(command);
      const found = claudeCode({ type: "checkClaudeCode" }, state) as ClaudeCodeCheck;
      // Where the host can't check (F-681), nothing is checked first.
      if (found.status !== "plan" && found.status !== "elsewhere")
        throw new Error(
          "Claude Code on this Mac isn't signed in to a Claude plan now, so no bot was made. Check again.",
        );
      const made = (await apply(
        {
          type: "createBot",
          name: command.name,
          avatar: command.avatar,
          account: null,
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          effort: null,
          ...(command.job === undefined ? {} : { job: command.job }),
          stamp: command.stamp,
        },
        view,
      )) as Pick<ClaudeCodeMade, "botId" | "missing">;
      // The engine's record of the creation says it was made on the plan, as the host's does.
      const creation = state.accounts.creation;
      if (creation?.botId === made.botId)
        set({ ...state, accounts: { ...state.accounts, creation: { ...creation, onPlan: true } } });
      if (made.missing.length > 0) return { ...made, move: null, notMoved: null };
      const move = claudeCode(
        {
          type: "useClaudeCode",
          botId: made.botId,
          stamp: gatewayStamp(state.connection),
          shown: command.shown,
        },
        state,
      ) as ClaudeCodeMove;
      return { ...made, move, notMoved: null } satisfies ClaudeCodeMade;
    }
    // Claude Code on the gateway's Mac, and the host's moves onto it (#1657).
    let claude: unknown;
    if (command.type === "checkClaudeCode" && claudeLate) {
      claudeHeld++;
      await claudeLate;
      claudeHeld--;
    }
    try {
      claude = claudeCode(command, state);
    } catch (error) {
      // Refused, as the host refuses: still a command the page sent.
      sent.push(command);
      throw error;
    }
    if (claude !== undefined) {
      sent.push(command);
      return claude;
    }
    // New bot's first message: sent as any message is, on the gateway New bot was read on.
    if (command.type === "sendSetupMessage") {
      sent.push(command);
      if (
        accountParams.firstmsg === "refused" ||
        !sameStamp(command.stamp, gatewayStamp(state.connection))
      )
        throw new Error("This change was made for another gateway, so nothing was sent.");
      if (accountParams.firstmsg === "waits") return new Promise<never>(() => {});
      return apply({
        type: "sendMessage",
        key: command.key,
        text: command.text,
        mode: "auto",
        attachmentIds: [],
      });
    }
    // A skill note's undo (F-560): the gateway's answer, for a connection with admin access.
    if (command.type === "undoSkillChange") {
      sent.push(command);
      if (!state.connection.canAdmin) throw new Error("missing scope: operator.admin");
      return { undone: true };
    }
    if (
      command.type === "listMemory" ||
      command.type === "readMemory" ||
      command.type === "writeMemory"
    ) {
      sent.push(command);
      if (command.type === "writeMemory" && !state.connection.canAdmin)
        throw new Error("Changing memory requires admin access.");
      return memory(command);
    }
    const routine = routineCommand(command, () => state, set);
    if (routine) {
      sent.push(command);
      return routine;
    }
    const usage = usageCommand(command, () => state, set, usageParams);
    if (usage) {
      sent.push(command);
      return usage;
    }
    const settings = gatewaySettingsCommand(command, () => state, set, options.settings ?? null);
    if (settings) {
      sent.push(command);
      return settings;
    }
    // Every access tier shares one upgrade. A delayed answer belongs to the request that started it.
    let setAnswer = set;
    if (command.type === "requestAccess") {
      const request = ++latestAccessRequest;
      setAnswer = (next) => {
        if (request === latestAccessRequest) set(next);
      };
    }
    const botDelete = botDeleteCommand(command, () => state, set, deferred);
    if (botDelete) {
      sent.push(command);
      return botDelete;
    }
    const botCopy = botCopyCommand(command, () => state, set, deferred);
    if (botCopy) {
      sent.push(command);
      return botCopy;
    }
    const machine = machineCommand(command, () => state, setAnswer, deferred);
    if (machine) {
      sent.push(command);
      return machine;
    }
    const t3 = t3Command(command, () => state, set, deferred);
    if (t3) {
      sent.push(command);
      return t3;
    }
    if (!accountParams.plan) {
      if (command.type === "startSignIn" && command.methodId === SETUP_TOKEN_METHOD)
        throw new Error("Connecting a Claude plan isn't available in this version.");
      if (command.type === "answerSignIn" && command.setupToken) return;
      if (command.type === "cancelSignIn" && command.setupToken) return { cancelled: false };
      if (command.type === "putBackModel") return;
    }
    const account = accountCommand(command, () => state, setAnswer, accountParams, deferred);
    if (account) {
      if (command.type === "answerSignIn") sent.push({ ...command, value: "" });
      else if (command.type === "saveApiKey") sent.push({ ...command, key: "" });
      else sent.push(command);
      // A bot made with a job (New bot) gets its main conversation, as first setup's does.
      if (command.type === "createBot")
        return account.then(async (result) => {
          const created = result as BridgeResultFor<typeof command>;
          if (command.job !== undefined) jobs = { ...jobs, [created.botId]: cleanJob(command.job) };
          if (created.missing.length === 0 && (firstBotScene || command.job !== undefined))
            await railCommand({ type: "newMainTask", botId: created.botId }, () => state, set);
          return created;
        });
      return account;
    }
    const rail = railCommand(
      command,
      () => state,
      (next) => set(next),
    );
    if (rail) {
      sent.push(command);
      if (railHeld.has(command.type))
        return new Promise<void>((resolve) => railWaiting.push(resolve)).then(() => rail);
      return rail;
    }
    const named = botNameCommand(
      command,
      () => state,
      (next) => set(next),
    );
    if (named) {
      sent.push(command);
      return named;
    }
    const updated = updateRunCommand(
      command,
      () => state,
      (next) => set(next),
    );
    if (updated) {
      sent.push(command);
      return updated;
    }
    const live = liveCommand(command, () => state, setAnswer, files, deferred);
    sent.push(command);
    if (live) return live;
    // What there is to bring over: no homes, as an engine with no OpenClaw or Hermes answers. A
    // scene with some answers it itself.
    if (command.type === "importHomes") return [];
    if (FILE_COMMANDS.has(command.type)) return fileAnswer(command);
    if (command.type === "readChatPicture") return pictureAnswer(command.artifactId);
    if (command.type === "readSentPicture") return sentPictureAnswer(command);
    if (command.type === "readChatFile") {
      // After a deferred step, so a test can hold a file's read and see it loading.
      const read = botPageAnswer(command) ?? botFileAnswer(command);
      return new Promise((resolve) => deferred(() => resolve(read), 0));
    }
    if (command.type === "listHandedFiles") {
      // As the gateway lists the task's files (`artifacts.list`): each file the bot's messages
      // carry that it handed over, newest message first, in the gateway's own shapes.
      const items = state.transcripts[command.key]?.items ?? [];
      const artifacts = items.flatMap((item, at) =>
        (item.files ?? []).flatMap((file) =>
          file.artifactId === null
            ? []
            : [
                {
                  id: file.artifactId,
                  type: file.mimeType?.startsWith("audio/")
                    ? "audio"
                    : file.mimeType?.startsWith("video/")
                      ? "video"
                      : "file",
                  title: file.name,
                  mimeType: file.mimeType ?? undefined,
                  sizeBytes: file.sizeBytes ?? undefined,
                  messageSeq: at + 1,
                  source: "session-transcript",
                },
              ],
        ),
      );
      return handedFileList({ artifacts });
    }
    if (computer && command.type.startsWith("computer")) {
      const e = computer.engine;
      const v = FIXTURE_VIEWER;
      switch (command.type) {
        case "computerShow":
          e.show(v, command.key);
          return { viewer: v };
        case "computerLeave":
          return e.leave(v);
        case "computerTabs":
          return e.readTabs(v);
        case "computerChoose":
          return e.choose(v, command.targetId);
        case "computerWatch":
          return e.watch(v);
        case "computerStopWatching":
          return e.stopWatching(v);
        case "computerFrame":
          return e.frame(v, command.n, command.after);
        case "computerTake":
          return computer.take(v);
        case "computerCancelTake":
          return e.cancelTake(v);
        case "computerInput":
          return { sent: e.input(v, command.input) };
        case "computerRelease":
          return e.release(v, command.answer ? { answer: command.answer } : {});
        case "computerCheck":
          return e.check(v);
        case "computerDismiss":
          return e.dismiss(v);
        case "computerStopTask":
          return e.stopTask(v);
      }
    }
    if (computer && command.type.startsWith("desktop")) {
      const e = computer.engine;
      const v = FIXTURE_VIEWER;
      switch (command.type) {
        case "desktopRetry":
          return e.desktopRetry(v);
        case "desktopSetUp":
          return e.desktopSetUp(v);
        case "desktopSignIn":
          return e.desktopSignIn(v, { username: command.username, password: command.password });
        case "desktopControl":
          return e.desktopControl(v, command.control);
        case "desktopRead":
          return e.desktopRead(v, command.n);
        case "desktopWrite":
          return e.desktopWrite(v, command.n, command.data);
      }
    }
    if (command.type === "readMachine") {
      if (!computer) throw new Error("Not connected to the gateway.");
      return computer.machine(command.key, command.probe, command.nodes);
    }
    if (removal?.command(command)) return;
    if (
      command.type === "connect" ||
      command.type === "connectDevGateway" ||
      command.type === "disconnect" ||
      command.type === "suspend" ||
      command.type === "setupConnect"
    )
      target += 1;
    if (
      setupCommand(
        command,
        () => state,
        set,
        () => {
          const at = Date.now();
          if (command.type !== "setupInstall") return loaded(at);
          // As a fresh install answers once its bots are read: only `main`, full control, and
          // no account saved yet (onboarding skipped sign-in), the accounts read on this hello.
          // On the fixture's target as it is now, so the account read's stamp matches it.
          const installed = withConnection(scene("first-bot", at).initial, {
            target,
            scopes: [...FULL_SCOPES],
            requestedScopes: [...FULL_SCOPES],
            canWrite: true,
            canAnswer: true,
            canApprove: true,
            canAdmin: true,
            fullPairing: true,
            serverVersion: INSTALL_OPENCLAW_VERSION,
          });
          return {
            ...installed,
            accounts: {
              ...fixtureAccounts(at, { ...accountParams, accounts: "none" }),
              modelsStatus: "ready",
              readOn: {
                ...gatewayStamp(installed.connection),
                connectedAt: installed.connection.connectedAt,
              },
            },
          };
        },
        (ms, run) => deferred(run, ms),
        setupName === "found-protocol" ? "protocol" : refusedToken ? "token-refused" : "connected",
        options.code === "refused"
          ? "code-refused"
          : options.code === "unfinished"
            ? "unfinished"
            : "connected",
      )
    )
      return;
    switch (command.type) {
      case "connect":
      case "connectDevGateway":
        pairingChecks = 0;
        set(withConnection(idle(), { status: "connecting", gatewayUrl: GATEWAY_URL }));
        setTimeout(() => set(pairing()), 400);
        return;
      case "disconnect":
        set(idle());
        return;
      case "nameGateway":
        if (command.gatewayUrl !== state.connection.gatewayUrl)
          throw new Error(GATEWAY_CHANGED_MESSAGE);
        set(withConnection(state, { gatewayName: cleanGatewayName(command.name) || null }));
        return;
      case "suspend":
        set(withConnection(state, { status: "disconnected", retryAt: null, error: null }));
        return;
      // Get help (#1649): the checks of core, from this fixture's made-up connection. A connected
      // fixture's read answers with the gateway's own identity; otherwise nothing is sent.
      case "helpReadAgain":
      case "helpCheck":
      case "helpRepair": {
        if (command.type === "helpReadAgain") {
          if (!state.help) return;
          // As core's Read again does: the accounts are read again first, then the checks.
          await apply({ type: "refreshAccounts" }, view);
          if (!state.help) return;
        }
        const origin = state.help?.origin ?? {
          gatewayId: state.connection.gatewayId,
          target: state.connection.target,
        };
        const read: HelpRead =
          state.connection.status === "connected"
            ? { kind: "answered", gatewayId: state.connection.gatewayId }
            : { kind: "not-sent" };
        // This computer as a made-up last look found it: stopped while the gateway is down and
        // nothing announced a restart, running otherwise. A setup scene's own state wins.
        const stopped =
          state.connection.status !== "connected" && state.connection.restart === null;
        const setup: SetupState = state.setup ?? {
          ...initialSetupState,
          look: {
            outcome: stopped ? "stopped" : "running",
            reason: null,
            version: "2026.10.6",
            profile: "clawtrate",
            listens: "loopback",
            service: stopped ? "launchagent-stopped" : "launchagent",
            port: 18789,
            authMode: null,
            access: "paired",
            others: [],
          },
        };
        // The bot's failure it was opened from, read from this fixture's made-up state as the
        // client reads its own (`ClawtrateClient.botFacts`).
        const subject =
          state.help?.subject ?? (command.type === "helpCheck" ? (command.subject ?? null) : null);
        const run = subject?.run
          ? state.transcripts[subject.run.key]?.runs.find((each) => each.id === subject.run!.runId)
          : undefined;
        const routine = subject?.routine
          ? state.routines.routines.find((each) => each.id === subject.routine)
          : undefined;
        const bot: BotFacts | undefined =
          subject && !subject.desktop
            ? {
                botId: subject.botId,
                accounts: state.accounts,
                attempt:
                  subject.run && run
                    ? {
                        state:
                          run.state === "completed" ||
                          run.state === "failed" ||
                          run.state === "stopped"
                            ? run.state
                            : "running",
                        beforeReply: run.error?.beforeReply === true,
                        cause:
                          run.state === "failed"
                            ? (notRunCause(run.error?.message)?.kind ?? null)
                            : null,
                        reason: run.error?.reason ?? null,
                        timedOut: Boolean(run.ending?.timeoutPhase),
                        words: run.state === "failed" ? (run.error?.message ?? null) : null,
                      }
                    : null,
                ...(subject.routine
                  ? {
                      routine: routine
                        ? { status: routine.lastStatus, error: routine.lastError }
                        : null,
                    }
                  : {}),
              }
            : undefined;
        const attempts = name === "help-attempts" ? helpAttempts(now) : [];
        // Opened from a refused attempt at a screen (#1780): a made-up gateway with no machine
        // that offers screen control and no desktop of its own.
        const input = {
          connection: state.connection,
          origin,
          read,
          setup,
          lastConnectFailure: attempts[0]?.kind ?? null,
          ...(bot ? { bot } : {}),
          ...(subject?.desktop
            ? {
                desktop: {
                  nodes: { connected: 0, away: 0 },
                  own: { configured: false, available: false, error: null },
                },
              }
            : {}),
        };
        set({
          ...state,
          help: {
            status: "ready",
            origin,
            checks: helpChecks(input),
            repair: command.type === "helpRepair" ? repairOutcome(input) : null,
            checkedAt: Date.now(),
            subject,
            attempts,
          },
        });
        return;
      }
      case "helpClose":
        set({ ...state, help: null });
        return;
      case "retry": {
        const { status } = state.connection;
        if (status === "pairing") {
          // "Check now": the first check finds nothing, the next one connects.
          await new Promise((resolve) => setTimeout(resolve, 500));
          pairingChecks += 1;
          if (pairingChecks === 1) set(withConnection(state, { retryAt: Date.now() + 5000 }));
          else {
            // Paired afresh: a new pairing, so a new target.
            target += 1;
            const loadedNow = loaded(Date.now());
            const next = search.ids
              ? { ...loadedNow, transcripts: withMessageIds(loadedNow.transcripts) }
              : loadedNow;
            histories = next.transcripts;
            set(next);
          }
          return;
        }
        if (status === "connected" && state.discovery.status !== "error") return;
        const code = state.connection.error?.code ?? "";
        if (code.startsWith("PAIRING_")) {
          // Trying again sends a new pairing request.
          target += 1;
          set(withConnection(idle(), { status: "connecting", gatewayUrl: GATEWAY_URL }));
          setTimeout(() => set(pairing()), 400);
          return;
        }
        if (code === "PROTOCOL_MISMATCH") {
          // The handshake is repeated, and the gateway still speaks another protocol.
          const mismatch = state;
          set(withConnection(state, { status: "connecting", error: null }));
          setTimeout(() => set(mismatch), 400);
          return;
        }
        // An attempt is under way, then the gateway answers; in "offline-down"
        // it still does not, and the next retry is scheduled.
        set(withConnection(state, { status: "reconnecting", retryAt: null, error: null }));
        // The gateway's answer to the attempt is a delayed answer a test can hold.
        if (name === "offline-down") {
          await new Promise<void>((resolve) => deferred(resolve, 300));
          set(
            withConnection(state, {
              status: "reconnecting",
              retryAt: Date.now() + 4000,
              error: UNREACHABLE,
            }),
          );
          return;
        }
        await new Promise<void>((resolve) => deferred(resolve, 300));
        set(catchingUp(state));
        setTimeout(() => set(caughtUp(state)), 700);
        return;
      }
      case "loadEarlier": {
        // The page before what is shown (#1670): a scene that has one shows it after a moment,
        // which a test can hold.
        sent.push({ ...command });
        const loaded = earlierLoaded(name, state, now);
        if (!loaded) return;
        await new Promise<void>((resolve) => deferred(resolve, 300));
        set(loaded);
        return;
      }
      case "reloadSession":
      case "openSession": {
        // A history the state no longer holds, or that failed since, is read again: loading at
        // once, as the engine shows it, then loaded as a delayed answer a test can hold. As in
        // the engine, a reread needs a hold, and opening a task some view already holds reads
        // nothing unless its history failed.
        const { key } = command;
        const history = histories[key];
        const current = state.transcripts[key];
        const viewers = holds.get(key) ?? new Set<string>();
        if (command.type === "reloadSession") {
          if (!viewers.has(view)) throw new Error(NOT_OPEN_IN_VIEW);
          if (
            command.failed !== undefined &&
            (current?.status !== "error" || current.error !== command.failed)
          )
            return;
        }
        let restored = false;
        if (command.type === "openSession") {
          // A duplicate open from the same view is a no-op, as the real ViewerSession has it.
          if (viewers.has(view)) return;
          const held = viewers.size > 0;
          holds.set(key, viewers.add(view));
          restored = view === PAGE_VIEW && pageOmitted.delete(key);
          if (held && current && current.status !== "error") {
            if (restored) publish();
            return;
          }
        }
        // A bot's main conversation the gateway holds no session for yet reads as an empty
        // history, as the gateway answers it (docs/design/bot-opens-main.md); nothing is made.
        if (
          !history &&
          !current &&
          command.type === "openSession" &&
          /^agent:[^:]+:main$/.test(key)
        ) {
          set({
            ...state,
            transcripts: { ...state.transcripts, [key]: emptyTranscript(key, Date.now()) },
          });
          return;
        }
        if (!history || history === current || (current && current.status !== "error")) {
          if (restored) publish();
          return;
        }
        reads.push(key);
        const reading = { ...history, status: "loading" as const, error: null };
        set({ ...state, transcripts: { ...state.transcripts, [key]: reading } });
        // Only onto the read it answers: a disconnect or a replacement since has the last word.
        later(120, (now) =>
          now.transcripts[key] === reading
            ? { ...now, transcripts: { ...now.transcripts, [key]: history } }
            : now,
        );
        return;
      }
      case "closeSession": {
        releaseHold(command.key, view);
        // Answered as a delayed answer, so a test can hold a close while the page moves on.
        return new Promise<void>((resolve) => deferred(resolve, 0));
      }
      case "requestAccess":
        return;
      // The offer's one request waits for the owner; `clawtrateFixture.setState` decides it.
      case "requestFullControl":
        // It replaces any access request under way: that one's held answer no longer lands.
        latestAccessRequest += 1;
        set(
          withConnection(state, {
            fullOffer: "settings",
            upgrade: {
              ...initialState.connection.upgrade,
              status: "pending",
              scopes: [...FULL_SCOPES],
              requestId: "up-full-0001",
              approveCommand: "openclaw devices approve up-full-0001",
            },
          }),
        );
        return;
      case "dismissFullControl":
        set(withConnection(state, { fullOffer: "settings" }));
        return;
      case "resolveApproval": {
        const { key, approvalId, decision } = command;
        const card = approval(key, approvalId);
        if (!card || card.status !== "pending") throw new Error("That approval is no longer open.");
        // As the engine: the same rule for what may leave, and the same numbered attempts.
        const refusal = decisionRefusal(card, decision);
        if (refusal) throw new Error(refusal);
        if (
          decision !== "deny" &&
          card.decisionCut &&
          command.shownDigest !== card.decisionDigest
        ) {
          throw new Error("This approval's text was cut; read it whole before allowing it.");
        }
        let attempt = 0;
        const sent = resolveRequest(card, decision, command.expiresInDays ?? null);
        set(
          inTask(state, key, (a) => {
            const begun = beginDecision(a, approvalId, decision);
            attempt = begun.attempt;
            return noteSent(begun.activity, approvalId, sent);
          }),
        );
        const mode = decision === "deny" ? "apply" : decisions;
        if (mode === "apply") {
          later(400, (s) =>
            inTask(s, key, (a) =>
              endDecision(
                applyApprovalResolved(a, {
                  id: approvalId,
                  status: decision === "deny" ? "denied" : "allowed",
                  decision,
                  reason: "user",
                  resolvedAt: Date.now(),
                  resolvedBy: null,
                  resolver: null,
                  applicationStatus: null,
                  authoritative: true,
                  lossy: false,
                  sessionKey: key,
                  runId: card.runId,
                  // The gateway's reply and its event, as it sends them.
                  records: [
                    { via: sent.method, record: { ok: true } },
                    {
                      via:
                        card.kind === "plugin"
                          ? "plugin.approval.resolved"
                          : "exec.approval.resolved",
                      record: {
                        id: approvalId,
                        decision,
                        resolvedBy: null,
                        ts: Date.now(),
                        request: (card.raw as { request?: unknown } | null)?.request ?? null,
                      },
                    },
                  ],
                }),
                approvalId,
                attempt,
                "answered",
                null,
              ),
            ),
          );
        } else if (mode === "refuse") {
          later(400, (s) =>
            inTask(s, key, (a) =>
              endDecision(
                a,
                approvalId,
                attempt,
                "refused",
                "allow-always is unavailable for this command",
              ),
            ),
          );
          // The read-back the engine sends after a refusal: still pending.
          later(800, (s) => inTask(s, key, (a) => readBack(a, approvalId)));
        } else {
          later(400, (s) =>
            inTask(s, key, (a) =>
              endDecision(
                a,
                approvalId,
                attempt,
                "unknown",
                "The gateway did not answer within 60 seconds.",
              ),
            ),
          );
        }
        return;
      }
      case "checkApproval": {
        // Read back: still pending on the gateway, so the unanswered decision was not applied.
        const { key, approvalId } = command;
        await new Promise((resolve) => setTimeout(resolve, 300));
        set(inTask(state, key, (a) => readBack(a, approvalId)));
        return;
      }
      case "answerQuestion": {
        const { key, questionId } = command;
        const answers = answerStrings(state.transcripts[key], questionId, command.answers);
        set(
          inTask(state, key, (a) =>
            markQuestion(a, questionId, {
              submitting: true,
              error: null,
              sent: {
                method: "question.resolve",
                params: { id: questionId, answers: { answers } },
              },
            }),
          ),
        );
        later(300, (s) =>
          inTask(s, key, (a) =>
            questionEvent({ id: questionId, status: "answered", answers: { answers } })(
              applyQuestionResolved(
                a,
                { id: questionId, status: "answered", answers: { answers } },
                { via: "question.resolve", record: { status: "answered", answers: { answers } } },
              ),
            ),
          ),
        );
        return;
      }
      case "dismissQuestion": {
        const { key, questionId } = command;
        set(
          inTask(state, key, (a) =>
            markQuestion(a, questionId, {
              submitting: true,
              error: null,
              sent: { method: "question.resolve", params: { id: questionId, cancel: true } },
            }),
          ),
        );
        later(300, (s) =>
          inTask(s, key, (a) =>
            questionEvent({ id: questionId, status: "cancelled" })(
              applyQuestionResolved(
                a,
                { id: questionId, status: "cancelled" },
                { via: "question.resolve", record: { status: "cancelled" } },
              ),
            ),
          ),
        );
        return;
      }
    }
  }

  /** Requests a decision is under way for: another decision on one is not allowed (`device-approval.ts`). */
  const deciding = new Set<string>();
  /**
   * A decision as the host's engine makes it, answered after a deferred step so a test can hold
   * it: a list from another connection, a blocked request or one being decided is not allowed; a
   * wrong code spends the request; an approval or a denial ends it.
   */
  function decideDevice(
    command: Extract<
      BridgeCommand,
      { type: "approveDevice" | "approveMoreAccess" | "refuseDevice" }
    >,
  ): Promise<DeviceDecision> {
    const listed = state.deviceRequests;
    const shown = listed?.requests.find((each) => each.requestId === command.requestId);
    if (!listed || listed.access !== "admin" || command.listedOn !== listed.listedOn)
      return Promise.resolve({ kind: "not-allowed" });
    if (!shown) return Promise.resolve({ kind: listed.omitted > 0 ? "not-shown" : "gone" });
    if (deciding.has(shown.requestId)) return Promise.resolve({ kind: "not-allowed" });
    const pick = command.type !== "refuseDevice" || command.why === "none-match";
    if (pick && (shown.blocked !== null || shown.spent))
      return Promise.resolve({ kind: "not-allowed" });
    if (pick && (command.type === "approveMoreAccess") !== shown.repair)
      return Promise.resolve({ kind: "not-allowed" });
    const right = command.type === "approveDevice" && command.code === DEVICE_CODE;
    // F-621: what the paired device holds afterwards, as the host reads it back.
    const held = [...MORE_SCOPES].sort();
    const decision: DeviceDecision =
      command.type === "approveMoreAccess"
        ? options.device === "unknown"
          ? { kind: "unknown" }
          : options.device === "differs"
            ? {
                kind: "access-differs",
                deviceId: shown.deviceId,
                what: ["access"],
                holds: [...held, "operator.admin"].sort(),
              }
            : { kind: "access-approved", deviceId: shown.deviceId, holds: held }
        : command.type === "refuseDevice"
          ? command.why === "not-mine"
            ? options.device === "unknown"
              ? { kind: "unknown" }
              : { kind: "denied" }
            : { kind: "none-match" }
          : !right
            ? { kind: "wrong-code" }
            : options.device === "unknown"
              ? { kind: "unknown" }
              : options.device === "undone"
                ? { kind: "undone", what: ["access"] }
                : options.device === "undo-failed"
                  ? { kind: "undo-failed", what: ["access"], message: "The gateway is busy." }
                  : options.device === "undo-unknown"
                    ? { kind: "undo-unknown", what: ["access"] }
                    : { kind: "approved", deviceId: shown.deviceId };
    if (options.device === "host-error")
      return Promise.reject(new Error("Clawtrate is connected to another gateway now."));
    deciding.add(shown.requestId);
    const marked = (requests: DeviceRequest[], change: Partial<DeviceRequest>) =>
      requests.map((each) => (each.requestId === shown.requestId ? { ...each, ...change } : each));
    set({
      ...state,
      deviceRequests: { ...listed, requests: marked(listed.requests, { deciding: true }) },
    });
    return new Promise((resolve, reject) =>
      timers.deferred(() => {
        // An unknown outcome keeps the request taken while it is listed, as the engine does.
        if (decision.kind !== "unknown") deciding.delete(shown.requestId);
        const now = state.deviceRequests;
        // The state was replaced while the answer was held: nothing of this request is left.
        if (!now) {
          resolve({ kind: "interrupted" });
          return;
        }
        const ends = [
          "approved",
          "access-approved",
          "access-differs",
          "undone",
          "undo-failed",
          "denied",
        ].includes(decision.kind);
        set({
          ...state,
          deviceRequests: {
            ...now,
            requests: ends
              ? now.requests.filter((each) => each.requestId !== shown.requestId)
              : marked(
                  now.requests,
                  decision.kind === "unknown"
                    ? { deciding: false }
                    : { deciding: false, spent: true },
                ),
          },
        });
        // The host carried it out, and its reply was lost with the link.
        if (options.device === "lost" && right) reject(new HostReplyLost());
        else resolve(decision);
      }, 0),
    );
  }

  /**
   * The waiting devices read again, answered after a deferred step so a test can hold it: the
   * list as it stands, published afresh, or, with `?deviceread=fail`, the failure with the last
   * list kept.
   */
  function readDevices(): Promise<DeviceListRead> {
    return new Promise((resolve) =>
      timers.deferred(() => {
        const now = state.deviceRequests;
        if (!now || now.access !== "admin") return resolve({ fresh: false, error: null });
        if (options.deviceRead === "fail") {
          const error = "The gateway didn't answer.";
          set({ ...state, deviceRequests: { ...now, error } });
          return resolve({ fresh: false, error });
        }
        set({ ...state, deviceRequests: { ...now, requests: [...now.requests], error: null } });
        resolve({ fresh: true, error: null });
      }, 0),
    );
  }

  async function answer<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> {
    const taskModel = options.taskModel
      ? taskModelAnswer(command, options.taskModel, () => state, set)
      : null;
    if (taskModel) {
      // Asked of the host like any other command, and recorded with them.
      sent.push({ ...command });
      return taskModel;
    }
    const wifi = options.wifi
      ? phoneWifiAnswer(
          command,
          options.wifi,
          () => state,
          set,
          (ms, run) => deferred(run, ms),
        )
      : undefined;
    if (wifi) {
      sent.push({ ...command });
      return (await wifi.value) as BridgeResultFor<C>;
    }
    const other = options.other
      ? otherComputerAnswer(command, options.other, () => state, set)
      : undefined;
    if (other) {
      sent.push({ ...command });
      return other.value as BridgeResultFor<C>;
    }
    switch (command.type) {
      case "makePhoneCode": {
        sent.push({ ...command });
        const phone = options.phone;
        if (!phone) throw new Error("This host doesn't make codes for phones.");
        const made: PhoneCodeAnswer =
          phone === "loopback"
            ? { kind: "loopback" }
            : phone === "refused"
              ? { kind: "refused" }
              : phone === "unusable"
                ? { kind: "unusable-address" }
                : phone === "mismatch"
                  ? { kind: "mismatch" }
                  : phone === "cancelled"
                    ? { kind: "cancelled" }
                    : {
                        kind: "made",
                        code: {
                          setupId: "fixture-setup",
                          text: FIXTURE_PHONE_CODE,
                          qr: JSON.stringify({ setupCode: FIXTURE_PHONE_CODE, access: "limited" }),
                          expiresAtMs: Date.now() + (phone === "expiring" ? 1500 : 600_000),
                          address: { kind: "tailscale", host: "studio.tailnet.example" },
                        },
                      };
        return new Promise((resolve) =>
          timers.deferred(() => {
            resolve(made as BridgeResultFor<C>);
            // A device approved elsewhere (another screen, another of the person's devices) while
            // the code is shown: the client learns of it by the gateway's event.
            if (phone === "elsewhere")
              timers.deferred(
                () =>
                  set({
                    ...state,
                    deviceRequests: {
                      ...(state.deviceRequests ?? deviceRequests({})),
                      approvals: (state.deviceRequests?.approvals ?? 0) + 1,
                    },
                  }),
                600,
              );
            // The phone asks, and so does a device that wants more than the code allows.
            if (phone === "asking")
              set({
                ...state,
                deviceRequests: deviceRequests({
                  requests: [
                    deviceRequest(5, {
                      name: "Pat's iPhone",
                      platform: "ios",
                      scopes: [...INTERACTIVE_SCOPES],
                    }),
                    deviceRequest(4, { name: "Work laptop" }),
                  ],
                }),
              });
          }, 0),
        );
      }
      case "readPhoneCodeUse": {
        const read: PhoneCodeRead =
          options.phone === "unreadable"
            ? { kind: "failed" }
            : options.phone === "used"
              ? {
                  kind: "read",
                  use: {
                    used: true,
                    deviceId: "fixture-let-in",
                    name: "Spare tablet",
                    uncertain: false,
                  },
                }
              : { kind: "read", use: { used: false } };
        return read as unknown as BridgeResultFor<C>;
      }
      case "setupInstalled":
        return (removal?.installed() ?? null) as BridgeResultFor<C>;
      case "setupReadCode": {
        // Recorded without its text: what was pasted is kept nowhere.
        sent.push({ type: "setupReadCode", text: "" });
        const kind = options.code;
        const read: SetupCodeRead =
          kind === "cleartext" ||
          kind === "unsafe-address" ||
          kind === "expired" ||
          kind === "invalid" ||
          kind === "full-access"
            ? { kind }
            : {
                kind: "ready",
                // `port`: a code whose address has a port other than 443.
                host: kind === "port" ? "gateway.example:8443" : "gateway.example",
                expiresAtMs: Date.now() + 600_000,
                readId: "fixture-read",
              };
        return read as BridgeResultFor<C>;
      }
      case "readApprovalText": {
        const whole = wholeApproval(name, now, command.approvalId);
        if (!whole) throw new Error("That approval is no longer open.");
        return { text: decisionText(whole), digest: whole.decisionDigest } as BridgeResultFor<C>;
      }
      case "readHistoryItem": {
        // The long scenes' items whole; the failed one's gateway doesn't answer (#1257).
        if (name === "message-long-failed") throw new Error("The gateway didn't answer in time.");
        const whole = longItems(0, false).find((each) => each.id === command.itemId);
        return (whole ? { ...whole, timestamp: null } : null) as BridgeResultFor<C>;
      }
      case "readStepRaw": {
        const transcript = state.transcripts[command.key];
        const step = transcript?.runs
          .flatMap((run) => run.steps)
          .find((each) => each.id === command.stepId);
        return (step?.raw ? { status: "available", raw: step.raw } : null) as BridgeResultFor<C>;
      }
      case "readRunRaw": {
        // As the engine answers: the event kept beside the state, or why there is none.
        const run = state.transcripts[command.key]?.runs.find((each) => each.id === command.runId);
        if (!run) return null as BridgeResultFor<C>;
        const raw = run.error?.raw;
        const read: RunRawRead = !raw
          ? { status: "not-kept", holds: null }
          : raw.chars > MAX_RAW_ENTRY_CHARS
            ? {
                status: "too-large",
                holds: raw.holds,
                chars: raw.chars,
                limit: MAX_RAW_ENTRY_CHARS,
              }
            : { status: "available", holds: raw.holds, payload: FAILED_EVENT };
        return read as BridgeResultFor<C>;
      }
      case "takeDevicePrompt": {
        // Taken at once, as the host does; the answer comes after a step a test can hold.
        sent.push({ ...command });
        const taken = state.deviceRequests?.prompt === command.requestId;
        if (taken) set({ ...state, deviceRequests: { ...state.deviceRequests!, prompt: null } });
        return new Promise((resolve) =>
          timers.deferred(() => resolve({ taken } as BridgeResultFor<C>), 0),
        );
      }
      case "approveDevice":
      case "approveMoreAccess":
      case "refuseDevice": {
        sent.push({ ...command });
        return decideDevice(command) as Promise<BridgeResultFor<C>>;
      }
      case "removePhoneCodeDevice": {
        sent.push({ ...command });
        const removal: PhoneCodeRemoval = { kind: "removed" };
        return removal as unknown as BridgeResultFor<C>;
      }
      // Paired devices: one phone, connected. A scene with its own list answers these itself.
      case "pairedDevices": {
        sent.push({ ...command });
        const now = Date.now();
        const read: PairedDevicesRead = {
          kind: "listed",
          stamp: { gatewayId: "fixture-engine", target: 0, hello: 1, list: 1 },
          devices: [
            {
              id: "device-iphone",
              name: "iPhone",
              createdAt: now - 3 * 86_400_000,
              lastSeenAt: now,
              connected: true,
            },
          ],
          self: null,
        };
        return read as unknown as BridgeResultFor<C>;
      }
      case "pairedDeviceRename":
      case "pairedDeviceRemove": {
        sent.push({ ...command });
        return { kind: "done" } as unknown as BridgeResultFor<C>;
      }
      default:
        // The live scenes answer their own commands (takeBackMessage, sendAgain, sendMessage).
        return (await apply(command)) as BridgeResultFor<C>;
    }
  }

  return {
    desktopUpdates: options.desktopUpdates ?? noDesktopUpdates,
    info: options.engine
      ? { ...FIXTURE_INFO, kind: "desktop", engine: true }
      : options.other || options.wifi
        ? { ...FIXTURE_INFO, kind: "desktop" }
        : options.phone
          ? {
              ...FIXTURE_INFO,
              kind: "desktop",
              setup: { look: true, pair: true, platform: "darwin", phone: true },
            }
          : setupName
            ? setupInfo(FIXTURE_INFO, setupName)
            : options.removal
              ? {
                  ...FIXTURE_INFO,
                  kind: "desktop",
                  setup: { look: true, pair: true, platform: "darwin", local: true, install: true },
                }
              : name === "access-pinned"
                ? { ...FIXTURE_INFO, readOnly: true }
                : name === "connect-full" ||
                    name === "pairing-full" ||
                    name === "access-narrowed" ||
                    name === "access-offer" ||
                    name === "access-plain" ||
                    name === "access-plain-tailscale" ||
                    options.fullPairing
                  ? { ...FIXTURE_INFO, fullControl: true }
                  : FIXTURE_INFO,
    getState: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      startSteps();
      return () => listeners.delete(listener);
    },
    send: async (command) => {
      await apply(command);
    },
    invoke: answer,
    ...(isBotFileScene(name) || isBotPageScene(name) || options.desktopPictures
      ? { save: botFileSave(savedFiles, (run) => timers.deferred(run, 0)) }
      : options.botCopy?.save !== undefined && options.botCopy.save !== null
        ? (() => {
            const save = exportSave(options.botCopy, savedFiles, (run) => timers.deferred(run, 0));
            return save ? { save } : {};
          })()
        : {}),
    ...(options.desktopPictures
      ? {
          openPicture: async (file: { name: string; data: ArrayBuffer }) => {
            let binary = "";
            for (const byte of new Uint8Array(file.data)) binary += String.fromCharCode(byte);
            openedPictures.push({ name: file.name, data: btoa(binary) });
            return { status: "opened" as const };
          },
        }
      : {}),
    savedFiles,
    openedPictures,
    attach: async (file) => {
      const info = {
        id: `file-${++nextFileId}`,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.data.byteLength,
      };
      files.set(info.id, { ...info, bytes: new Uint8Array(file.data.slice(0)) });
      return info;
    },
    setState: (change) => set(change(state)),
    answerClaudeCheck: () => answerClaudeCheck(),
    holdClaudeChecks,
    claudeChecksHeld: () => claudeHeld,
    endClaudeSignIn: (ended) => claudeCode.endSignIn(ended),
    claudeSignIns: () => claudeCode.signIns(),
    endClaudeSetUp: (ended) => claudeCode.endSetUp(ended),
    failClaudeSetUpRead: () => claudeCode.failSetUpRead(),
    setClaudeElsewhere: (on) => claudeCode.setElsewhere(on),
    claudeSetUps: () => claudeCode.setUps(),
    sent,
    reads,
    holds: (key) => holds.get(key)?.size ?? 0,
    sendFrom: async (view, command) => {
      await apply(command, view);
    },
    onReopenRefused(listener) {
      reopenRefusals.add(listener);
      return () => reopenRefusals.delete(listener);
    },
    refuseReopen(key, error) {
      if (!releaseHold(key, PAGE_VIEW) && key in state.transcripts) {
        pageOmitted.add(key);
        publish();
      }
      for (const listener of reopenRefusals) listener(key, error);
    },
    badge: null,
    refuse: (type: string) => void railRefused.add(type),
    allow: (type: string) => void railRefused.delete(type),
    holdRail: (type: string) => void railHeld.add(type),
    releaseRail: () => {
      railHeld.clear();
      for (const resolve of railWaiting.splice(0)) resolve();
    },
    raceArchive: () => void (railRace.archive = true),
    hold: timers.hold,
    release: timers.release,
    holdSnapshots: () => {
      holdSnapshots = true;
    },
    releaseSnapshots: () => {
      holdSnapshots = false;
      if (!snapshotPending) return;
      snapshotPending = false;
      publish();
    },
    computerRefusals: () => computer?.refusals() ?? 0,
    releasePrepare: () => computer?.releasePrepare(),
    desktopUp: () => computer?.desktopUp(),
    releaseReads: () => computer?.releaseReads() ?? 0,
  };
}
