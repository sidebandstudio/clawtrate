// The contract between a host process (Electron main, the web preview host) and
// the renderer. The host owns the gateway connection; the renderer receives state
// snapshots and sends commands. Transport is IPC in Electron and a WebSocket on the web.

import type { HelpSubject } from "./diagnostics-bot.ts";
import type { StatePatch } from "./state-patch.ts";
import type { LateChoice } from "./late-questions.ts";
import { MAX_QUOTES, MAX_QUOTE_CHARS, type ReplyQuote } from "./quotes.ts";
import { asRecord } from "./mapping.ts";
import type {
  TaskModelPatch,
  TaskModelReceipt,
  TaskModels,
  TaskModelTarget,
} from "./task-model.ts";
import { MAX_GATEWAY_URL_CHARS } from "./gateway-url.ts";
import { MAX_PICTURE_CHARS } from "./avatar.ts";
import { utf8Length } from "./encoding.ts";
import {
  MAX_MEMORY_BYTES,
  type MemoryChange,
  type MemoryDocument,
  type MemoryItems,
  type MemoryList,
  type TurnContext,
  type MemoryScope,
  type BotReferences,
  type ReferenceOrigin,
} from "./memory.ts";
import type { TaskNameOutcome } from "./task-names.ts";
import type { BotGuidesAnswer } from "./guides.ts";
import type { DesktopUpdates, UpdateTrack } from "./desktop-updates.ts";
import type { ChatLinkDelivery } from "./chat-link.ts";
import type { LinkedThread } from "./thread-link.ts";
import type { DesktopNotifications } from "./notifications.ts";
import type { SpeechSource } from "./speech.ts";
import type { VoiceSource } from "./call-speech.ts";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  type AttachmentInfo,
  type AttachmentStore,
} from "./attachments.ts";
import { hostLimit, MAX_MESSAGE_CHARS, type ClawtrateClient } from "./client.ts";
import type { CheckoutDiff, FileRead, TaskFileList, WorkspacePage } from "./files.ts";
import type { HandedFileList } from "./handed-files.ts";
import type { ClaudeCodeSwitch } from "./found-accounts.ts";
import {
  MAX_REDUCED_PICTURE_BYTES,
  type ChatPictureRead,
  type SentPictureRead,
} from "./pictures.ts";
import { PictureSaveRefused, type CreatedBot } from "./accounts-engine.ts";
import type { ChatFileRead } from "./chat-files.ts";
import type {
  ClaudeCodeCheck,
  ClaudeCodeMade,
  ClaudeCodeMove,
  ClaudeCodeSetUpState,
  ClaudeCodeShown,
  ClaudeCodeSignInEnd,
  ClaudeCodeUndo,
} from "./claude-code.ts";
import { shownOf } from "./claude-code.ts";
import { MAX_BOT_LABEL_CHARS } from "./bot-label.ts";
import { INSTRUCTION_FILES, type InstructionFile } from "./bot-profile.ts";
import {
  instructionsTooLong,
  MAX_INSTRUCTION_EDIT_BYTES,
  type InstructionRead,
  type InstructionWrite,
} from "./instructions.ts";
import { MAX_BOT_JOB_CHARS } from "./bot-job.ts";
import { MAX_BOT_NAME_CHARS } from "./bot-names.ts";
import {
  modelIdProblem,
  parseModelRef,
  type ChosenDefaults,
  type DefaultsBackupEdit,
  type FolderRemoval,
  type ModelList,
  type ModelRefresh,
} from "./accounts.ts";
import { allowRefProblem, withoutProfile } from "./model-allow.ts";
import { parseInput, type ComputerFrame, type ComputerInput } from "./computer.ts";
import { MAX_SIGN_IN_BYTES, type DesktopRead } from "./desktop.ts";
import type { MachineFacts } from "./machine.ts";
import { FULL_SCOPES } from "./scopes.ts";
import {
  plainDecision,
  type DeviceDecision,
  type DeviceListRead,
  type ShownRequest,
} from "./device-approval.ts";
import type { PhoneCodeAnswer, PhoneCodeRead, PhoneCodeRemoval } from "./phone-code.ts";
import {
  MAX_OTHER_COMPUTER_LINK_CHARS,
  NO_OTHER_COMPUTER,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  type OtherComputerRead,
} from "./other-computer.ts";
import { MAX_SSH_NAME_CHARS, type FoundMachine, type MachineResult } from "./ssh-machines.ts";
import {
  MAX_PHONE_ADDRESS_CHARS,
  type PhoneAddressCode,
  type PhoneRemoval,
  type PhoneWifiCode,
  type SharingOff,
  type WifiOn,
} from "./phone-wifi.ts";
import {
  isDeviceName,
  type DevicesStamp,
  type PairedDeviceChange,
  type PairedDevicesRead,
} from "./paired-devices.ts";
import type { QuestionAnswer, RunRawRead, StepRead } from "./runs.ts";
import {
  MAX_SIDEBAR_BOTS,
  parseSidebar,
  sectionName,
  type SidebarChange,
  type SidebarPrefs,
} from "./sidebar.ts";
import { MAX_TASK_LABEL_CHARS, type ArchivedList, type ArchiveResult } from "./task-actions.ts";
import {
  MAX_ID_CHARS,
  MAX_MESSAGE_LINE_CHARS,
  MAX_NAME_CHARS,
  MAX_PHONE_CODE_ID_CHARS,
} from "./state-bounds.ts";
import type { ComputerUseChange } from "./not-run.ts";
import {
  ASK_AGENT_PROMPT_MAX_CHARS,
  ASK_AGENT_SCHEMA_MAX_CHARS,
  ASK_IMAGE_CHARS,
  ASK_IMAGE_COUNT,
} from "./types.ts";
import type {
  AgentAskEnd,
  AskableSubscriptions,
  BotClosedTo,
  AgentInstallEnd,
  AgentSignInStart,
  AllowedAction,
  EngineAgentKind,
  ImportHome,
  ImportPreview,
  ImportResult,
  ClawtrateState,
  GatewayStamp,
  PhoneStamp,
  HelloStamp,
  ImportStamp,
  ReadStamp,
  TranscriptItem,
} from "./types.ts";
import {
  MAX_SETUP_CODE_TEXT_CHARS,
  type InstallAction,
  type InstalledOpenClaw,
  type SetupCodeAnswer,
  type SetupCodeRead,
  type SetupHost,
  type SetupOffer,
} from "./setup.ts";
import {
  CHECKIN_EVERY,
  MAX_CHECKIN_EVERY_CHARS,
  MAX_CHECKIN_KEPT,
  MAX_CHECKIN_PROMPT_CHARS,
  type CheckInDraft,
  type CheckInRead,
} from "./check-ins.ts";
import {
  BRIEF_READS,
  MAX_DRAFT_KEY_CHARS,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  type BotRoutines,
  type BriefDelivery,
  type BriefRead,
  type BriefRoutineEdit,
  type NewBriefRoutine,
  type CalendarRuns,
  type RoutineRuns,
  type RoutineHistory,
  type NewRoutine,
  type Routine,
  type RoutineFields,
  type RoutineRevision,
  type RoutineRemove,
  type RoutineRestore,
  type RoutineRunNow,
  type RoutineSchedule,
  type RoutineSaveCheck,
  type RoutineWrite,
  type RunConversation,
} from "./routines.ts";
import {
  MAX_SEARCH_QUERY_CHARS,
  type FileSearch,
  type MessageSearch,
  type RoutineSearch,
} from "./search.ts";
import { MAX_MENU_QUERY_CHARS, type MenuRow } from "./composer-menus.ts";
import type { SettingsSearch } from "./gateway-schema.ts";
import type { UsageBusy, UsageReport } from "./usage-engine.ts";
import {
  CANT_CHANGE_HERE,
  holdsSecret,
  MAX_SETTING_LABEL_CHARS,
  settingPathProblem,
  MAX_SETTINGS_QUERY_CHARS,
  type ReadValue,
  type SettingChange,
  type SettingsStamp,
  type SettingValue,
} from "./gateway-settings.ts";
import {
  MAX_ROUTINE_NAME_CHARS,
  validTimeZone,
  type BudgetChange,
  type BudgetRoutine,
  type ProviderLimits,
  type WorkCounts,
  type UsagePeriod,
} from "./usage.ts";
import {
  DEFAULTS_CHOICES,
  MAX_MACHINE_NAME_CHARS,
  MAX_PATH_CHARS,
  PLACEMENT_PARTS,
  type ApprovalsFile,
  type ConfigSave,
  type DefaultsChoice,
  type MachinesView,
  type PlacementPart,
  type PlacementParts,
} from "./machines.ts";
import {
  MAX_SHARED_NAMES,
  MAX_SHOWN_NAME_CHARS,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BotDeleteReview,
} from "./bot-delete.ts";
import { fromBase64 } from "./bytes.ts";
import {
  COPY_ITEMS,
  COPY_ROWS,
  MAX_COPY_SETTING_CHARS,
  MAX_COPY_SHOWN_CHARS,
  type BotCopyOutcome,
  type BotCopySource,
  type BotExportRead,
  type ImportModelCheck,
  type CopyItem,
  type CopyPlan,
  type CopyRow,
  type CopyRowStatus,
} from "./bot-copy.ts";

export type MacView = {
  working: boolean;
  control: boolean;
  /** Another view holds control. This viewer can take it with a new press. */
  occupied?: true;
  /** This particular view lost control to another device. */
  taken?: true;
  /** Only a full frame on the controlling view can carry input. */
  frameId?: string;
  validForMs?: number;
} & ({ status: "frame"; jpeg: string } | { status: "locked" | "display" | "recording" | "failed" });

type MacPoint = { x: number; y: number };
export type MacInput =
  | ({ action: "click" | "double_click" | "right_click" | "move" } & MacPoint)
  | ({ action: "drag"; to_x: number; to_y: number } & MacPoint)
  | ({ action: "scroll"; direction: "up" | "down" | "left" | "right"; amount: number } & MacPoint)
  | { action: "key"; keys: string }
  | { action: "type"; text: string };
type MacTarget = { key: string; view: string };

export type BridgeCommand =
  | { type: "connect"; url: string; token?: string | null }
  /** Connect to the local development gateway. The host supplies its token. */
  | { type: "connectDevGateway" }
  /** Forget the gateway at this address, the one the viewer shows; refused if another is selected. */
  | { type: "disconnect"; gatewayUrl: string }
  /** A name for this gateway on this device; empty removes it. Never sent to the gateway. */
  | { type: "nameGateway"; gatewayUrl: string; name: string }
  /** Setting up on the host's computer (`setup.ts`): look there, stop, pair with what was found, start over. */
  | { type: "setupLook" }
  | { type: "setupCancel" }
  | { type: "setupConnect" }
  | { type: "setupStart" }
  | { type: "setupReset" }
  /** A pasted setup code (setup.md §13): the text goes to the host once, which reads it. */
  | { type: "setupReadCode"; text: string }
  /** Connect with the code the read `readId` found, and no other (`SetupCodeRead`). */
  | { type: "setupConnectCode"; readId: string }
  | { type: "setupCancelCode" }
  /**
   * Bots on another computer (`other-computer.ts`), answered by the desktop host on its engine:
   * read a pasted setup link, connect with it, go back to this computer's bots or to the other's,
   * forget the other, and make a phone's code there (`retry`: on a machine reached over SSH, keep
   * its engine running first, which makes its Tailscale entry).
   */
  | { type: "otherComputerRead"; text: string }
  | { type: "otherComputerConnect"; text: string }
  | { type: "otherComputerUse"; computer: "this" | "other" }
  | { type: "otherComputerForget"; homeId?: string }
  | { type: "useBotHome"; homeId: string }
  | { type: "retryBotHome"; homeId: string }
  | { type: "otherComputerPhoneCode"; retry?: boolean }
  /**
   * A phone on the same Wi-Fi (`phone-wifi.ts`), answered by the desktop host for this computer's
   * own engine: turn its listener on the local network on and make a code for it, remove the phone
   * that joined with it, and turn sharing off, which takes every device out and the local network
   * down.
   */
  | { type: "phoneWifiCode" }
  /** Only the local network turned on again, from the Sharing card. */
  | { type: "phoneWifiOn" }
  /** A code for a secure address the person typed, which leads to this computer. */
  | { type: "phoneAddressCode"; address: string }
  | { type: "phoneRemove"; deviceId: string }
  | { type: "sharingOff" }
  /**
   * Bots on a machine reached over SSH (`ssh-machines.ts`), answered by the desktop host on its
   * engine: list the person's machines, add one by its SSH name (its progress is in
   * `connection.machine`), connect it again, remove Clawtrate from it, only forget it here
   * (Clawtrate and its bots stay there), go to its bots or back to this computer's, remove the
   * phone that joined it with a code made there, and open the page of the Tailscale check its try
   * waits on (`MachineState.check`) in the browser.
   */
  | { type: "machinesFound" }
  | { type: "machineAdd"; name: string }
  | { type: "machineConnectAgain" }
  | { type: "machineRemove" }
  | { type: "machineForget" }
  | { type: "machineUse"; computer: "this" | "machine" }
  | { type: "machinePhoneRemove"; deviceId: string }
  | { type: "machineVerify" }
  /**
   * The devices let in to the engine in use (`paired-devices.ts`), answered by the desktop host on
   * that engine: read the list, then rename or remove one device of it, carrying where the list
   * was read.
   */
  | { type: "pairedDevices" }
  | { type: "pairedDeviceRename"; stamp: DevicesStamp; deviceId: string; name: string }
  | { type: "pairedDeviceRemove"; stamp: DevicesStamp; deviceId: string }
  /** Set OpenClaw up on the host's computer, after the host's own dialog (`setup.ts`). */
  | { type: "setupInstall"; action?: InstallAction }
  /** The OpenClaw Clawtrate set up on the host's computer, by its records (F-514). */
  | { type: "setupInstalled" }
  /**
   * Remove it, after the page's confirmation and then the host's own native one, which the host
   * asks before anything starts; `keepData` keeps the profile's folder.
   */
  | { type: "setupRemove"; keepData: boolean }
  /** Close the removal's report or refusal. */
  | { type: "setupCloseRemoval" }
  /** Close the connection and keep the gateway and the pairing, until `retry` reconnects. */
  | { type: "suspend"; stamp?: GatewayStamp }
  | { type: "retry"; stamp?: GatewayStamp }
  /**
   * Get help (#1649): open the panel or check again (`helpCheck`); reconnect on the route already
   * chosen and read again (`helpRepair`); close it (`helpClose`). None reaches a provider.
   */
  /**
   * `subject`: the bot whose failure Help was opened from, with that run or routine; its checks
   * are added (`diagnostics-bot.ts`).
   */
  | { type: "helpCheck"; subject?: HelpSubject }
  | { type: "helpReadAgain" }
  | { type: "helpRepair" }
  | { type: "helpClose" }
  /**
   * Hold a task open for this view. `preview`: only to look at it (Search's preview), never the
   * task the view has open, which the desktop app keeps as a machine's open chat.
   */
  | { type: "openSession"; key: string; preview?: true }
  | { type: "closeSession"; key: string }
  /**
   * Read a task this viewer holds again, as the retry of a failed history read.
   * With `failed`, the host reads only if the task is still in `error` with that error.
   */
  | { type: "reloadSession"; key: string; failed?: string }
  /** Read the page before what an open task shows: its reader reached the top (#1670). */
  | { type: "loadEarlier"; key: string }
  /**
   * Where the reader is in an open task, on another machine's engine: the message at the reading
   * line and how far its top is from it, or null at the end. The desktop app keeps it with the
   * task's kept view (`ConnectionState.saved`); every other host takes it and does nothing.
   */
  | { type: "keepPlace"; key: string; item: string | null; offset: number }
  /** Ask the gateway's owner for the interactive scopes; shown in `connection.upgrade`. */
  /** Ask the gateway's owner for the interactive tier, or with `tier: "admin"` for admin with it. */
  | { type: "requestAccess"; tier?: "admin" | "pairing"; stamp?: GatewayStamp }
  /**
   * The one-time offer of full control (setup-effortless.md §6), for the gateway and device
   * it was shown for: accept it (one request for the six), or "Keep current access".
   */
  | {
      type: "requestFullControl" | "dismissFullControl";
      gatewayUrl: string;
      deviceId: string;
      stamp: GatewayStamp;
    }
  /**
   * Send to a task this viewer has open. Files are not carried in the command:
   * they are added first (web upload path or Electron IPC) and named by id.
   */
  | {
      type: "sendMessage";
      key: string;
      text: string;
      mode: "auto" | "queue";
      attachmentIds: string[];
      /** The gateway's id of the message this one replies to (F-067). */
      replyToId?: string;
      quotes?: ReplyQuote[];
      /**
       * The keys of the tasks the composer's chips link. A host that lets a message's bot read
       * what it links reads them here, never from the text; a gateway ignores them.
       */
      linkKeys?: string[];
    }
  /**
   * Answer, or skip, a question whose wait is over (`late-questions.ts`): one ordinary message,
   * which core writes from the call's own record. It names the gateway, session, run and call the
   * card was drawn from; core refuses it anywhere else.
   */
  | {
      type: "answerLateQuestion";
      key: string;
      sessionId: string;
      runId: string;
      toolCallId: string;
      choice: LateChoice;
      stamp: GatewayStamp;
    }
  /** Add, or with `remove` take back, this person's reaction on a message the task shows (F-283). */
  | { type: "setReaction"; key: string; messageId: string; emoji: string; remove: boolean }
  /** The "Turn time limit", in minutes, for every run this client starts (F-100). */
  | { type: "setTurnLimit"; minutes: number }
  /** Clawtrate's guides in the bots' `AGENTS.md`, read now (guides.ts). */
  | { type: "readBotGuides" }
  /**
   * Undo a background skill review's change, the gateway's own way, on the gateway `stamp` names
   * (OpenClaw 2026.11.10, admin): the bot and the review a skill note's mark names.
   */
  | { type: "undoSkillChange"; agentId: string; reviewId: string; stamp: GatewayStamp }
  /** "Show external channel chats": list chats from Discord, Telegram and other channels, or not. */
  | { type: "setShowChannelChats"; on: boolean }
  /** "Show sessions from other tools": list sessions an API client, a routine or a plugin opened, or not. */
  | { type: "setShowOtherToolSessions"; on: boolean }
  /** "Show the gateway's own bot": list the gateway's default bot beside the others, or not. */
  | { type: "setShowGatewayBot"; on: boolean }
  /**
   * What the composer's "/" or "@" menu lists for a task: read now, kept nowhere (F-071, F-070).
   * `key` null is a new task not made yet, which only "@" lists for: what "/" lists is the task's.
   */
  | { type: "readComposerMenu"; key: string | null; trigger: "/" | "@"; query?: string }
  /**
   * The links of these tasks for a message or a copy (`linkTasks`): only those the sidebar lists on
   * the connected gateway whose titles carry no credential the client holds.
   */
  | {
      type: "linkTasks";
      keys: string[];
      /**
       * For a send on the engine: a key its list no longer holds is refused, naming it
       * (`refusedTaskId`), instead of left out. A gateway leaves it out as ever.
       */
      refuseUnlisted?: true;
    }
  /** Attach the person's own library skill a "/" row offers to the task, at that revision (F-071). */
  | { type: "attachLibrarySkill"; key: string; skillId: string; revision: string }
  /** Take a library skill off the task again: the attach line's Undo (F-071). */
  | { type: "detachLibrarySkill"; key: string; skillId: string }
  | { type: "retryMessage"; key: string; messageId: string }
  | { type: "deleteMessage"; key: string; messageId: string }
  | { type: "cancelQueued"; key: string; messageId: string }
  | { type: "sendQueuedNow"; key: string; messageId: string }
  /** Take a held or queued message back to edit it: its words and files, files held again under new ids. */
  | { type: "takeBackMessage"; key: string; messageId: string; replyQuotes?: true }
  /**
   * On the engine: end a sent message's link to a thread (`taskId`), held to where the chip was
   * drawn (`stamp`). The message stays; its chip says the thread is no longer linked.
   */
  | { type: "unlinkThread"; key: string; messageId: string; taskId: string; stamp: GatewayStamp }
  /**
   * On an engine that keeps calls (`ConnectionState.calls`): start a call with the task's bot, its
   * speech on this device. `voice` is the device's name for the voice its replies are spoken in
   * (null or none for the device's own); `pace` how fast, 1 being the voice's own. Answered with
   * the call's id.
   */
  | { type: "startCall"; key: string; voice?: string | null; pace?: number }
  /** Hang up the task's call; `incomplete` when it was cut mid-sentence. */
  | { type: "endCall"; key: string; callId: string; incomplete?: true }
  /** Send what the person said on the call as the task's message, said in that call. */
  | { type: "sendSpoken"; key: string; callId: string; text: string }
  /**
   * How much of a bot's reply spoken on the call the person heard before its playback was cut: a
   * place in its text, in UTF-16 units.
   */
  | { type: "heard"; key: string; callId: string; messageId: string; upTo: number }
  /** Good call or Bad call, or null to take it back. */
  | { type: "callFeedback"; key: string; callId: string; feedback: "good" | "bad" | null }
  /** Send a held message's words and files again as a new message (Try again on a failed turn). */
  | { type: "sendAgain"; key: string; messageId: string }
  | { type: "retryNotRun" | "dismissNotRun"; key: string; runId: string; stamp?: GatewayStamp }
  | {
      type: "changeNotRunComputerUse";
      key: string;
      runId: string;
      restore: boolean;
      stamp: GatewayStamp;
      /** "Turn it back on": a new write of `true` when the card has no Put back. */
      turnOn?: boolean;
    }
  /** A new task under a bot with its first message. The viewer then has it open. */
  | {
      type: "createTask";
      botId: string;
      text: string;
      label: string | null;
      /** As for `sendMessage`. */
      linkKeys?: string[];
    }
  | { type: "stopRun"; key: string; runId: string }
  /**
   * Each answer is text as typed, or a shown option named by its original place (`{option}`).
   * `stamp` is where the card was shown: with it, nothing goes to another gateway, and an earlier
   * answer whose outcome wasn't read back is read first (`ClawtrateClient.answerQuestion`).
   */
  | {
      type: "answerQuestion";
      key: string;
      questionId: string;
      answers: Record<string, QuestionAnswer[]>;
      stamp?: GatewayStamp;
    }
  /** With `skip`, a `needs_` question is answered with the skip's words (`dismissQuestion`). */
  | {
      type: "dismissQuestion";
      key: string;
      questionId: string;
      stamp?: GatewayStamp;
      skip?: true;
    }
  /**
   * Allow once, deny, or a standing allow; `expiresInDays` only with
   * `allow-always`. An approval whose text was cut is allowed only with the
   * `shownDigest` `readApprovalText` returned with its whole text.
   */
  | {
      type: "resolveApproval";
      key: string;
      approvalId: string;
      /** Sent only by the Mac consent card that explains the installation. */
      installClawtrate?: true;
      decision: "allow-once" | "allow-always" | "deny";
      expiresInDays: number | null;
      shownDigest?: string | null;
    }
  /** The whole text an approval asks about, read again and not kept. */
  | { type: "readApprovalText"; key: string; approvalId: string }
  /** Read back an approval whose last decision was refused or got no answer. */
  | { type: "checkApproval"; key: string; approvalId: string }
  /** A history item whole, read again and not kept. */
  | { type: "readHistoryItem"; key: string; itemId: string; priority?: "low" }
  /**
   * The exact raw call and result behind a step card, read whole: available,
   * or not available yet when it was too long to keep and history does not
   * hold it yet.
   */
  | { type: "readStepRaw"; key: string; stepId: string }
  | { type: "readRunRaw"; key: string; runId: string }
  /** Files the viewer attached and then removed from its draft: the host lets them go. */
  | { type: "releaseAttachments"; attachmentIds: string[] }
  /** Ask again, with its own key, for a task creation the gateway refused, or whose outcome is unknown (it may create a second task). */
  | { type: "retryCreation"; creationId: string }
  /** Forget a task creation that failed, settled or cannot be established. */
  | { type: "dismissCreation"; creationId: string }
  /** A task's files and its folder, read now. */
  | { type: "listTaskFiles"; key: string }
  /** The files the bot handed over in the task, as the gateway lists them (`HandedFileList`). */
  | { type: "listHandedFiles"; key: string; stamp: GatewayStamp }
  /** One of a task's files, by the path its list gave, from the reader its place allows. */
  | { type: "readTaskFile"; key: string; path: string }
  | { type: "listMemory"; botId: string }
  /** On the engine: the bot's memory items in every scope, the person's profile among them. */
  | { type: "listMemoryItems"; botId: string }
  /** On the engine: what the bot gets when its next turn starts in its main task. */
  | { type: "readTurnContext"; botId: string }
  /** On the engine: one memory item changed, or removed for null, saved as the person's. */
  | {
      type: "changeMemoryItem";
      botId: string;
      id: string;
      text: string | null;
      stamp: GatewayStamp;
    }
  /** On the engine: one memory item added to a scope, a task's notes by `taskId`, saved as the person's. */
  | {
      type: "addMemoryItem";
      botId: string;
      scope: MemoryScope;
      taskId?: string;
      text: string;
      /** The reference it was saved from (#3857). */
      from?: ReferenceOrigin;
      stamp: GatewayStamp;
    }
  /** On the engine: what the bot has of the references a person gave it (#3857). */
  | { type: "listBotReferences"; botId: string }
  /** On the engine: the text of one file in the bot's `references/`, as it is now. */
  | { type: "readBotReference"; botId: string; name: string }
  /** On the engine: a person's text file put in the bot's `references/` for it to use. */
  | { type: "addBotReference"; botId: string; name: string; text: string; stamp: GatewayStamp }
  /** On the engine: a file taken out of the bot's `references/`; what it remembered stays. */
  | { type: "removeBotReference"; botId: string; name: string; stamp: GatewayStamp }
  | { type: "readMemory"; botId: string; path: string }
  | {
      type: "writeMemory";
      botId: string;
      path: string;
      /** Where the draft was read (`GatewayStamp`): nothing is written anywhere else. */
      stamp: GatewayStamp;
      expectedHash: string | null;
      content: string | null;
    }
  /** One page of a folder of a bot's workspace ("" is its root). */
  | { type: "listWorkspace"; botId: string; path: string; offset: number }
  /**
   * A file of a bot's workspace, with the size its listing gave. `key` names the
   * open task whose asset reader may send media, when its folder is the workspace.
   */
  | {
      type: "readWorkspaceFile";
      botId: string;
      path: string;
      size: number | null;
      key: string | null;
    }
  /** The checkout's patch for one of a task's files. */
  | { type: "readCheckoutDiff"; key: string; path: string }
  /**
   * A picture the bot handed over in the task, by the id its message gave (`ChatPictureRead`).
   * `offset`: the next piece of one read a piece at a time (`PicturePiece`).
   */
  | {
      type: "readChatPicture";
      key: string;
      artifactId: string;
      stamp?: GatewayStamp;
      offset?: number;
    }
  /** A file that isn't a picture the bot handed over, by the id its message gave (`ChatFileRead`). */
  | {
      type: "readChatFile";
      key: string;
      artifactId: string;
      /** The gateway whose history drew the row: the file is read only while it is still that one. */
      stamp: GatewayStamp;
    }
  /**
   * A picture you sent (`SentPictureRead`): by the outgoing message's id, or the key history
   * stored its row under, and its place among the message's files. From this app's own copy,
   * or read back from the gateway; `stamp` is where the conversation was drawn, and a read
   * back goes only to that gateway.
   */
  | {
      type: "readSentPicture";
      key: string;
      messageKey: string;
      index: number;
      stamp?: GatewayStamp;
      /** The next piece of one read a piece at a time (`PicturePiece`). */
      offset?: number;
    }
  /** The next part of a file on its way to this viewer (`FileTransferStart`). */
  | { type: "readFileChunk"; id: string; index: number }
  /** Drop a file's transfer. */
  | { type: "releaseFile"; id: string }
  // Routines (automation.md sections 3 to 8), at the read tier. Reads answer and keep nothing.
  | { type: "refreshRoutines" }
  /** One bot's routines, when the kept list is missing some of the gateway's. */
  | { type: "readBotRoutines"; botId: string }
  /** A page of a routine's runs in the gateway's order, newest finished first, from `offset`. */
  | { type: "readRoutineRuns"; id: string; offset: number }
  /** On the engine: a page of every routine's runs, or one bot's, newest first, from `offset`. */
  | { type: "readRoutineHistory"; botId: string | null; offset: number }
  /** Every routine's runs that started from `from` to `to` (epoch ms), for the calendar. */
  | { type: "readCalendarRuns"; from: number; to: number }
  /** One run's conversation, when the gateway keeps it; the run by its id, else its start. */
  | {
      type: "readRunConversation";
      id: string;
      runId: string | null;
      runAt: number;
      sessionKey: string | null;
    }
  // Changing routines (automation.md sections 9 and 10). The engine refuses each below admin.
  // `stamp` is where a draft was opened: a write waits for it to match.
  | { type: "createRoutine"; input: NewRoutine; key: string; stamp: GatewayStamp }
  /**
   * On an engine that keeps briefs (`ConnectionState.briefs`): make a brief routine, the engine's
   * `checkin.create` with its `purpose`, `reads` and `deliver`, and its `taskId` only on an engine
   * that takes one (`ConnectionState.briefRoutines`). Answered as a routine's write.
   */
  | { type: "createBriefRoutine"; input: NewBriefRoutine; commandId?: string; stamp: GatewayStamp }
  /** The id made by this create on this engine, or null without its receipt. */
  | { type: "readRoutineCreate"; commandId: string; stamp: GatewayStamp }
  /**
   * On an engine that keeps briefs: change a brief routine's name, message, schedule, reads or
   * delivery, the engine's `checkin.update` with only the fields `edit` gives.
   */
  | {
      type: "updateBriefRoutine";
      id: string;
      edit: BriefRoutineEdit;
      ifChange?: string;
      stamp: GatewayStamp;
    }
  /**
   * After a create whose answer never came: the routine its draft made, found
   * by the draft's key, against `input`. Refused when any other gateway answers.
   */
  | { type: "checkRoutineCreate"; key: string; input: RoutineFields; stamp: GatewayStamp }
  /** After an edit whose answer never came, as `updateRoutine` was sent it. */
  | {
      type: "checkRoutineUpdate";
      id: string;
      original: RoutineFields;
      edit: RoutineFields;
      expected: RoutineFields;
      stamp: GatewayStamp;
    }
  /**
   * One routine as the gateway has it now; reads only. With `gateway`, a
   * read-back of a write: answered by any other gateway, it is refused.
   */
  | { type: "readRoutine"; id: string; stamp?: GatewayStamp }
  /** `original` is what the editor opened with; only what differs from it is written. */
  | {
      type: "updateRoutine";
      id: string;
      original: RoutineFields;
      edit: RoutineFields;
      expected: RoutineRevision;
      stamp: GatewayStamp;
    }
  /**
   * `listedOn` is the routines list the row came from (`RoutinesState.listedOn`), and `stamp`
   * where it was read: a list number starts again with the host, the stamp's target does not.
   */
  | {
      type: "setRoutineEnabled";
      id: string;
      enabled: boolean;
      /**
       * On the engine, pausing with Undo of a resume: `imported` puts back one that came over with
       * its bot as it was. Any other pause is the person's.
       */
      pausedReason?: "imported";
      /**
       * An Undo's: the pause or resume it undoes (`RoutineWrite.change`). The engine does nothing
       * once that change is superseded; null, for one that changed nothing, sends nothing.
       */
      ifChange?: string | null;
      listedOn: number;
      stamp: GatewayStamp;
    }
  | { type: "runRoutineNow"; id: string; listedOn: number; stamp: GatewayStamp }
  | { type: "removeRoutine"; id: string; ifChange?: string; listedOn: number; stamp: GatewayStamp }
  /**
   * Undo of a delete: puts back a routine the engine still keeps (`RoutineRemove.restorable`).
   * `ifChange`: the delete it undoes (`RoutineRemove.change`); nothing is done once superseded.
   */
  | {
      type: "restoreRoutine";
      id: string;
      ifChange?: string;
      listedOn: number;
      stamp: GatewayStamp;
    }
  // Provider accounts (bots.md sections 3 to 11). Writes need admin.
  /**
   * Read the accounts, sign-ins, bindings and catalogue again. `named`, from Providers only: on the
   * engine, each added subscription is also looked at on its own folder. `fresh`, from a person's
   * Check again: on the engine, the agents are looked at again however recent the last look.
   */
  | { type: "refreshAccounts"; named?: true; fresh?: true }
  /** Ask the gateway's finder for model accounts on its computer: admin, once a connection. */
  | { type: "findAccounts" }
  /**
   * On the engine, an agent's program on its computer: install it with its maker's own installer,
   * or start or stop the program's own sign-in there. Nothing the person types goes with them.
   */
  | { type: "installAgent"; agent: EngineAgentKind }
  /**
   * On the engine, its own update from its signed feed, as `engineUpdate` in the state shows it:
   * check for a newer version; update, at once with `now`, which stops the bots' running turns, or
   * else once no task is running; and dismiss, which ends a wait or clears what it showed.
   */
  | { type: "checkEngineUpdate" }
  | { type: "updateEngine"; now?: true }
  | { type: "dismissEngineUpdate" }
  /**
   * `away`: for a person at another computer, the sign-in that opens nothing there: its address,
   * and the device way's code, come in the answer alone, for the screen that asked.
   */
  | { type: "signInAgent"; agent: EngineAgentKind; away?: true }
  | { type: "stopAgentSignIn"; agent: EngineAgentKind; away?: true }
  /** The code an away sign-in's page showed, for that sign-in alone: kept nowhere. */
  | { type: "sendAgentSignInCode"; agent: EngineAgentKind; code: string }
  /**
   * On the engine, one question asked of a subscription's own agent outside any bot or task, on
   * the model named, with the shape its answer must have when one is given; no task is made and
   * nothing is kept. One at a time on a connection: `stopAskingAgent` stops it. Which
   * subscriptions can answer one: `listAskableSubscriptions`.
   */
  | {
      type: "askAgent";
      /** A separate artwork request on a subscription offering ChatGPT plan generation. */
      illustration?: true;
      wait?: "short" | "long";
      /** PNG previews in the order shown, as base64 without a URL or file name. */
      images?: string[];
      subscription: string;
      model: string;
      /** One of the levels the model lists; left out, the agent uses its own. */
      effort?: string;
      prompt: string;
      schema?: Record<string, unknown>;
    }
  | { type: "stopAskingAgent" }
  | { type: "listAskableSubscriptions" }
  /**
   * On the engine, bringing bots over from another product's home on its computer: the homes it
   * found, one home's bots, start bringing the chosen ones over on `agent`, stop, how one ended,
   * and undo: remove the bots of `sources` that import made, and the chats it made for the others.
   * `path` is a folder the person chose: the engine keeps none, so it goes with each call about
   * that home. `stamp`: the connection a start, stop or undo was sent on; the engine's side refuses
   * one sent on another.
   */
  | { type: "importHomes"; path?: string }
  | { type: "importPreview"; home: string; path?: string }
  | {
      type: "importStart";
      /** Chosen before sending so the window can still check if the host's reply is lost. */
      ref?: string;
      home: string;
      path?: string;
      bots: string[];
      /** One agent for all bots, or one per source. */
      agent: EngineAgentKind | Record<string, EngineAgentKind>;
      /** For some of `bots`, by source: the picture the list showed, base64 of a PNG. */
      pictures?: Record<string, string>;
      stamp?: ReadStamp;
    }
  | { type: "importStop"; importId: string; stamp?: ReadStamp }
  /**
   * What became of a start whose answer never came (`importStart`'s `ref`), read once on the
   * connection `stamp` names, on the engine it went to.
   */
  | { type: "importStarted"; ref: string; stamp: ImportStamp }
  /**
   * Keeps that start from starting later, on the connection `stamp` names. Only a read after it
   * says what became of the start.
   */
  | { type: "importSettle"; ref: string; stamp: ImportStamp }
  /** The window is done with that start's `ref`: the host forgets it. */
  | { type: "importRelease"; ref: string }
  | { type: "importResult"; importId: string }
  | { type: "importUndo"; importId: string; sources: string[]; stamp?: ReadStamp }
  /**
   * Claude Code on the Mac that runs the gateway (#1657): whether it is there and signed in to a
   * Claude plan. Answered by the desktop host for a gateway on its own Mac; any other host, and
   * any other gateway, gets `unavailable`.
   */
  | { type: "checkClaudeCode" }
  /**
   * Point one bot at Claude Code, on the gateway its Accounts page was read on (`stamp`).
   * Answered only by the desktop host, for a gateway proven to be on its own Mac, connected now;
   * every other host refuses it.
   */
  | { type: "useClaudeCode"; botId: string; stamp: GatewayStamp; shown: ClaudeCodeShown }
  /**
   * Undo of that move, by the id the host gave it: the host keeps what the move changed. With the
   * mode and the connection its result card showed (F-681): the host refuses it when either changed.
   */
  | { type: "undoClaudeCode"; id: string; stamp: GatewayStamp; shown: ClaudeCodeShown }
  /**
   * Switch one bot to Claude Code's sign-in on the gateway's computer, through the gateway's own
   * activation (#934), on the gateway `stamp` names. `connectedAt`: the hello of the connection the
   * offer was shown on; on any other the press sends nothing. Any host.
   */
  | {
      type: "switchToClaudeCode";
      botId: string;
      stamp: GatewayStamp;
      connectedAt: number | null;
    }
  /**
   * The moves of this host's making that stand on the gateway `stamp` names, the latest for each
   * bot: the page draws Undo from this answer alone. None from every other host.
   */
  | { type: "claudeCodeMoves"; stamp: GatewayStamp }
  /**
   * First-bot setup's and New bot's bot made on the plan: made with a Claude model the gateway
   * lists, then moved as `useClaudeCode` is. Answered only by the desktop host, as it is.
   */
  | {
      type: "createClaudeCodeBot";
      name: string;
      avatar: string | null;
      job?: string;
      stamp: GatewayStamp;
      shown: ClaudeCodeShown;
    }
  /**
   * Sign in to Claude Code on the gateway's Mac: the host starts Claude Code's own sign-in, the
   * program its own check has just found signed out, and answers once its wait ends. Only the
   * stamp crosses: what is started, and how, is the host's alone. Answered only by the desktop
   * host, for a gateway on its own Mac; every other host refuses it.
   */
  | { type: "signInClaudeCode"; stamp: GatewayStamp }
  /** Cancel of that sign-in: the host ends what it started. Nothing anywhere else. */
  | { type: "cancelClaudeCodeSignIn"; stamp: GatewayStamp }
  /**
   * Set up: the host fetches Anthropic's installer and starts it under its lock, where its own
   * check has just found no Claude Code. Only the stamp crosses. Answered only by the desktop host,
   * for a gateway on its own Mac; every other host refuses it.
   */
  | { type: "setUpClaudeCode"; stamp: GatewayStamp }
  /** What the card shows of Set up. `none`, not available, from every other host. */
  | { type: "claudeCodeSetUp" }
  /**
   * Read one provider's full list for "View more" (bots.md section 9). The answer is this
   * command's result, kept nowhere.
   */
  | { type: "loadModelCatalog"; provider: string }
  /**
   * Refresh in the Model menu (#565): ask the gateway to look for one provider's models again,
   * for the gateway the screen was read on (`stamp`). What it found is this command's result,
   * kept nowhere; the rows go into the accounts' `models`.
   */
  | { type: "refreshModels"; provider: string; stamp: GatewayStamp }
  /** Read one bot's stored order again: the lock's evidence. */
  | { type: "checkLock"; botId: string }
  /** Start one of the gateway's sign-ins, for the bot the person works on (or null). */
  | { type: "startSignIn"; methodId: string; botId: string | null; signInId?: string }
  /** The code or address pasted back, or a company address. Sent once and kept nowhere. */
  | { type: "answerSignIn"; value: string; setupToken?: true }
  | { type: "cancelSignIn"; signInId?: string; setupToken?: true }
  /** With `signInId`, only that sign-in is let go. */
  | { type: "dismissSignIn"; signInId?: string }
  /** Read again where a finished sign-in's account landed, after that read failed. */
  | { type: "recheckSignIn" }
  | { type: "chooseSignInAccount"; profileId: string }
  /** An API key the person typed. Sent once to the gateway and kept nowhere. */
  /** `stamp` is where Connect was opened: a key goes only to that gateway. */
  /** `signInId`: the screen's own id, carried by the key's sign-in when one runs (`request`). */
  | {
      type: "saveApiKey";
      provider: string;
      key: string;
      botId: string | null;
      stamp: GatewayStamp;
      signInId?: string;
    }
  /**
   * On the engine, from Settings › Providers: `stamp` is where the page was read, and `was` the name
   * it showed, so a rename never overwrites a newer one.
   */
  | {
      type: "setAccountLabel";
      profileId: string;
      label: string;
      stamp?: GatewayStamp;
      was?: string;
    }
  /**
   * `stamp` is where the confirmation was opened: another gateway can have the same profile id.
   * `moveBotsTo`, on the engine: the account of the same agent its bots move to as it is removed.
   */
  | { type: "disconnectAccount"; profileId: string; stamp: GatewayStamp; moveBotsTo?: string }
  /** On the engine: new bots of the account's agent start on it. */
  | { type: "setNewBotsStart"; profileId: string }
  /** On the engine, the owner's own app: the account's moved or changed folder is still theirs. */
  | { type: "confirmAccountHome"; profileId: string }
  /** New bot: its name and picture, and the account it runs on (null: the gateway chooses). */
  | {
      type: "createBot";
      name: string;
      avatar: string | null;
      account: string | null;
      provider: string;
      model: string;
      effort: string | null;
      verifyAccountModel?: boolean;
      /** What the person said the bot is for: kept in its instructions (`bot-job.ts`). */
      job?: string;
      /** Whether it asks before changes; none is the engine's default, which asks. */
      permissions?: "full" | "ask";
      /** Where New bot was read (`GatewayStamp`); nothing is created anywhere else. */
      stamp: GatewayStamp;
    }
  /**
   * `failedOnly`: let go only a create that failed and made nothing, never a bot left to finish,
   * whose record may have landed after the caller's answer.
   */
  | { type: "dismissBotCreation"; failedOnly?: true }
  /**
   * New bot's first message, in the new bot's open main conversation: sent only while the host
   * still has the gateway and target `stamp` names, and the connection may write.
   */
  | {
      type: "sendSetupMessage";
      key: string;
      text: string;
      stamp: GatewayStamp;
      /** An ask's own message id (#1750), the same for every press of that ask or offer. */
      id?: string;
    }
  /** Undo of a bot the Main Bot made (`bot-requests.ts`): only that bot, only while unwritten to. */
  | { type: "undoNewBot"; run: string; stamp: GatewayStamp }
  /** Close a Made line on this device. */
  | { type: "dismissNewBot"; run: string }
  /** A bot's job, read now from its instructions (`bot-job.ts`): null when it has none. */
  | { type: "readBotJob"; botId: string }
  /** Change a bot's job, held to where Settings read it (`stamp`); read back before it counts. */
  | { type: "setBotJob"; botId: string; job: string; stamp: GatewayStamp; expected?: string | null }
  /** Finish a bot whose creation is partial, by its id, on the gateway New bot was showing. */
  | { type: "finishBot"; botId: string; stamp: GatewayStamp; account?: string }
  /** A bot's account, model and fallbacks: `stamp` is where its settings were read. */
  | {
      type: "changeBotAccount";
      botId: string;
      account: string | null;
      provider: string;
      model: string;
      effort: string | null;
      stamp: GatewayStamp;
    }
  | {
      type: "setBotModel";
      botId: string;
      model: string;
      effort: string | null;
      stamp: GatewayStamp;
    }
  | { type: "removeBotFallbacks"; botId: string; stamp: GatewayStamp }
  /** Settings › Models: the defaults every bot uses (gateway-settings.md section 4.1). */
  | {
      type: "setModelDefaults";
      values: ChosenDefaults;
      restart: boolean;
      stamp: GatewayStamp;
      edit?: DefaultsBackupEdit;
      changeId?: string;
    }
  | { type: "putBackModelDefaults"; stamp: GatewayStamp; changeId: string; restart?: boolean }
  /**
   * Settings › OpenClaw (gateway-settings.md sections 5 and 7): one edit of one setting, with the
   * value its control was drawn from, on the connection the screen was drawn on.
   */
  | {
      type: "changeGatewaySetting";
      path: string;
      value: SettingValue;
      shown: ReadValue;
      label?: string;
      stamp: SettingsStamp;
    }
  /** Save and restart: every waiting edit, in one write, on the connection the screen showed. */
  | { type: "saveGatewaySettings"; stamp: SettingsStamp }
  /** All OpenClaw settings: the settings matching a search, read on the screen's connection. */
  | { type: "searchGatewaySettings"; query: string; stamp: SettingsStamp }
  | { type: "discardGatewaySettings" }
  /** Keep one value of the conflict the screen showed: the other device's and the edit's own. */
  | {
      type: "settleGatewaySetting";
      path: string;
      keep: "mine" | "theirs";
      since: ReadValue;
      value: SettingValue;
      stamp: SettingsStamp;
    }
  /**
   * Put back the model a setup sign-in gave a bot (#932): `before` again, only while the bot still
   * has `after`.
   */
  | {
      type: "putBackModel";
      botId: string;
      before: string | null;
      after: string | null;
      stamp: GatewayStamp;
    }
  /**
   * The Effort menu (#799): the bot's effort alone, for the model the menu was drawn for, which
   * the host checks is still the bot's.
   */
  | {
      type: "setBotEffort";
      botId: string;
      provider: string;
      model: string;
      effort: string;
      stamp: GatewayStamp;
    }
  | { type: "setBotComputer"; botId: string; on: boolean; stamp: GatewayStamp }
  /** On the engine: whether the person's profile goes into the bot's turns. */
  | { type: "setBotUsesProfile"; botId: string; on: boolean; stamp: GatewayStamp }
  /** The bot's fast mode switch: `agents.entries.<bot>.fastModeDefault` alone (`fast-mode.ts`). */
  | { type: "setBotFastMode"; botId: string; on: boolean; stamp: GatewayStamp }
  /**
   * On the engine: what it stops the bot from doing (tools denied by pattern, the only files it may
   * change), as a whole; null clears them.
   */
  | { type: "setBotRules"; botId: string; rules: BotRulesChange | null; stamp: GatewayStamp }
  /** Takes one action off the bot's list: it asks again next time. */
  | { type: "removeAllowedAction"; botId: string; action: AllowedAction; stamp: GatewayStamp }
  /** On the engine: whether the bot asks before it changes anything, held to the screen's stamp. */
  | { type: "setBotPermissions"; botId: string; permissions: "full" | "ask"; stamp: GatewayStamp }
  /** On the engine: which other bots may not message the bot; null opens it to every bot. */
  | { type: "setBotClosedTo"; botId: string; closedTo: BotClosedTo | null; stamp: GatewayStamp }
  /**
   * "Allow <model>" (#799): the model the button names, `provider` and `model` as the refusal
   * read them, onto the model list that refuses it, while the bot still runs on it.
   */
  | { type: "allowBotModel"; botId: string; provider: string; model: string; stamp: GatewayStamp }
  /**
   * Undo of the line that says a model was added to a bot's model list (#799), for the addition
   * shown: its bot and its id.
   */
  | { type: "undoModelAllowed"; botId: string; id: string; stamp: GatewayStamp }
  /**
   * Undo a name a bot took, for the change `run` names (`ClawtrateState.botNames`,
   * `botNameRecord`), putting back `from`, the name its button showed; and put a name line away
   * on this device.
   */
  | { type: "undoBotName"; botId: string; run: string; from: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a skill the bot made or changed in a turn, its `skill-learned` line's
   * `changeId`. A new skill is archived; a changed one gets its earlier text back, the replaced
   * text archived. Refused once the skill changed again.
   */
  | { type: "undoLearnedSkill"; botId: string; changeId: string; stamp: GatewayStamp }
  /** On the engine: the bot's own skills, from its folder, and its agent's, as last reported. */
  | { type: "listBotSkills"; botId: string }
  /** On the engine: one of the bot's own skills, its description and instructions apart. */
  | { type: "readBotSkill"; botId: string; name: string }
  /** On the engine: a new skill of the bot's own, `skills/<name>/SKILL.md`. */
  | {
      type: "addBotSkill";
      botId: string;
      name: string;
      description: string;
      text: string;
      /** The reference its steps came from (#3857). */
      from?: ReferenceOrigin;
      stamp: GatewayStamp;
    }
  /**
   * On the engine: a skill's description and instructions written back as its `SKILL.md`, the rest
   * of its front matter kept; refused when the file changed since `hash` was read.
   */
  | {
      type: "saveBotSkill";
      botId: string;
      name: string;
      description: string;
      text: string;
      hash: string;
      stamp: GatewayStamp;
    }
  /** On the engine: one of the bot's own skills archived; `restoreBotSkill` puts it back. */
  | { type: "removeBotSkill"; botId: string; name: string; stamp: GatewayStamp }
  | { type: "restoreBotSkill"; botId: string; archived: string; stamp: GatewayStamp }
  | { type: "dismissBotName"; botId: string; run: string; stamp: GatewayStamp }
  /**
   * On the engine: put back an item the bot forgot in its turn `turnId`, from its archive, where it
   * was and as whoever saved it. `text` is the item's text, or its start, as its row has it.
   * Refused once the item is back, or its entry is gone from the archive.
   */
  | {
      type: "undoForgottenMemory";
      botId: string;
      turnId: string;
      text: string;
      stamp: GatewayStamp;
    }
  /**
   * On the engine: the item a bot replaced in its turn `turnId` (`replace_memory`) in the call of
   * work item `itemId`, `text` being what it replaced it with, or its start, as its row has it.
   */
  | { type: "readMemoryChange"; botId: string; turnId: string; itemId: string; text: string }
  /**
   * On the engine: Undo of that replacement, which puts back what the item was only while the very
   * item the bot wrote is there. Refused, saying what it reads now, once it changed since.
   */
  | {
      type: "undoMemoryChange";
      botId: string;
      turnId: string;
      itemId: string;
      text: string;
      stamp: GatewayStamp;
    }
  /**
   * The person's own edits where a bot is shown (bots.md section 25): a name, through the one
   * rename path with its record and Undo, and a label (empty takes it away). `seen` is what the
   * field started from: nothing is sent once the gateway holds another.
   */
  | { type: "renameBot"; botId: string; name: string; seen: string; stamp: GatewayStamp }
  | { type: "setBotLabel"; botId: string; label: string; seen: string | null; stamp: GatewayStamp }
  /**
   * A bot's instructions (`instructions.ts`, F-040): both files read now, and one saved, held to the
   * hash it was read with (null: to its absence), only to the gateway the page was read from.
   */
  | { type: "readBotInstructions"; botId: string; stamp: GatewayStamp }
  | {
      type: "writeBotInstruction";
      botId: string;
      name: InstructionFile;
      content: string;
      expectedHash: string | null;
      stamp: GatewayStamp;
    }
  /**
   * Update OpenClaw, after its confirmation (`ClawtrateState.openclawUpdating`): sent only to the
   * gateway the screen showed (`stamp`). Dismiss puts away a finished update's line.
   */
  | { type: "startOpenClawUpdate"; stamp: GatewayStamp }
  | { type: "dismissOpenClawUpdate" }
  /** Ask where updating stands (reads only), and stop waiting on a lost press. */
  | { type: "checkOpenClawUpdate" }
  | { type: "releaseOpenClawUpdateHold" }
  /** A bot's new picture (bots.md section 8): a PNG data URL, a creature's with its choice inside. */
  | {
      type: "setBotPicture";
      botId: string;
      avatar: string;
      /** The picture Edit picture showed (`pictureDigest`): saved only while it is still that one. */
      expected: string | null;
      /** Where Edit picture was read (`GatewayStamp`); nothing is written anywhere else. */
      stamp: GatewayStamp;
      /** `readBotPicture`'s answer as Edit picture opened: the settings it writes under, if any. */
      read?: string | null;
    }
  /** The settings Edit picture opens on, where the gateway has no bots plugin (reads only). */
  | { type: "readBotPicture"; botId: string; stamp: GatewayStamp }
  // Check-ins (`check-ins.ts`). Saving needs admin.
  | { type: "refreshCheckIns"; botId?: string }
  /** The draft as `CheckInDraft` says. The outcome is `checkIns.save`. */
  | ({ type: "saveCheckIn"; saveId: string; botId: string } & CheckInDraft)
  | { type: "dismissCheckInSave"; saveId: string }
  /**
   * The rail's task actions (`task-actions.ts`). They act on any task the rail
   * lists, open in this view or not, and each stays at `operator.write`.
   * `newTask` answers the new task's key; the viewer opens it as it opens any task.
   */
  | { type: "newTask"; botId: string; label: string | null }
  /** A bot's replacement first task, "Main" (F-424). */
  | { type: "newMainTask"; botId: string }
  /** `stamp` as for archiving. */
  | { type: "listTaskModels"; task: TaskModelTarget; stamp: GatewayStamp }
  /**
   * `connectedAt`: the hello of the connection the screen was read on; when given, the change is
   * refused on any other connection, and the task is read fresh once before it is written.
   */
  | {
      type: "setTaskModel";
      task: TaskModelTarget;
      stamp: GatewayStamp;
      patch: TaskModelPatch;
      connectedAt?: number | null;
    }
  | { type: "renameTask"; key: string; label: string; stamp: GatewayStamp }
  /** "Regenerate name" (`task-names.ts`): what it did, as `TaskNameOutcome`. `stamp` as for archiving. */
  | { type: "regenerateTaskName"; key: string; sessionId: string; stamp: GatewayStamp }
  | { type: "pinTask"; key: string; pinned: boolean; stamp: GatewayStamp }
  /**
   * Mark unread or read; `opened` is the read of opening a task, made only while the connection
   * writes, so it asks for no access and carries no stamp. The person's mark has `stamp` as for
   * archiving.
   */
  | { type: "markTask"; key: string; unread: boolean; opened: true }
  | { type: "markTask"; key: string; unread: boolean; opened: false; stamp: GatewayStamp }
  /**
   * Archive; `stop` stops an active run first ("Stop and archive"). `stamp` is where the rail
   * listed the task: a restored copy has the same keys, so nothing goes anywhere else.
   */
  | { type: "archiveTask"; key: string; stop: boolean; stamp: GatewayStamp }
  /** Restore an archived task; with `stamp` (where the list was read), as for archiving. */
  | { type: "restoreTask"; key: string; stamp?: GatewayStamp }
  /** Delete a task and its transcript, stopping an active run first. `stamp` as for archiving. */
  | { type: "deleteTask"; key: string; stamp: GatewayStamp }
  /** A bot's archived tasks, read now. */
  | { type: "listArchived"; botId: string }
  /**
   * Change the rail's arrangement on the gateway; `base` is this device's, used when the gateway
   * holds none. With `stamp` (where the arrangement was read), as for archiving.
   */
  | {
      type: "changeSidebar";
      change: SidebarChange;
      base: SidebarPrefs | null;
      stamp?: GatewayStamp;
    }
  | { type: "viewMac"; key: string; full: boolean; view?: string; stamp: HelloStamp }
  | { type: "controlMac"; take: boolean; remote?: MacTarget; stamp: HelloStamp }
  | { type: "inputMac"; remote: MacTarget; frameId: string; input: MacInput; stamp: HelloStamp }
  /**
   * The Computer tab (`computer.ts`). `computerShow` makes this viewer's pane
   * about one of its open tasks and answers the pane's id in
   * `state.computer.panes`; the others act on that pane. Leaving gives
   * control back first and ends the view.
   */
  | { type: "computerShow"; key: string }
  | { type: "computerLeave" }
  | { type: "computerTabs" }
  | { type: "computerChoose"; targetId: string }
  | { type: "computerWatch" }
  | { type: "computerStopWatching" }
  /** The view's newest frame once newer than `after`; null when there is none within the wait. */
  | { type: "computerFrame"; n: number; after: number }
  | { type: "computerTake" }
  | { type: "computerCancelTake" }
  /** Input for the held tab: sent only while this viewer holds the lease. */
  | { type: "computerInput"; input: ComputerInput }
  /** Give control back; with `answer`, the question's option goes once the release is confirmed. */
  | {
      type: "computerRelease";
      answer: { questionId: string; itemId: string; option: number } | null;
    }
  | { type: "computerCheck" }
  | { type: "computerStopTask" }
  /**
   * The gateway's own computer (`desktop.ts`), on this viewer's pane: read it again, turn Host
   * Desktop on, sign in to the computer, swap Watching and Take control, and the observer's
   * bytes both ways (`n`: the observer's number; `data`: base64).
   */
  | { type: "desktopRetry" }
  | { type: "desktopSetUp" }
  | { type: "desktopSignIn"; username: string; password: string }
  | { type: "desktopControl"; control: boolean }
  | { type: "desktopRead"; n: number }
  | { type: "desktopWrite"; n: number; data: string }
  /** Where a task's bot runs its commands, and the named nodes' records, read now. */
  | { type: "readMachine"; key: string; nodes: string[]; probe: boolean }
  /** A bot's usage, or every bot's (`botId` null), for a period in this person's time zone; read now. */
  | {
      type: "readUsage";
      botId: string | null;
      period: UsagePeriod;
      timeZone: string;
      detail: boolean;
      stamp?: GatewayStamp;
    }
  | { type: "readUsageLimits"; stamp: GatewayStamp }
  /** On the engine, the runs it started since `since`, by bot, routine and source; read now. */
  | { type: "readWorkCounts"; stamp: GatewayStamp; since: number }
  /** Set or remove a warning budget, kept with the gateway. */
  | { type: "changeBudget"; change: BudgetChange }
  /** Count the budgets and read the providers' limits again now. */
  | { type: "refreshUsage" }
  /** The routines a budget can be set for, read now. */
  | { type: "listRoutines" }
  // Search (search.md). Read now, never kept; the query is never logged.
  /**
   * `sessions.search` across bots, or one bot's with `botId`. On the engine, `stamp` is the
   * connection the palette asked on: refused on any other, and each page goes once.
   */
  | { type: "searchMessages"; query: string; botId: string | null; stamp?: HelloStamp }
  /** One page of `cron.list` matching the query. */
  | { type: "searchRoutines"; query: string; offset: number }
  /** One bot's file names, through its newest listed task. */
  /**
   * `search`: the palette's own number for the query it asks for. On the engine, a search of
   * another number still waiting its turn is no longer wanted and is not sent.
   */
  | { type: "searchFiles"; query: string; botId: string; search?: number; stamp?: HelloStamp }
  /** The palette closed: on the engine, its searches still waiting their turn are not sent. */
  | { type: "endFileSearches" }
  // Where a bot runs and Machines (controls.md sections 14 and 15). Read now, never kept;
  // writes are read back before they answer, and need admin (or pairing for names and removals).
  /** One part of where a bot runs; the parts are read apart, so one that hangs holds back only itself. */
  | { type: "readPlacement"; botId: string; part: PlacementPart }
  | { type: "readMachines" }
  | {
      type: "setCommandMachine";
      botId: string;
      host: "gateway" | "node";
      nodeId: string | null;
      /** The configuration revision the page showed (the commands part's `configHash`). */
      baseHash: string | null;
    }
  | { type: "setBotWorkspace"; botId: string; path: string }
  | {
      type: "setMachineDefaults";
      machineId: string;
      choice: DefaultsChoice;
      expectedHash: string | null;
    }
  | { type: "renameMachine"; nodeId: string; name: string }
  /** `stamp` is where Machines was read: a removal goes only to that gateway. */
  | { type: "removeMachine"; nodeId: string; stamp: GatewayStamp }
  | { type: "renameDevice"; deviceId: string; name: string }
  | { type: "removeDevice"; deviceId: string; stamp: GatewayStamp }
  /**
   * Connect a phone (F-506), only on a host with its own dialog: the host shows it, then asks for
   * a limited code on the very connection `stamp` names (its hello count); the code comes back as
   * this command's answer only. Each of the three answers a value with a kind, never the
   * gateway's words.
   */
  | { type: "makePhoneCode"; stamp: PhoneStamp }
  /** What became of that code: used, and by which device, on the connection it came from. */
  | { type: "readPhoneCodeUse"; setupId: string; stamp: PhoneStamp }
  /** Remove the device that exactly that code let in, on the connection it came from. */
  | { type: "removePhoneCodeDevice"; setupId: string; deviceId: string; stamp: PhoneStamp }
  /** Waiting devices (setup-effortless.md §5): the list read again, the one opened by itself, a pick. */
  | { type: "readDeviceRequests" }
  | { type: "takeDevicePrompt"; requestId: string }
  | {
      type: "approveDevice";
      requestId: string;
      code: string;
      scopes: string[];
      listedOn: number;
      stamp: GatewayStamp;
      /** Answer without the gateway's words (Connect a phone's sheet, F-506). */
      plain?: true;
    }
  /**
   * Approve a device already paired that asks for more, whose sheet showed it holding `holds` and
   * asking to add `adds`. No code: the gateway ties the request to that device.
   */
  | {
      type: "approveMoreAccess";
      requestId: string;
      /** The request exactly as the sheet showed it: the press is bound to it. */
      shown: ShownRequest;
      listedOn: number;
      stamp: GatewayStamp;
      plain?: true;
    }
  | {
      type: "refuseDevice";
      requestId: string;
      why: "not-mine" | "none-match";
      listedOn: number;
      stamp: GatewayStamp;
      plain?: true;
    }
  // Deleting a bot (`bot-delete.ts`). The read is `operator.read`; the delete needs admin.
  /** What the delete dialog lists for a bot, read now. */
  | { type: "readBotDelete"; botId: string }
  /**
   * `stamp` is where the dialog read, `reviewed` what it showed of the bot, and `typed` what the
   * person typed to confirm.
   */
  | {
      type: "deleteBot";
      botId: string;
      stamp: GatewayStamp;
      deleteFiles: boolean;
      reviewed: BotDeleteReview;
      typed: string;
    }
  /** Finish removing a bot whose cleanup the gateway left unfinished, on the gateway of `stamp`. */
  | { type: "finishBotDelete"; botId: string; stamp: GatewayStamp }
  // Duplicating a bot (`bot-copy.ts`). The read is `operator.read`; the writes need admin.
  /** What Duplicate lists of a bot, read now. */
  | { type: "readBotCopy"; botId: string }
  /**
   * Make the copy: `stamp` is where the dialog read, `copy` what the person ticked, and `account`
   * the account chosen for a model whose own account the source keeps alone (null: none).
   */
  | {
      type: "duplicateBot";
      botId: string;
      /** With the connection it was read on: a press after a reconnect sends nothing. */
      stamp: ReadStamp;
      name: string;
      copy: CopyItem[];
      account?: string | null;
      /** What the copy is for: written as New bot writes a job, and read back. */
      job: string;
    }
  /** Check again: the copy's rows read again, nothing written. */
  | { type: "checkBotCopy"; plan: CopyPlan }
  /** Try again: the rows still at their starting values written once more. */
  | { type: "retryBotCopy"; plan: CopyPlan }
  /** Check again after a create whose answer didn't come: the bot list, read. */
  | { type: "findBotCopy"; name: string; stamp: ReadStamp }
  // Export and import (`bot-copy.ts`, `bot-file.ts`). Reading needs `operator.read`; Add Bot, admin.
  /** What a Clawtrate file of this bot would hold, read now. */
  | { type: "readBotExport"; botId: string }
  /** Whether this gateway lists a file's model and offers its effort. Writes nothing. */
  | { type: "checkBotImport"; model: string | null; effort: string | null }
  /**
   * Add Bot: the file the viewer attached (`attach`), read again by the host, made into a bot
   * called `name` on the gateway the review was read on.
   */
  | {
      type: "importBot";
      attachmentId: string;
      stamp: ReadStamp;
      name: string;
      /** The person chose to go on without the file's model, the models unread. */
      withoutModel?: boolean;
      /** What the new bot is for, as the review's field has it. */
      job: string;
    };

/**
 * What each command answers with, looked up by its `type`. A command whose answer depends on more
 * than its type (`refreshCheckIns`, `readPlacement`) keeps a small conditional in its own entry.
 */
export type BridgeResultByType<C extends BridgeCommand> = {
  connect: void;
  connectDevGateway: void;
  disconnect: void;
  nameGateway: void;
  setupLook: void;
  setupCancel: void;
  setupConnect: void;
  setupStart: void;
  setupReset: void;
  setupReadCode: SetupCodeRead;
  setupConnectCode: SetupCodeAnswer;
  setupCancelCode: SetupCodeAnswer;
  otherComputerRead: OtherComputerRead;
  otherComputerConnect: OtherComputerAnswer;
  otherComputerUse: void;
  otherComputerForget: void;
  useBotHome: boolean;
  retryBotHome: void;
  otherComputerPhoneCode: OtherComputerPhoneCode;
  phoneWifiCode: PhoneWifiCode;
  phoneWifiOn: WifiOn;
  phoneAddressCode: PhoneAddressCode;
  phoneRemove: PhoneRemoval;
  sharingOff: SharingOff;
  machinesFound: FoundMachine[];
  machineAdd: void;
  machineConnectAgain: void;
  machineRemove: MachineResult;
  machineForget: void;
  machineUse: void;
  machinePhoneRemove: PhoneRemoval;
  machineVerify: void;
  pairedDevices: PairedDevicesRead;
  pairedDeviceRename: PairedDeviceChange;
  pairedDeviceRemove: PairedDeviceChange;
  setupInstall: void;
  setupInstalled: InstalledOpenClaw | null;
  setupRemove: void;
  setupCloseRemoval: void;
  suspend: void;
  retry: void;
  helpCheck: void;
  helpReadAgain: void;
  helpRepair: void;
  helpClose: void;
  openSession: void;
  closeSession: void;
  reloadSession: void;
  loadEarlier: void;
  keepPlace: void;
  requestAccess: void;
  requestFullControl: void;
  dismissFullControl: void;
  sendMessage: { messageId: string };
  answerLateQuestion: { messageId: string };
  setReaction: void;
  setTurnLimit: void;
  readBotGuides: BotGuidesAnswer;
  undoSkillChange: { undone: boolean };
  setShowChannelChats: void;
  setShowOtherToolSessions: void;
  setShowGatewayBot: void;
  readComposerMenu: MenuRow[];
  linkTasks: LinkedThread[];
  attachLibrarySkill: { command: string | null };
  detachLibrarySkill: { detached: boolean };
  retryMessage: void;
  deleteMessage: void;
  cancelQueued: void;
  sendQueuedNow: void;
  /** `links`: on the engine, the threads the message linked, by key, to put back as chips. */
  takeBackMessage: { text: string; attachments: AttachmentInfo[]; links?: string[] };
  unlinkThread: void;
  startCall: { callId: string };
  endCall: void;
  sendSpoken: { messageId: string };
  heard: void;
  callFeedback: void;
  sendAgain: { messageId: string };
  retryNotRun: void;
  dismissNotRun: void;
  changeNotRunComputerUse: ComputerUseChange;
  createTask: { key: string };
  stopRun: void;
  answerQuestion: void;
  dismissQuestion: void;
  resolveApproval: void;
  readApprovalText: { text: Record<string, string | string[] | null>; digest: string };
  checkApproval: void;
  readHistoryItem: TranscriptItem | null;
  readStepRaw: StepRead | null;
  readRunRaw: RunRawRead | null;
  releaseAttachments: void;
  retryCreation: { key: string };
  dismissCreation: void;
  listTaskFiles: TaskFileList;
  listHandedFiles: HandedFileList;
  readTaskFile: FileRead;
  listMemory: MemoryList;
  listMemoryItems: MemoryItems;
  readTurnContext: TurnContext;
  changeMemoryItem: void;
  addMemoryItem: void;
  readMemory: MemoryDocument;
  writeMemory: void;
  listWorkspace: WorkspacePage;
  readWorkspaceFile: FileRead;
  readCheckoutDiff: CheckoutDiff;
  readChatPicture: ChatPictureRead;
  readChatFile: ChatFileRead;
  readSentPicture: SentPictureRead;
  readFileChunk: { data: string };
  releaseFile: void;
  refreshRoutines: void;
  readBotRoutines: BotRoutines;
  readRoutineRuns: RoutineRuns;
  readRoutineHistory: RoutineHistory;
  readCalendarRuns: CalendarRuns;
  readRunConversation: RunConversation;
  createRoutine: RoutineWrite;
  createBriefRoutine: RoutineWrite;
  readRoutineCreate: string | null;
  updateBriefRoutine: RoutineWrite;
  checkRoutineCreate: RoutineSaveCheck;
  checkRoutineUpdate: RoutineSaveCheck;
  readRoutine: Routine | null;
  updateRoutine: RoutineWrite;
  setRoutineEnabled: RoutineWrite;
  runRoutineNow: RoutineRunNow;
  removeRoutine: RoutineRemove;
  restoreRoutine: RoutineRestore;
  refreshAccounts: void;
  checkClaudeCode: ClaudeCodeCheck;
  useClaudeCode: ClaudeCodeMove;
  undoClaudeCode: ClaudeCodeUndo;
  switchToClaudeCode: ClaudeCodeSwitch;
  claudeCodeMoves: ClaudeCodeMove[];
  createClaudeCodeBot: ClaudeCodeMade;
  signInClaudeCode: ClaudeCodeSignInEnd;
  cancelClaudeCodeSignIn: void;
  setUpClaudeCode: { started: boolean };
  claudeCodeSetUp: ClaudeCodeSetUpState;
  findAccounts: void;
  installAgent: AgentInstallEnd;
  checkEngineUpdate: void;
  updateEngine: void;
  dismissEngineUpdate: void;
  signInAgent: AgentSignInStart;
  stopAgentSignIn: void;
  sendAgentSignInCode: void;
  askAgent: AgentAskEnd;
  stopAskingAgent: void;
  listAskableSubscriptions: AskableSubscriptions;
  importHomes: ImportHome[];
  importPreview: ImportPreview;
  /**
   * The import started, by its id. `unconfirmed` when the engine's answer never fully came: with
   * an id, the engine took it and made that import; with none, whether it started is unknown.
   */
  importStart:
    | { importId: string; unconfirmed?: true }
    /**
     * `ref`: the host's reference to that start, private to this window, by which it reads what
     * became of it (`importStarted`) and keeps it from starting later (`importSettle`).
     */
    | { importId: null; unconfirmed: true; ref?: string };
  importStop: void;
  /**
   * The engine's answer for that start: its import, refused, kept from starting, or no word yet;
   * or `gone` when this window can never know from here (the host no longer holds the start for
   * it, or its engine can't say).
   */
  importStarted:
    | { state: "started"; importId: string }
    | { state: "refused" | "settled" | "no-receipt" | "gone" };
  importSettle: void;
  importRelease: void;
  importResult: ImportResult;
  /**
   * Of the run's bots, how many went (or were already gone), how many it stopped before, and how
   * many it sent a removal for whose outcome the engine never confirmed. A bot already here went
   * once each chat the run made for it went, or stayed: `kept`, written in since, or `changed`.
   */
  importUndo: {
    removed: number;
    notRemoved: number;
    unsure: number;
    kept?: number;
    changed?: number;
  };
  loadModelCatalog: ModelList;
  refreshModels: ModelRefresh;
  checkLock: void;
  startSignIn: void;
  answerSignIn: void;
  cancelSignIn: { cancelled: boolean };
  dismissSignIn: { dismissed: boolean };
  recheckSignIn: void;
  chooseSignInAccount: void;
  saveApiKey: { profileId: string | null };
  setAccountLabel: void;
  /** On the engine, what became of its folder; nothing from a gateway. */
  disconnectAccount: { folder?: FolderRemoval } | void;
  setNewBotsStart: void;
  confirmAccountHome: void;
  createBot: CreatedBot;
  dismissBotCreation: void;
  sendSetupMessage: { messageId: string; sent?: false };
  undoNewBot: void;
  dismissNewBot: void;
  readBotJob: { job: string | null; stamp: GatewayStamp };
  setBotJob: { job: string };
  finishBot: CreatedBot;
  changeBotAccount: void;
  setBotModel: void;
  removeBotFallbacks: void;
  setModelDefaults: void;
  putBackModelDefaults: void;
  changeGatewaySetting: SettingChange;
  saveGatewaySettings: void;
  searchGatewaySettings: SettingsSearch;
  discardGatewaySettings: void;
  settleGatewaySetting: void;
  putBackModel: void;
  setBotEffort: void;
  setBotComputer: void;
  setBotUsesProfile: void;
  setBotRules: void;
  removeAllowedAction: void;
  setBotFastMode: void;
  setBotPermissions: void;
  setBotClosedTo: void;
  allowBotModel: void;
  undoModelAllowed: void;
  undoBotName: void;
  undoForgottenMemory: void;
  readMemoryChange: MemoryChange;
  undoMemoryChange: void;
  undoLearnedSkill: void;
  listBotSkills: BotSkills;
  readBotSkill: BotSkillRead;
  addBotSkill: void;
  listBotReferences: BotReferences;
  readBotReference: { name: string; text: string };
  addBotReference: void;
  removeBotReference: void;
  saveBotSkill: void;
  removeBotSkill: { archived: string };
  restoreBotSkill: void;
  dismissBotName: void;
  renameBot: void;
  setBotLabel: { label: string | null; confirmed: boolean };
  readBotInstructions: InstructionRead[];
  writeBotInstruction: InstructionWrite;
  startOpenClawUpdate: void;
  dismissOpenClawUpdate: void;
  checkOpenClawUpdate: void;
  releaseOpenClawUpdateHold: void;
  setBotPicture: { confirmed: boolean };
  readBotPicture: { read: string | null };
  /** One bot's check-ins only when the command names the bot. */
  refreshCheckIns: C extends { type: "refreshCheckIns" }
    ? C extends { botId: string }
      ? CheckInRead | null
      : void
    : never;
  saveCheckIn: void;
  dismissCheckInSave: void;
  newTask: { key: string };
  newMainTask: { key: string };
  listTaskModels: TaskModels;
  setTaskModel: TaskModelReceipt;
  renameTask: void;
  regenerateTaskName: TaskNameOutcome;
  pinTask: void;
  markTask: void;
  archiveTask: ArchiveResult;
  restoreTask: void;
  deleteTask: void;
  listArchived: ArchivedList;
  changeSidebar: void;
  viewMac: MacView;
  controlMac: boolean;
  inputMac: boolean;
  computerShow: { viewer: string };
  computerLeave: void;
  computerTabs: void;
  computerChoose: void;
  computerWatch: void;
  computerStopWatching: void;
  computerFrame: ComputerFrame | null;
  computerTake: void;
  computerCancelTake: void;
  computerInput: { sent: boolean };
  computerRelease: void;
  computerCheck: void;
  computerStopTask: void;
  desktopRetry: void;
  desktopSetUp: void;
  desktopSignIn: void;
  desktopControl: void;
  desktopRead: DesktopRead;
  desktopWrite: void;
  readMachine: MachineFacts;
  readUsage: UsageReport | UsageBusy;
  readUsageLimits: ProviderLimits;
  readWorkCounts: WorkCounts;
  changeBudget: void;
  refreshUsage: void;
  listRoutines: BudgetRoutine[];
  searchMessages: MessageSearch;
  searchRoutines: RoutineSearch;
  searchFiles: FileSearch;
  endFileSearches: void;
  /** The part the command names. */
  readPlacement: C extends { type: "readPlacement"; part: infer P extends PlacementPart }
    ? PlacementParts[P]
    : never;
  readMachines: MachinesView;
  setCommandMachine: ConfigSave;
  setBotWorkspace: { workspace: string | null; asTyped: boolean };
  setMachineDefaults: ApprovalsFile;
  renameMachine: void;
  removeMachine: void;
  renameDevice: void;
  removeDevice: void;
  makePhoneCode: PhoneCodeAnswer;
  readPhoneCodeUse: PhoneCodeRead;
  removePhoneCodeDevice: PhoneCodeRemoval;
  readDeviceRequests: DeviceListRead;
  takeDevicePrompt: { taken: boolean };
  approveDevice: DeviceDecision;
  approveMoreAccess: DeviceDecision;
  refuseDevice: DeviceDecision;
  readBotDelete: BotDeleteRead;
  deleteBot: BotDeleteOutcome;
  finishBotDelete: BotDeleteOutcome;
  readBotCopy: BotCopySource;
  duplicateBot: BotCopyOutcome;
  checkBotCopy: CopyPlan;
  retryBotCopy: CopyPlan;
  findBotCopy: BotCopyOutcome;
  readBotExport: BotExportRead;
  checkBotImport: ImportModelCheck;
  importBot: BotCopyOutcome;
};

export type BridgeResultFor<C extends BridgeCommand> = BridgeResultByType<C>[C["type"]];

export type HostInfo = {
  kind: "desktop" | "web";
  version: string;
  /**
   * Set when the host was started against the local development gateway.
   * `cli` is how a command reaches that instance on its machine
   * (`openclaw --profile <profile>`), for the commands the app shows.
   */
  devGateway: { url: string; cli?: string } | null;
  /** The name this device gives the gateway when it pairs, for example "Clawtrate Desktop". */
  deviceName?: string;
  /**
   * Set when the host pins its connection to the read tier: it never asks for
   * more access and refuses every command that writes.
   */
  readOnly?: boolean;
  /**
   * Set when a first pairing over a protected address (`protectedGatewayUrl`) asks for full
   * control: the packaged Mac app, which keeps credentials in the Keychain. Its address form
   * shows the consent line above Connect.
   */
  fullControl?: boolean;
  /**
   * Set when the host offers setup on its own computer (docs/design/setup.md):
   * the first screen asks where OpenClaw runs. Absent on a host that keeps the
   * address-and-token form as its first screen, as the web preview does by default.
   */
  setup?: SetupOffer;
  /**
   * Set on the first launch on the engine of an install that connected to an OpenClaw gateway,
   * until its first run is skipped or its bots are brought over: where that gateway ran, this
   * computer or the host of its saved address.
   */
  gatewayBefore?: GatewayBefore;
  /** The host runs on Clawtrate's engine, from its start: no gateway, address or token is asked. */
  engine?: true;
  /**
   * The update track this build runs on, as the desktop host's update service read it at start.
   * Here so a Beta numbered with three numbers says Beta before, or without, an update reading.
   */
  runningTrack?: UpdateTrack;
};

/** Where an install's OpenClaw gateway ran: this computer, or the host its saved address names. */
export type GatewayBefore = { at: "here" } | { at: "host"; host: string };

/**
 * A moment the trackpad can be felt at, on a Mac: a step along a scale or a row passing a place
 * (`align`), a row taken up (`lift`) or let go into its new place (`return`), and a choice confirmed.
 */
export type HapticKind = "align" | "lift" | "return" | "confirm";

/** Renderer-side view of the bridge, implemented over IPC or a WebSocket. */
export type ClawtrateBridge = {
  readonly desktopUpdates: DesktopUpdates;
  info: HostInfo;
  getState(): ClawtrateState;
  subscribe(listener: (state: ClawtrateState) => void): () => void;
  send(command: BridgeCommand): Promise<void>;
  /** Start reading a likely next chat without selecting it. Release when the pointer leaves. */
  prefetchTask?(key: string, delayMs: number): () => void;
  /** Like `send`, and resolves with the command's answer. */
  invoke<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>>;
  /**
   * Hand a file to the host for a later `sendMessage`. Checked against the
   * gateway's per-image and per-file ceilings before it is kept.
   */
  attach(file: { name: string; type: string; data: ArrayBuffer }): Promise<AttachmentInfo>;
  /**
   * Save bytes the viewer holds to a file the person chooses (the desktop app's
   * save dialog). Absent where the host has none: a browser downloads instead.
   */
  save?(file: { name: string; data: ArrayBuffer }): Promise<SaveResult>;
  /**
   * Paste in Connect to another computer: the setup link the clipboard holds, as the desktop host
   * writes it again, or null for anything else. Absent where the host has none.
   */
  pasteSetupLink?(): Promise<string | null>;
  /**
   * Choose folder in Bring your bots over: the system's folder picker, and the folder chosen, or
   * null when it was closed. Absent where the host has none, or isn't on the engine's computer.
   */
  chooseFolder?(): Promise<string | null>;
  /**
   * The first launch after the move from an OpenClaw gateway is past (`HostInfo.gatewayBefore`):
   * later launches open as usual. Absent where the host has none.
   */
  gatewayWelcomeSeen?(): Promise<void>;
  /**
   * Save a file a bot handed over on the engine to a file the person chooses: named by the task's
   * and the file's ids and the stamp of the engine its row was drawn from, never by its bytes,
   * which the host reads from the engine itself. Absent where the host has none.
   */
  saveHanded?(file: {
    taskId: string;
    fileId: string;
    name: string;
    stamp: GatewayStamp;
  }): Promise<HandedSaveResult>;
  /**
   * Open a picture the viewer holds in the system's default app for its type (#1385): the
   * desktop host writes its bytes to a file of its own in the app's temporary folder and asks
   * the system to open it. Only the picture types a conversation draws, checked from the bytes.
   * Absent where the host has no system to ask: the web preview.
   */
  openPicture?(file: { name: string; data: ArrayBuffer }): Promise<OpenPictureResult>;
  /**
   * Hear of a task this view had open that the host refused to open again after the
   * bridge reconnected on its own: the view no longer holds it, and `error` says why.
   * Absent where a bridge never reopens tasks itself (the desktop's IPC).
   */
  onReopenRefused?(listener: (key: string, error: string) => void): () => void;
  /**
   * Each Clawtrate link the host receives from the system, as validated values or
   * as invalid, never the raw link (docs/design/links.md). Absent where the host
   * receives none: the web preview and the fixture mode.
   */
  onChatLink?(listener: (link: ChatLinkDelivery) => void): () => void;
  /**
   * The host's system notifications (docs/design/notifications.md): each bot's switch, the
   * system's answer, and the task a chosen notification opens. Absent where the host shows none:
   * the web preview and the iPhone app.
   */
  notifications?: DesktopNotifications;
  /**
   * Trackpad feedback for a moment, by its kind alone: the desktop host on a Mac, which gives it
   * only to the window in front and never in quick succession. Absent everywhere else.
   */
  haptic?(kind: HapticKind): void;
  /**
   * The Mac's thermal state, now and as it changes (#3353): a moving wallpaper holds while it is
   * serious or critical. Absent where the host has none to give: the web preview and the iPhone app.
   */
  onThermalState?(listener: (state: ThermalState) => void): () => void;
  /**
   * Whether the Mac is in Low Power Mode, now and as it changes (#3406): a moving wallpaper and
   * the scenes' motion hold while it is. Absent where the host has none to give.
   */
  onLowPower?(listener: (on: boolean) => void): () => void;
  /**
   * Speech turned into text on this device, for the composer's Dictate (`speech.ts`). Absent where
   * the host has no on-device recognition: the composer then shows no microphone.
   */
  speech?: SpeechSource;
  /** A voice for reading a call's replies aloud on this device. */
  voice?: VoiceSource;
};

/** The Mac's thermal state, as the system reports it. */
export type ThermalState = "unknown" | "nominal" | "fair" | "serious" | "critical";

const THERMAL_STATES: readonly ThermalState[] = [
  "unknown",
  "nominal",
  "fair",
  "serious",
  "critical",
];

/** Low Power Mode from the host, checked: on only when it says exactly true. */
export const lowPowerOf = (raw: unknown): boolean => raw === true;

/** A thermal state from the host, checked: anything that isn't one is unknown. */
export function thermalStateOf(raw: unknown): ThermalState {
  return THERMAL_STATES.find((state) => state === raw) ?? "unknown";
}

/**
 * How a save ended. A failed write is read back before anything is said about
 * the file that was there: `unchanged` only when it still holds exactly its
 * earlier bytes, `absent` when nothing is there, `saved-anyway` when it holds
 * exactly the new bytes, and `unknown` otherwise.
 */
export type SaveResult =
  | { status: "saved"; name: string }
  | { status: "cancelled" }
  | {
      status: "failed";
      message: string;
      target: "unchanged" | "absent" | "saved-anyway" | "unknown";
    };

/**
 * How a save of a file a bot handed over ended: as any save, or `busy` when that file is still being
 * saved from an earlier press. Nothing failed then, and that save says how it ended.
 */
export type HandedSaveResult = SaveResult | { status: "busy"; message: string };

/** How opening a picture in the default app ended: opened, or refused with the reason. */
export type OpenPictureResult = { status: "opened" } | { status: "failed"; message: string };

/** What a host's reference to a start whose answer never came looks like: random, and nothing else. */
export const START_REF = /^[0-9a-f]{32}$/;

/**
 * The starts whose answer never came that one window keeps, each with its notice. At the limit, a
 * newer one removes the oldest, its notice with it.
 */
export const MAX_UNRESOLVED_STARTS = 3;

/**
 * The query parameter a viewer adds to its bridge socket's URL (`?patches=1`) to take each update
 * after the hello as a `patch` against the last state it was sent. A viewer without it, as every
 * release before patches, gets each update as a whole `state`, after a reconnect too.
 */
export const BRIDGE_PATCHES_PARAM = "patches";

/** Messages a web host sends over its bridge socket. */
export type BridgeServerMessage =
  | { type: "hello"; info: HostInfo; state: ClawtrateState }
  | { type: "state"; state: ClawtrateState }
  | { type: "patch"; patch: StatePatch }
  | { type: "result"; id: string; ok: true; value?: unknown }
  /**
   * `taskId`: the one task the command named that its refusal is for (`refusedTaskId`); with it,
   * `linkState` when that task can't be linked for being archived or gone (`refusedLinkState`).
   */
  | {
      type: "result";
      id: string;
      ok: false;
      error: string;
      taskId?: string;
      linkState?: RefusedLinkState;
      /** An archive refused because its task is working (`refusedActiveRun`). */
      kind?: "active-run";
      /** A send that went, whose answer never came (`unansweredSend`). */
      unanswered?: true;
      /** With `unanswered`: a new task's first message, sent after its task was made (`newTaskMade`). */
      taskMade?: true;
    };

/**
 * The task a refused command named that its refusal is for, when the host said so (on the engine,
 * a thread a message links that it can't); null for any other error, and always on a gateway.
 * One of the fields a bridge error carries besides its words (`refusalFields`).
 */
export function refusedTaskId(error: unknown): string | null {
  const taskId =
    typeof error === "object" && error !== null ? (error as { taskId?: unknown }).taskId : null;
  return typeof taskId === "string" && SESSION_KEY_PATTERN.test(taskId) ? taskId : null;
}

/** Why a refused task can't be linked, when it is what has become of it: a chip says so in words of its own. */
export type RefusedLinkState = "archived" | "gone";

/** A refusal's `linkState`, only beside a task it names and only one of its two values; else null. */
export function refusedLinkState(error: unknown): RefusedLinkState | null {
  if (refusedTaskId(error) === null) return null;
  const state = (error as { linkState?: unknown }).linkState;
  return state === "archived" || state === "gone" ? state : null;
}

/**
 * An archive refused because its task is working: a turn running or a question open. Said by the
 * error's own field (`ActiveRunError`'s, or one an engine's refusal carried across a host), never
 * by its words.
 */
export function refusedActiveRun(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "active-run"
  );
}

/**
 * A message the engine-client sent and never had an answer for: it is in its task, or still on its
 * way there (`OutgoingMessage.unanswered`), so the composer never gives it back to be sent twice.
 * Said by the error's own field, never by its words; a gateway's errors never carry it.
 */
export function unansweredSend(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { unanswered?: unknown }).unanswered === true
  );
}

/**
 * An unanswered send that was a new task's first message, sent after the engine said the task was
 * made: the task is there, and only the message's own answer was lost. Without it, a new task's
 * unanswered send may or may not have made its task (one `task.create` with its message in it).
 * Said by the error's own field, never by its words; only ever beside `unanswered`.
 */
export function newTaskMade(error: unknown): boolean {
  return unansweredSend(error) && (error as { taskMade?: unknown }).taskMade === true;
}

/**
 * A refusal's task and, with it, its link state, whether it is an archive refused for a working
 * task, and whether it is an unanswered send (and of a task made), as fields to copy onto what
 * crosses a host.
 */
export function refusalFields(error: unknown): {
  taskId?: string;
  linkState?: RefusedLinkState;
  kind?: "active-run";
  unanswered?: true;
  taskMade?: true;
} {
  const unanswered = !unansweredSend(error)
    ? {}
    : newTaskMade(error)
      ? { unanswered: true as const, taskMade: true as const }
      : { unanswered: true as const };
  const others = refusedActiveRun(error)
    ? { kind: "active-run" as const, ...unanswered }
    : unanswered;
  const taskId = refusedTaskId(error);
  if (taskId === null) return others;
  const linkState = refusedLinkState(error);
  return linkState === null ? { taskId, ...others } : { taskId, linkState, ...others };
}

/**
 * A refusal that names its task, or an unanswered send, as a value: how it crosses a host whose
 * transport keeps only an error's words (Electron's IPC). The window throws it again with
 * `bridgeError`.
 */
export type CrossedRefusal = {
  refusedFor: {
    error: string;
    taskId?: string;
    linkState?: RefusedLinkState;
    kind?: "active-run";
    unanswered?: true;
    taskMade?: true;
  };
};

/**
 * On such a host: a refusal that names its task, an archive refused for a working task, or an
 * unanswered send, as a value; any other error thrown as it is.
 */
export function crossedRefusal(error: unknown): CrossedRefusal {
  const fields = refusalFields(error);
  if (Object.keys(fields).length === 0) throw error;
  return { refusedFor: { error: (error as Error).message, ...fields } };
}

/**
 * A bridge error as it arrives: its words, the task it is for (and why) when one is named, whether
 * it is an unanswered send (and of a task made), and whether it is an archive refused for a
 * working task.
 */
export function bridgeError(
  error: string,
  taskId?: unknown,
  linkState?: unknown,
  unanswered?: unknown,
  taskMade?: unknown,
  kind?: unknown,
): Error {
  const fields = refusalFields({ taskId, linkState, unanswered, taskMade, kind });
  return Object.keys(fields).length === 0
    ? new Error(error)
    : Object.assign(new Error(error), fields);
}

/** Messages a renderer sends over a web bridge socket. */
export type BridgeClientMessage = { type: "command"; id: string; command: BridgeCommand };

const SESSION_KEY_PATTERN = /^[\w:.@+-]{1,512}$/;
/**
 * Gateway ids (runs, tool calls, approvals, questions) are opaque: the
 * OpenAI Responses adapter, for one, pairs ids with a vertical bar. They are
 * bounded strings without control characters, never parsed.
 */
export const MAX_OPAQUE_ID_CHARS = 512;
/** Tasks one viewer may hold open at once: the default, and the most a host may set (`BridgePolicy.maxOpenTasks`). */
export const MAX_VIEWER_OPEN_TASKS = 4;
/** Commands one viewer may have in flight at once. */
export const MAX_VIEWER_PENDING_COMMANDS = 16;
const BOT_ID_PATTERN = /^[\w.-]{1,128}$/;
/** A skill review's id, as the gateway makes one (`SkillNote.reviewId`). */
const SKILL_REVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QUESTION_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_LABEL_CHARS = 512;
/** The most tasks one message or copy links. */
const MAX_LINKED_TASKS = 200;
/** One write of a viewer's RFB bytes, base64: within one bridge frame (`MAX_BRIDGE_FRAME_BYTES`). */
const MAX_DESKTOP_WRITE_CHARS = 48_000;
/** Why a held or queued message cannot be taken back to edit: its files would not fit. */
export const TAKE_BACK_NO_ROOM =
  "Too many files are waiting to be sent for this message's files to come back with it. The message stays as it is; send or remove some waiting files, then edit it.";
const MAX_ANSWER_CHARS = 4000;

/** The chips' task keys a message carries, when it carries any. */
function linkKeysOf(value: unknown): { linkKeys?: string[] } {
  if (value === undefined) return {};
  if (!Array.isArray(value) || value.length > MAX_LINKED_TASKS)
    throw new Error("invalid task list");
  return { linkKeys: value.map(sessionKey) };
}

function sessionKey(value: unknown): string {
  if (typeof value !== "string" || !SESSION_KEY_PATTERN.test(value)) {
    throw new Error("invalid session key");
  }
  return value;
}

/** A model reference, `<provider>/<model>` with an optional `@<account>`. */
function modelRef(value: unknown): string {
  const text = id(value, "model");
  if (text.length > 256 || parseModelRef(text) === null) throw new Error("invalid model");
  return text;
}

/** The settings of one Models change: only those named, each a value or `null` to take it out. */
/** The default model and thinking. Backups change one at a time (`edit`), never as a list. */
function defaultsValuesOf(value: unknown): ChosenDefaults {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("invalid defaults");
  const record = value as Record<string, unknown>;
  const out: ChosenDefaults = {};
  for (const key of Object.keys(record)) {
    if (key !== "primary" && key !== "thinking") throw new Error("invalid defaults");
  }
  if ("primary" in record) out.primary = record.primary === null ? null : modelRef(record.primary);
  if ("thinking" in record)
    out.thinking = record.thinking === null ? null : id(record.thinking, "thinking level");
  return out;
}

/** A model id under the one rule the typed field uses too (`modelIdProblem`). */
function modelId(value: unknown): string {
  if (typeof value !== "string" || modelIdProblem(value) !== null) throw new Error("invalid model");
  return value;
}

/**
 * A model as a gateway's config names it, which may hold what a typed id can't (an `@` of its own,
 * as `example@q4_k_m`), under the one rule its refusal is read by (`allowRefProblem`, #799).
 */
function configuredModel(provider: string, value: unknown): string {
  if (typeof value !== "string" || allowRefProblem({ provider, model: value }) !== null)
    throw new Error("invalid model");
  return value;
}

/** A config key a command names (`settingPathProblem`). */
function settingPath(value: unknown): string {
  if (typeof value !== "string" || settingPathProblem(value) !== null)
    throw new Error("invalid setting");
  return value;
}

/** A setting's name as the screen shows it: one line, bounded. */
function settingLabel(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_SETTING_LABEL_CHARS ||
    [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  )
    throw new Error("invalid setting name");
  return value;
}

/** A setting's value: JSON of at most `MAX_SETTING_VALUE_CHARS`, never the redaction marker. */
/**
 * A setting's value as these commands take it: a switch's `true` or `false`, or one plain value of
 * a choice (a short text or a number). No object, list or free text crosses for a setting.
 */
function settingValueOf(value: unknown): SettingValue {
  if (
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.length <= MAX_SETTING_LABEL_CHARS && !holdsSecret(value))
  )
    return value;
  throw new Error("invalid setting value");
}

/** A Get help subject: a bot's id, a run's task and id or a routine's id, and the desktop flag. */
function helpSubjectOf(value: unknown): HelpSubject {
  const subject = asRecord(value);
  if (!subject) throw new Error("invalid help subject");
  const run = subject.run === undefined ? undefined : asRecord(subject.run);
  if (subject.run !== undefined && !run) throw new Error("invalid help subject");
  return {
    botId: id(subject.botId, "bot id"),
    ...(run ? { run: { key: sessionKey(run.key), runId: id(run.runId, "run id") } } : {}),
    ...(subject.routine === undefined ? {} : { routine: id(subject.routine, "routine id") }),
    ...(subject.desktop === true || subject.desktop === "node" ? { desktop: subject.desktop } : {}),
  };
}

function id(value: unknown, what: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_OPAQUE_ID_CHARS ||
    [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    throw new Error(`invalid ${what}`);
  }
  return value;
}

/** The longest name of a call's voice a command may give, as the engine takes one. */
const MAX_CALL_VOICE_CHARS = 100;

/** The longest file path a command may name. */
const MAX_FILE_PATH_CHARS = 4096;
/** The engine's own bounds on a skill: its name, description and file (`skill-edits.ts`). */
const MAX_SKILL_DESCRIPTION_CHARS = 1024;
const MAX_SKILL_FILE_BYTES = 1024 * 1024;

/** The longest file a person gives a bot to use (#3857), as the engine takes it. */
export const MAX_REFERENCE_BYTES = 1024 * 1024;

/** A file's name in a bot's `references/`: one plain name. */
const referenceName = (value: unknown): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value))
    throw new Error("invalid file name");
  return value;
};

/** A command's `from`, when it has one: a file of the person's by its name, or a passage. */
const originOf = (value: unknown): { from?: ReferenceOrigin } => {
  if (value === undefined) return {};
  const { kind, name } = asRecord(value) ?? {};
  if (kind === "passage") return { from: { kind } };
  if (kind === "file") return { from: { kind, name: referenceName(name) } };
  throw new Error("invalid reference origin");
};

const skillName = (value: unknown): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value))
    throw new Error("invalid skill name");
  return value;
};

const skillDescription = (value: unknown): string => {
  const text = shortText(value, MAX_SKILL_DESCRIPTION_CHARS, "description");
  if (/[\r\n]/.test(text)) throw new Error("invalid description");
  return text;
};

const skillFileText = (value: unknown): string => {
  if (typeof value !== "string" || utf8Length(value) > MAX_SKILL_FILE_BYTES)
    throw new Error("The skill is too large to save.");
  return value;
};

/** A file path as a command names it: bounded, no control characters; "" only where allowed. */
function filePath(value: unknown, allowRoot = false): string {
  if (
    typeof value !== "string" ||
    (!allowRoot && value.length === 0) ||
    value.length > MAX_FILE_PATH_CHARS ||
    [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    throw new Error("invalid path");
  }
  return value;
}

/** Where the next piece of a picture read a piece at a time starts; none for the first. */
const pictureOffset = (value: unknown): { offset?: number } =>
  value === undefined ? {} : { offset: count(value, MAX_REDUCED_PICTURE_BYTES, "picture offset") };

function count(value: unknown, max: number, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max)
    throw new Error(`invalid ${what}`);
  return value;
}

/** A bot's rules as `setBotRules` gives them: what the engine takes, which checks each name. */
/**
 * A bot's skills on the engine. `own`: its own, from its folder; `editable` for one in its
 * `skills/`, which Settings can save and remove. `agent`: its agent program's skills, as the agent
 * last reported them, or null before it has reported any.
 */
export type BotSkills = {
  own: { name: string; editable: boolean }[];
  agent: { name: string; description: string | null }[] | null;
};

/**
 * One of the bot's own skills: the description in its front matter, its instructions after it
 * (`text`), and the hash of its `SKILL.md` a save names.
 */
export type BotSkillRead = {
  name: string;
  description: string;
  text: string;
  hash: string;
  editable: boolean;
};

export type BotRulesChange = { deny: string[]; writeOnly?: string[] };

/** As many names as the engine keeps (`RULES_MAX`), each as long as it takes (`RULE_MAX_CHARS`). */
function botRules(value: unknown): BotRulesChange {
  const { deny, writeOnly, ...rest } = record(value, "rules");
  const names = (list: unknown) => {
    if (!Array.isArray(list) || list.length > 64) throw new Error("invalid rules");
    return list.map((each) => shortText(each, 512, "rule"));
  };
  if (Object.keys(rest).length > 0) throw new Error("invalid rules");
  return { deny: names(deny), ...(writeOnly === undefined ? {} : { writeOnly: names(writeOnly) }) };
}

/** One allowed action, as long as the engine keeps one (`ALLOWED_MAX_CHARS`). */
function allowedAction(value: unknown): AllowedAction {
  const { kind, ...rest } = record(value, "action");
  const [key, ...more] = Object.keys(rest);
  const fits =
    more.length === 0 &&
    ((kind === "command" && key === "command") ||
      (kind === "file_change" && key === "path") ||
      (kind === "tool" && key === "tool"));
  if (!fits) throw new Error("invalid action");
  return { kind, [key!]: shortText(rest[key!], 4096, "action") } as AllowedAction;
}

function botId(value: unknown): string {
  if (typeof value !== "string" || !BOT_ID_PATTERN.test(value)) throw new Error("invalid bot id");
  return value;
}

/** A bot's `closedTo` as a command gives it; the engine checks the ids are other bots'. */
function closedTo(value: unknown): BotClosedTo | null {
  if (value === null || value === "all") return value;
  if (!Array.isArray(value) || value.length > 64) throw new Error("invalid closedTo");
  return value.map(botId);
}

/** A home as the engine names one: its product and a hash of its folder. */
function importHome(value: unknown): string {
  if (typeof value !== "string" || !/^(openclaw|hermes)-[0-9a-f]{16}$/.test(value))
    throw new Error("invalid home");
  return value;
}

/** A folder the person chose as a home, as an absolute path; the engine checks the rest. */
function importPath(value: unknown): { path?: string } {
  if (value === undefined) return {};
  const path = shortText(value, 4096, "folder");
  if (!path.startsWith("/")) throw new Error("invalid folder");
  return { path };
}

/** The most bots one import may name, as the engine takes them. */
export const MAX_IMPORT_BOTS = 500;

/** Bots of a home by their sources: at least one, each a short line. */
function importSources(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IMPORT_BOTS)
    throw new Error("invalid bots");
  return value.map((each) => shortText(each, 512, "bot"));
}

/** The pictures a bringing over gives its bots, by source: short base64 texts. */
function importPictures(value: unknown): Record<string, string> {
  const given = record(value, "pictures");
  const entries = Object.entries(given);
  if (entries.length > MAX_IMPORT_BOTS) throw new Error("invalid pictures");
  return Object.fromEntries(
    entries.map(([source, bytes]) => [
      shortText(source, 512, "bot"),
      shortText(bytes, MAX_PICTURE_CHARS, "picture"),
    ]),
  );
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("invalid flag");
  return value;
}

/** What a delete dialog showed of a bot, field by field. */
function deleteReview(value: unknown): BotDeleteReview {
  const review = record(value, "review");
  const folder = review.folder;
  if (folder !== "own" && folder !== "shared" && folder !== "unknown")
    throw new Error("invalid folder");
  if (!Array.isArray(review.sharedWith) || review.sharedWith.length > MAX_SHARED_NAMES)
    throw new Error("invalid names");
  return {
    nameDigest: nullable(review.nameDigest, (v) => {
      if (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) throw new Error("invalid name");
      return v;
    }),
    createdAt: nullable(review.createdAt, (v) =>
      count(v, Number.MAX_SAFE_INTEGER, "creation record"),
    ),
    workspace: nullable(review.workspace, (v) => shortText(v, MAX_PATH_CHARS, "path")),
    folder,
    sharedWith: review.sharedWith.map((v) => shortText(v, MAX_SHOWN_NAME_CHARS, "name")),
    sharedOmitted: count(review.sharedOmitted, Number.MAX_SAFE_INTEGER, "count"),
  };
}

const COPY_STATUSES: readonly CopyRowStatus[] = [
  "written",
  "starting",
  "changed",
  "unchecked",
  "no-source",
  "too-large",
];

/** A copy's plan as the dialog sends it back, field by field. */
function copyPlan(value: unknown): CopyPlan {
  const plan = record(value, "copy");
  if (!Array.isArray(plan.rows) || plan.rows.length > COPY_ROWS.length)
    throw new Error("invalid rows");
  // A value compared is a setting's JSON or a SHA-256; one shown is cut for display.
  const compared = (v: unknown) => shortText(v, MAX_COPY_SETTING_CHARS, "value");
  const shownText = (v: unknown) => shortText(v, MAX_COPY_SHOWN_CHARS + 1, "value");
  const keys = new Set<string>();
  const rows = plan.rows.map((each): CopyRow => {
    const row = record(each, "row");
    const key = oneOf(row.key, COPY_ROWS, "row");
    if (keys.has(key)) throw new Error("invalid rows");
    keys.add(key);
    return {
      key,
      status: oneOf(row.status, COPY_STATUSES, "status"),
      requested: shortText(row.requested, MAX_COPY_SHOWN_CHARS + MAX_SHOWN_NAME_CHARS, "value"),
      start: nullable(row.start, shownText),
      observed: nullable(row.observed, shownText),
      want: compared(row.want),
      from: nullable(row.from, compared),
    };
  });
  return {
    stamp: readStampOf(plan.stamp),
    sourceId: botId(plan.sourceId),
    botId: botId(plan.botId),
    name: shortText(plan.name, MAX_SHOWN_NAME_CHARS, "name"),
    rows,
  };
}

/** One change to the budgets, checked field by field. */
function budgetChange(value: unknown): BudgetChange {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid budget change");
  const change = value as Record<string, unknown>;
  if (change.op === "remove") {
    if (typeof change.id !== "string" || !/^(bot|routine):[\w.-]{1,128}$/.test(change.id))
      throw new Error("invalid budget id");
    return { op: "remove", id: change.id };
  }
  if (change.op !== "set") throw new Error("invalid budget change");
  const budget = change.budget as Record<string, unknown> | null;
  if (budget === null || typeof budget !== "object") throw new Error("invalid budget");
  const routineId =
    budget.routineId === null || budget.routineId === undefined ? null : botId(budget.routineId);
  const routineName = budget.routineName;
  if (
    routineName !== null &&
    routineName !== undefined &&
    (typeof routineName !== "string" || routineName.length > MAX_ROUTINE_NAME_CHARS)
  )
    throw new Error("invalid routine name");
  if (budget.period !== "daily" && budget.period !== "weekly") throw new Error("invalid period");
  if (typeof budget.tokens !== "number" || !Number.isSafeInteger(budget.tokens))
    throw new Error("invalid tokens");
  const timeZone = validTimeZone(budget.timeZone);
  if (!timeZone) throw new Error("invalid time zone");
  return {
    op: "set",
    budget: {
      botId: botId(budget.botId),
      routineId,
      routineName: routineId ? ((routineName as string | null | undefined) ?? null) : null,
      period: budget.period,
      tokens: budget.tokens,
      timeZone,
    },
  };
}

function orderIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_SIDEBAR_BOTS) throw new Error("invalid order");
  return value.map(botId);
}

/** One change to the rail's arrangement, checked field by field. */
function sidebarChange(value: unknown): SidebarChange {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid change");
  const change = value as Record<string, unknown>;
  switch (change.op) {
    case "pin":
      return { op: "pin", botId: botId(change.botId), pinned: flag(change.pinned) };
    case "hide":
      return { op: "hide", botId: botId(change.botId), hidden: flag(change.hidden) };
    case "edit-order": {
      if (!Array.isArray(change.groups) || change.groups.length > MAX_SIDEBAR_BOTS)
        throw new Error("invalid order groups");
      const seen = new Set<string>();
      const groups = change.groups.map((entry: unknown) => {
        const group = record(entry, "order group");
        const from = orderIds(group.from);
        const to = orderIds(group.to);
        const members = new Set(to);
        if (from.length !== to.length || members.size !== from.length)
          throw new Error("invalid order group");
        for (const id of from) {
          if (seen.has(id) || !members.has(id)) throw new Error("invalid order group");
          seen.add(id);
        }
        const section = group.section;
        if (section !== undefined && section !== null && typeof section !== "string")
          throw new Error("invalid section");
        return {
          from,
          to,
          ...(section === undefined
            ? {}
            : { section: section === null ? null : sectionName(section) }),
        };
      });
      if (seen.size > MAX_SIDEBAR_BOTS) throw new Error("invalid order");
      return { op: "edit-order", shown: orderIds(change.shown), groups };
    }
    case "move": {
      const known = change.known;
      const before = change.before;
      return {
        op: "move",
        botId: botId(change.botId),
        before: before === null ? null : botId(before),
        shown: orderIds(change.shown),
        ...(change.pinned === undefined ? {} : { pinned: flag(change.pinned) }),
        ...(change.restart === undefined ? {} : { restart: flag(change.restart) }),
        ...(known === undefined ? {} : { known: orderIds(known) }),
      };
    }
    case "section": {
      const section = change.section;
      if (section !== null && typeof section !== "string") throw new Error("invalid section");
      if (section === null && change.requireExisting !== undefined)
        throw new Error("invalid section");
      const fromSection = change.fromSection;
      if (fromSection !== undefined && typeof fromSection !== "string")
        throw new Error("invalid section");
      return {
        op: "section",
        botId: botId(change.botId),
        section: section === null ? null : sectionName(section),
        ...(change.requireExisting === undefined
          ? {}
          : { requireExisting: flag(change.requireExisting) }),
        ...(fromSection === undefined ? {} : { fromSection: sectionName(fromSection) }),
      };
    }
    default:
      throw new Error("invalid change");
  }
}

function replyQuotes(value: unknown): ReplyQuote[] {
  if (!Array.isArray(value) || value.length > MAX_QUOTES) throw new Error("invalid quotes");
  return value.map((entry: unknown) => {
    const quote = record(entry, "quote");
    return {
      messageId: id(quote.messageId, "message id"),
      at: count(quote.at, Number.MAX_SAFE_INTEGER, "quote start"),
      text: shortText(quote.text, MAX_QUOTE_CHARS, "quote"),
      comment: shortText(quote.comment, MAX_QUOTE_CHARS, "comment"),
      ...(quote.cut === true && { cut: true }),
    };
  });
}

function messageText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_MESSAGE_CHARS)
    throw new Error("invalid text");
  return value;
}

/** The most options a question can have (the protocol's `maxItems`). */
const MAX_PROTOCOL_OPTIONS = 64;

function answer(item: unknown): QuestionAnswer {
  if (typeof item === "string" && item.length <= MAX_ANSWER_CHARS) return item;
  if (item !== null && typeof item === "object" && !Array.isArray(item)) {
    const entries = Object.entries(item as Record<string, unknown>);
    const option = (item as { option?: unknown }).option;
    if (
      entries.length === 1 &&
      typeof option === "number" &&
      Number.isInteger(option) &&
      option >= 0 &&
      option < MAX_PROTOCOL_OPTIONS
    )
      return { option };
  }
  throw new Error("invalid answers");
}

/** Answers for one card: up to three questions, a handful of answers each. */
function answers(value: unknown): Record<string, QuestionAnswer[]> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid answers");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 3) throw new Error("invalid answers");
  const out: Record<string, QuestionAnswer[]> = {};
  for (const [key, list] of entries) {
    if (
      !QUESTION_ID_PATTERN.test(key) ||
      !Array.isArray(list) ||
      list.length === 0 ||
      list.length > 8
    ) {
      throw new Error("invalid answers");
    }
    out[key] = list.map(answer);
  }
  return out;
}

const PROVIDER_PATTERN = /^[\w.-]{1,128}$/;
const PROFILE_PATTERN = /^[\w.-]{1,128}:[^\s]{1,256}$/;

function providerId(value: unknown): string {
  if (typeof value !== "string" || !PROVIDER_PATTERN.test(value))
    throw new Error("invalid provider");
  return value;
}

function profileId(value: unknown): string {
  if (typeof value !== "string" || !PROFILE_PATTERN.test(value)) throw new Error("invalid account");
  return value;
}

/** A search's text: trimmed, not empty, within the gateway's limit. Never part of an error. */
function searchQuery(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_SEARCH_QUERY_CHARS ||
    value.trim() !== value ||
    value.length === 0
  )
    throw new Error("invalid search");
  return value;
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`invalid ${what}`);
  return value as Record<string, unknown>;
}

const nullable = <T>(value: unknown, read: (value: unknown) => T): T | null =>
  value === null || value === undefined ? null : read(value);

function routineSchedule(value: unknown): RoutineSchedule {
  const schedule = record(value, "schedule");
  const kind = schedule.kind;
  if (kind !== "cron" && kind !== "every" && kind !== "at" && kind !== "other")
    throw new Error("invalid schedule");
  const everyMs = schedule.everyMs;
  if (
    everyMs !== null &&
    everyMs !== undefined &&
    !(Number.isSafeInteger(everyMs) && (everyMs as number) > 0)
  )
    throw new Error("invalid schedule");
  // The gateway's own schedule facts: a copy carries them so it runs when the
  // original did; the form itself never writes them.
  const pacing = (value: unknown): number | undefined => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new Error("invalid schedule");
    return value;
  };
  const anchorMs = pacing(schedule.anchorMs);
  const staggerMs = pacing(schedule.staggerMs);
  return {
    kind,
    expr: nullable(schedule.expr, (each) => shortText(each, 256, "schedule")),
    tz: nullable(schedule.tz, (each) => shortText(each, 128, "time zone")),
    everyMs: (everyMs as number | null | undefined) ?? null,
    at: nullable(schedule.at, (each) => shortText(each, 64, "time")),
    name: nullable(schedule.name, (each) => shortText(each, 64, "schedule")),
    ...(anchorMs !== undefined ? { anchorMs } : {}),
    ...(staggerMs !== undefined ? { staggerMs } : {}),
  };
}

function oneOf<T extends string>(value: unknown, options: readonly T[], what: string): T {
  if (!options.includes(value as T)) throw new Error(`invalid ${what}`);
  return value as T;
}

/** Which device list a press was made on (`DevicesStamp`): its engine, target, connection and read. */
function devicesStampOf(value: unknown): DevicesStamp {
  const stamp = record(value, "list stamp");
  const { gatewayId } = stamp;
  if (typeof gatewayId !== "string" || gatewayId === "" || gatewayId.length > MAX_ID_CHARS)
    throw new Error("invalid list stamp");
  const whole = (field: unknown, what: string) => count(field, Number.MAX_SAFE_INTEGER, what);
  return {
    gatewayId,
    target: whole(stamp.target, "target"),
    hello: whole(stamp.hello, "connection"),
    list: whole(stamp.list, "list"),
  };
}

/** A device's id, as a list gave it. */
function deviceIdOf(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_ID_CHARS)
    throw new Error("Invalid device.");
  return value;
}

/** A read stamp (`ReadStamp`): the gateway stamp and the connection's start it was read on. */
function readStampOf(value: unknown): ReadStamp {
  const stamp = record(value, "read stamp");
  return {
    ...gatewayStampOf(stamp),
    connectedAt: nullable(stamp.connectedAt, (v) =>
      count(v, Number.MAX_SAFE_INTEGER, "connection"),
    ),
  };
}

/** What a press of the plan's card showed (F-681): its mode and its connection, else a throw. */
function claudeCodeShownOf(value: unknown): ClaudeCodeShown {
  const shown = shownOf(value);
  if (!shown) throw new Error("invalid shown");
  return shown;
}

/** Where a screen was read (`GatewayStamp`): the gateway's identity, or null, and the host's target. */
function gatewayStampOf(value: unknown): GatewayStamp {
  const stamp = record(value, "gateway stamp");
  return {
    gatewayId: stamp.gatewayId === null ? null : id(stamp.gatewayId, "gateway"),
    target: count(stamp.target, Number.MAX_SAFE_INTEGER, "gateway stamp"),
  };
}

/** A phone code's stamp: the gateway, the target and the connection's hello count (`PhoneStamp`). */
function phoneStampOf(value: unknown): PhoneStamp {
  const stamp = record(value, "gateway stamp");
  return {
    ...gatewayStampOf(value),
    hello: count(stamp.hello, Number.MAX_SAFE_INTEGER, "gateway stamp"),
  };
}

/** A host's reference to a start whose answer never came (`START_REF`). */
function startRefOf(value: unknown): string {
  if (typeof value !== "string" || !START_REF.test(value)) throw new Error("invalid start");
  return value;
}

/** A host without a dialog of its own (the web host's included) makes and follows no codes. */
const NO_PHONE_CODES = "This host doesn't make codes for phones.";

/**
 * A device decision as asked: with `plain`, none of the gateway's words (`plainDecision`), and a
 * failure before anything was decided as one fixed sentence.
 */
function plainly(
  plain: true | undefined,
  decided: Promise<DeviceDecision>,
): Promise<DeviceDecision> {
  if (!plain) return decided;
  return decided.then(plainDecision, () => {
    throw new Error("Clawtrate couldn't send this.");
  });
}

/** A phone code's setup id: a bounded string. */
function setupIdOf(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PHONE_CODE_ID_CHARS)
    throw new Error("invalid setup id");
  return value;
}

/** Whether a device decision is to come back without the gateway's words. */
const plainOf = (command: Record<string, unknown>): { plain?: true } =>
  command.plain === true ? { plain: true } : {};

/** A setting's value as a screen showed it, and whether the config held it. */
function readValueOf(value: unknown): ReadValue {
  const shown = record(value, "shown value");
  if (typeof shown.set !== "boolean") throw new Error("invalid shown value");
  // A setting the config doesn't hold reads as null; "holds something else" carries no value.
  if (shown.other === true) {
    if (!shown.set) throw new Error("invalid shown value");
    return { value: null, set: true, other: true };
  }
  return { value: shown.set ? settingValueOf(shown.value) : null, set: shown.set };
}

/** A brief's reads as a command gives them: each kind once, at least one, and nothing else. */
function briefReads(value: unknown): BriefRead[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > BRIEF_READS.length)
    throw new Error("invalid brief reads");
  const kinds = value.map((each) => {
    const read = record(each, "brief read");
    if (Object.keys(read).length !== 1) throw new Error("invalid brief read");
    return oneOf(read.kind, BRIEF_READS, "brief read");
  });
  if (new Set(kinds).size !== kinds.length) throw new Error("invalid brief reads");
  return kinds.map((kind) => ({ kind }));
}

/** Where a brief goes as a command gives it: its bot's chat always, the phone or not. */
function briefDelivery(value: unknown): BriefDelivery {
  const { chat, phone, ...rest } = record(value, "brief delivery");
  if (chat !== true || Object.keys(rest).length > 0) throw new Error("invalid brief delivery");
  return { chat: true, phone: flag(phone) };
}

function routineFields(value: Record<string, unknown>): RoutineFields {
  return {
    name: shortText(value.name, 256, "name"),
    text: shortText(value.text, MAX_ENGINE_ROUTINE_TEXT_BYTES, "instruction"),
    schedule: routineSchedule(value.schedule),
    target: oneOf(value.target, ["isolated", "main", "other"] as const, "target"),
    delivery: oneOf(value.delivery, ["none", "announce", "webhook", "other"] as const, "delivery"),
  };
}

function shortText(value: unknown, max: number, what: string): string {
  if (typeof value !== "string" || value.length > max) throw new Error(`invalid ${what}`);
  return value;
}

function macTarget(value: unknown): MacTarget {
  const { key, view } = record(value, "Mac view");
  return { key: sessionKey(key), view: shortText(view, 64, "view") };
}

function macInput(value: unknown): MacInput {
  const { action, x, y, to_x, to_y, keys, text, direction, amount } = record(value, "Mac input");
  if (action === "key") return { action, keys: shortText(keys, 80, "keys") };
  if (action === "type") return { action, text: shortText(text, 32, "text") };
  function part(n: unknown) {
    if (typeof n === "number" && n >= 0 && n < 1) return n;
    throw new Error("invalid position");
  }
  const point = { x: part(x), y: part(y) };
  if (action === "drag") return { action, ...point, to_x: part(to_x), to_y: part(to_y) };
  if (action === "scroll") {
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 100)
      throw new Error("invalid scroll");
    return {
      action,
      ...point,
      direction: oneOf(direction, ["up", "down", "left", "right"] as const, "direction"),
      amount,
    };
  }
  return {
    action: oneOf(action, ["click", "double_click", "right_click", "move"] as const, "click"),
    ...point,
  };
}

/**
 * A code, an address or a key the person typed. Its value is never part of
 * an error, so a refusal can be shown or logged without it.
 */
function secretText(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8_192)
    throw new Error("invalid entry");
  return value;
}

/** Why a host other than the Mac app refuses to move a bot onto Claude Code, or undo it. */
export const CLAUDE_CODE_ELSEWHERE =
  "This works in Clawtrate for Mac, for a gateway on the same Mac.";

/** Validate an untrusted command from a renderer before it reaches the client. */
export function parseBridgeCommand(value: unknown): BridgeCommand {
  if (value === null || typeof value !== "object") throw new Error("invalid command");
  const command = value as Record<string, unknown>;
  switch (command.type) {
    case "connect": {
      if (typeof command.url !== "string" || command.url.length > MAX_GATEWAY_URL_CHARS)
        throw new Error("invalid url");
      const token = command.token;
      if (
        token !== undefined &&
        token !== null &&
        (typeof token !== "string" || token.length > 4096)
      ) {
        throw new Error("invalid token");
      }
      return { type: "connect", url: command.url, token: token ?? null };
    }
    case "requestAccess":
      return {
        type: "requestAccess",
        ...(command.tier === "admin" || command.tier === "pairing" ? { tier: command.tier } : {}),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "refreshCheckIns":
      return command.botId === undefined
        ? { type: command.type }
        : { type: command.type, botId: botId(command.botId) };
    case "saveCheckIn": {
      const every = (value: unknown) =>
        value === null ? null : shortText(value, MAX_CHECKIN_EVERY_CHARS, "cadence");
      const prompt = (value: unknown) =>
        value === null ? null : shortText(value, MAX_CHECKIN_PROMPT_CHARS, "prompt");
      if (command.every !== null && !CHECKIN_EVERY.test(String(command.every)))
        throw new Error("invalid check-in cadence");
      const was = command.was as Record<string, unknown> | null;
      if (!was || typeof was !== "object") throw new Error("invalid draft");
      if (!Array.isArray(command.kept) || command.kept.length > MAX_CHECKIN_KEPT)
        throw new Error("invalid draft");
      return {
        type: "saveCheckIn",
        saveId: id(command.saveId, "save"),
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        every: every(command.every),
        prompt: prompt(command.prompt),
        was: { every: every(was.every), prompt: prompt(was.prompt) },
        kept: command.kept.map((each: Record<string, unknown>) => ({
          botId: botId(each?.botId),
          every: shortText(each?.every, MAX_CHECKIN_EVERY_CHARS, "cadence"),
        })),
      };
    }
    case "dismissCheckInSave":
      return { type: "dismissCheckInSave", saveId: id(command.saveId, "save") };
    case "refreshRoutines":
      return { type: command.type };
    case "readCalendarRuns":
      return {
        type: "readCalendarRuns",
        from: count(command.from, Number.MAX_SAFE_INTEGER, "time"),
        to: count(command.to, Number.MAX_SAFE_INTEGER, "time"),
      };
    case "readBotRoutines":
      return { type: "readBotRoutines", botId: botId(command.botId) };
    case "readRoutineRuns":
      return {
        type: "readRoutineRuns",
        id: id(command.id, "routine id"),
        offset: count(command.offset, Number.MAX_SAFE_INTEGER, "offset"),
      };
    case "readRoutineHistory":
      return {
        type: "readRoutineHistory",
        botId: command.botId === null ? null : botId(command.botId),
        offset: count(command.offset, Number.MAX_SAFE_INTEGER, "offset"),
      };
    case "readRunConversation":
      return {
        type: "readRunConversation",
        id: id(command.id, "routine id"),
        runId: command.runId === null ? null : id(command.runId, "run id"),
        runAt: count(command.runAt, Number.MAX_SAFE_INTEGER, "run time"),
        sessionKey:
          command.sessionKey === null || command.sessionKey === undefined
            ? null
            : id(command.sessionKey, "session key"),
      };
    case "createRoutine": {
      const input = record(command.input, "routine");
      return {
        type: "createRoutine",
        input: { ...routineFields(input), botId: botId(input.botId) },
        key: shortText(command.key, MAX_DRAFT_KEY_CHARS, "draft key"),
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "readRoutineCreate":
      return {
        type: command.type,
        commandId: id(command.commandId, "create command"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "createBriefRoutine": {
      const input = record(command.input, "brief routine");
      const { delivery: _, ...fields } = routineFields({ ...input, delivery: "none" });
      return {
        type: "createBriefRoutine",
        ...(command.commandId === undefined
          ? {}
          : { commandId: id(command.commandId, "create command") }),
        input: {
          ...fields,
          botId: botId(input.botId),
          reads: briefReads(input.reads),
          deliver: briefDelivery(input.deliver),
          ...(input.taskId === undefined ? {} : { taskId: id(input.taskId, "task") }),
        },
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "updateBriefRoutine": {
      const edit = record(command.edit, "brief routine edit");
      const known = ["name", "text", "schedule", "reads", "deliver"];
      if (Object.keys(edit).some((each) => !known.includes(each)))
        throw new Error("invalid brief routine edit");
      const { name, text, schedule, reads, deliver } = edit;
      return {
        type: "updateBriefRoutine",
        ...(command.ifChange === undefined
          ? {}
          : { ifChange: id(command.ifChange, "routine change") }),
        id: id(command.id, "routine id"),
        edit: {
          ...(name === undefined ? {} : { name: shortText(name, 256, "name") }),
          ...(text === undefined
            ? {}
            : { text: shortText(text, MAX_ENGINE_ROUTINE_TEXT_BYTES, "instruction") }),
          ...(schedule === undefined ? {} : { schedule: routineSchedule(schedule) }),
          ...(reads === undefined ? {} : { reads: briefReads(reads) }),
          ...(deliver === undefined ? {} : { deliver: briefDelivery(deliver) }),
        },
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "checkRoutineCreate":
      return {
        type: "checkRoutineCreate",
        key: shortText(command.key, MAX_DRAFT_KEY_CHARS, "draft key"),
        input: routineFields(record(command.input, "routine")),
        stamp: gatewayStampOf(command.stamp),
      };
    case "checkRoutineUpdate":
      return {
        type: "checkRoutineUpdate",
        id: id(command.id, "routine id"),
        original: routineFields(record(command.original, "routine")),
        edit: routineFields(record(command.edit, "routine")),
        expected: routineFields(record(command.expected, "routine")),
        stamp: gatewayStampOf(command.stamp),
      };
    case "updateRoutine": {
      const expected = record(command.expected, "routine revision");
      const updatedAt = expected.updatedAt;
      if (updatedAt !== null && (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)))
        throw new Error("invalid routine revision");
      return {
        type: "updateRoutine",
        id: id(command.id, "routine id"),
        original: routineFields(record(command.original, "routine")),
        edit: routineFields(record(command.edit, "routine")),
        expected: { ...routineFields(expected), updatedAt },
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "setRoutineEnabled":
      return {
        type: "setRoutineEnabled",
        id: id(command.id, "routine id"),
        enabled: flag(command.enabled),
        ...(command.pausedReason === "imported" ? { pausedReason: "imported" as const } : {}),
        ...(command.ifChange === null
          ? { ifChange: null }
          : command.ifChange === undefined
            ? {}
            : { ifChange: id(command.ifChange, "routine change") }),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeRoutine":
    case "restoreRoutine":
      return {
        type: command.type,
        id: id(command.id, "routine id"),
        ...(command.ifChange === undefined
          ? {}
          : { ifChange: id(command.ifChange, "routine change") }),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "runRoutineNow":
      return {
        type: command.type,
        id: id(command.id, "routine id"),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readRoutine":
      return {
        type: command.type,
        id: id(command.id, "routine id"),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "dismissSignIn":
      return command.signInId === undefined
        ? { type: "dismissSignIn" }
        : { type: "dismissSignIn", signInId: id(command.signInId, "sign-in") };
    case "cancelSignIn":
      return {
        type: "cancelSignIn",
        ...(command.signInId === undefined ? {} : { signInId: id(command.signInId, "sign-in") }),
        ...(command.setupToken === true ? { setupToken: true } : {}),
      };
    case "checkClaudeCode":
      return { type: "checkClaudeCode" };
    case "useClaudeCode":
      return {
        type: "useClaudeCode",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        shown: claudeCodeShownOf(command.shown),
      };
    case "switchToClaudeCode": {
      const connectedAt: unknown = command.connectedAt;
      if (
        connectedAt !== null &&
        !(typeof connectedAt === "number" && Number.isSafeInteger(connectedAt))
      )
        throw new Error("invalid connection");
      return {
        type: "switchToClaudeCode",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        connectedAt,
      };
    }
    case "undoClaudeCode":
      return {
        type: "undoClaudeCode",
        id: id(command.id, "move"),
        stamp: gatewayStampOf(command.stamp),
        shown: claudeCodeShownOf(command.shown),
      };
    case "claudeCodeMoves":
      return { type: "claudeCodeMoves", stamp: gatewayStampOf(command.stamp) };
    // The stamp alone: nothing the page sends names a program, an argument or a variable.
    case "signInClaudeCode":
    case "cancelClaudeCodeSignIn":
    case "setUpClaudeCode":
      return { type: command.type, stamp: gatewayStampOf(command.stamp) };
    case "claudeCodeSetUp":
      return { type: "claudeCodeSetUp" };
    case "createClaudeCodeBot":
      return {
        type: "createClaudeCodeBot",
        shown: claudeCodeShownOf(command.shown),
        name: shortText(command.name, 128, "name"),
        avatar:
          command.avatar === null || command.avatar === undefined
            ? null
            : shortText(command.avatar, 32_768, "picture"),
        ...(command.job === undefined
          ? {}
          : { job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "refreshAccounts":
      return {
        type: command.type,
        ...(command.named === true ? { named: true as const } : {}),
        ...(command.fresh === true ? { fresh: true as const } : {}),
      };
    case "findAccounts":
    case "recheckSignIn":
      return { type: command.type };
    case "installAgent":
    case "signInAgent":
    case "stopAgentSignIn":
    case "sendAgentSignInCode": {
      if (command.agent !== "claude" && command.agent !== "codex") throw new Error("invalid agent");
      const { agent } = command;
      if (command.type === "sendAgentSignInCode")
        return { type: command.type, agent, code: secretText(command.code) };
      if (command.type === "installAgent" || command.away !== true)
        return { type: command.type, agent };
      return { type: command.type, agent, away: true };
    }
    case "checkEngineUpdate":
    case "dismissEngineUpdate":
      return { type: command.type };
    case "updateEngine":
      return command.now === true ? { type: command.type, now: true } : { type: command.type };
    case "askAgent": {
      const { schema, wait, effort, images, illustration } = command;
      if (
        illustration !== undefined &&
        (illustration !== true ||
          schema !== undefined ||
          wait !== "long" ||
          typeof command.prompt !== "string" ||
          command.prompt.length > 4800)
      )
        throw new Error("invalid illustration request");
      if (images !== undefined) {
        if (!Array.isArray(images) || !images.length || images.length > ASK_IMAGE_COUNT)
          throw new Error("invalid image count");
        const limit = Math.floor(ASK_IMAGE_CHARS / images.length);
        for (const image of images) {
          if (
            typeof image !== "string" ||
            image.length > limit ||
            image.length % 4 ||
            !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(image)
          )
            throw new Error("invalid image preview");
        }
      }
      if (wait !== undefined && wait !== "short" && wait !== "long")
        throw new Error("invalid wait");
      if (
        schema !== undefined &&
        (schema === null ||
          typeof schema !== "object" ||
          Array.isArray(schema) ||
          JSON.stringify(schema).length > ASK_AGENT_SCHEMA_MAX_CHARS)
      )
        throw new Error("invalid shape");
      return {
        type: "askAgent",
        ...(illustration ? { illustration: true as const } : {}),
        ...(wait === undefined ? {} : { wait }),
        subscription: id(command.subscription, "subscription"),
        model: id(command.model, "model"),
        ...(effort === undefined ? {} : { effort: id(effort, "effort") }),
        prompt: shortText(command.prompt, ASK_AGENT_PROMPT_MAX_CHARS, "question"),
        ...(images === undefined ? {} : { images: [...images] }),
        ...(schema === undefined
          ? {}
          : { schema: JSON.parse(JSON.stringify(schema)) as Record<string, unknown> }),
      };
    }
    case "stopAskingAgent":
    case "listAskableSubscriptions":
      return { type: command.type };
    case "importHomes":
      return { type: "importHomes", ...importPath(command.path) };
    case "importPreview":
      return { type: "importPreview", home: importHome(command.home), ...importPath(command.path) };
    case "importStart": {
      const bots = importSources(command.bots);
      let agent: EngineAgentKind | Record<string, EngineAgentKind>;
      if (command.agent === "claude" || command.agent === "codex") agent = command.agent;
      else {
        const choices = record(command.agent, "agent");
        if (Object.keys(choices).length !== new Set(bots).size) throw new Error("invalid agent");
        agent = Object.fromEntries(
          bots.map((source) => {
            const choice = choices[source];
            if (!Object.hasOwn(choices, source) || (choice !== "claude" && choice !== "codex"))
              throw new Error("invalid agent");
            return [source, choice];
          }),
        );
      }
      return {
        type: "importStart",
        ...(command.ref === undefined ? {} : { ref: startRefOf(command.ref) }),
        home: importHome(command.home),
        ...importPath(command.path),
        bots,
        agent,
        ...(command.pictures === undefined ? {} : { pictures: importPictures(command.pictures) }),
        ...(command.stamp === undefined ? {} : { stamp: readStampOf(command.stamp) }),
      };
    }
    case "importStop":
      return {
        type: "importStop",
        importId: id(command.importId, "import"),
        ...(command.stamp === undefined ? {} : { stamp: readStampOf(command.stamp) }),
      };
    case "importStarted":
    case "importSettle":
      return {
        type: command.type,
        ref: startRefOf(command.ref),
        stamp: {
          ...phoneStampOf(command.stamp),
          clientId: id(record(command.stamp, "gateway stamp").clientId, "client"),
        },
      };
    case "importRelease":
      return { type: command.type, ref: startRefOf(command.ref) };
    case "importResult":
      return { type: command.type, importId: id(command.importId, "import") };
    case "importUndo":
      return {
        type: "importUndo",
        importId: id(command.importId, "import"),
        sources: importSources(command.sources),
        ...(command.stamp === undefined ? {} : { stamp: readStampOf(command.stamp) }),
      };
    case "dismissBotCreation":
      return command.failedOnly === true
        ? { type: "dismissBotCreation", failedOnly: true }
        : { type: "dismissBotCreation" };
    case "loadModelCatalog":
      return { type: "loadModelCatalog", provider: providerId(command.provider) };
    case "refreshModels":
      return {
        type: "refreshModels",
        provider: providerId(command.provider),
        stamp: gatewayStampOf(command.stamp),
      };
    case "checkLock":
      return { type: command.type, botId: botId(command.botId) };
    case "removeBotFallbacks":
      return {
        type: "removeBotFallbacks",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setModelDefaults": {
      const edit =
        command.edit && typeof command.edit === "object" && !Array.isArray(command.edit)
          ? (command.edit as Record<string, unknown>)
          : null;
      if (
        command.edit !== undefined &&
        (!edit || (edit.operation !== "add" && edit.operation !== "remove"))
      )
        throw new Error("invalid backup edit");
      const changeId =
        command.changeId === undefined ? undefined : id(command.changeId, "change id");
      const values = defaultsValuesOf(command.values);
      if (edit && Object.keys(values).length !== 0) throw new Error("invalid defaults");
      if (!edit && !changeId && Object.keys(values).length === 0)
        throw new Error("invalid defaults");
      return {
        type: "setModelDefaults",
        values,
        ...(edit
          ? {
              edit: {
                operation: edit.operation as DefaultsBackupEdit["operation"],
                model: edit.operation === "add" ? modelRef(edit.model) : id(edit.model, "model"),
              },
            }
          : {}),
        ...(changeId ? { changeId } : {}),
        restart: command.restart === true,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "changeGatewaySetting": {
      const value = settingValueOf(command.value);
      return {
        type: "changeGatewaySetting",
        path: settingPath(command.path),
        value,
        shown: readValueOf(command.shown),
        ...(command.label === undefined ? {} : { label: settingLabel(command.label) }),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "saveGatewaySettings":
      return { type: "saveGatewaySettings", stamp: phoneStampOf(command.stamp) };
    case "searchGatewaySettings":
      if (typeof command.query !== "string" || command.query.length > MAX_SETTINGS_QUERY_CHARS)
        throw new Error("invalid search");
      return {
        type: "searchGatewaySettings",
        query: command.query,
        stamp: phoneStampOf(command.stamp),
      };
    case "discardGatewaySettings":
      return { type: "discardGatewaySettings" };
    case "settleGatewaySetting":
      if (command.keep !== "mine" && command.keep !== "theirs") throw new Error("invalid choice");
      return {
        type: "settleGatewaySetting",
        path: settingPath(command.path),
        keep: command.keep,
        since: readValueOf(command.since),
        value: settingValueOf(command.value),
        stamp: phoneStampOf(command.stamp),
      };
    case "putBackModelDefaults":
      return {
        type: "putBackModelDefaults",
        stamp: gatewayStampOf(command.stamp),
        changeId: id(command.changeId, "change id"),
        restart: command.restart === true,
      };
    case "allowBotModel": {
      const provider = providerId(command.provider);
      return {
        type: "allowBotModel",
        botId: botId(command.botId),
        provider,
        // As the gateway's config names it: a quantization suffix (`@q4_k_m`) may be its own.
        model: configuredModel(provider, command.model),
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "setBotEffort":
      return {
        type: "setBotEffort",
        botId: botId(command.botId),
        provider: providerId(command.provider),
        // The bot's model as the config names it (an `@q4_k_m` may be its own), as for Allow.
        model: configuredModel(providerId(command.provider), command.model),
        effort: id(command.effort, "effort"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotComputer":
    case "setBotUsesProfile":
    case "setBotFastMode":
      if (typeof command.on !== "boolean")
        throw new Error(
          command.type === "setBotComputer"
            ? "invalid Mac access"
            : command.type === "setBotUsesProfile"
              ? "invalid profile switch"
              : "invalid fast mode",
        );
      return {
        type: command.type,
        botId: botId(command.botId),
        on: command.on,
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeAllowedAction":
      return {
        type: "removeAllowedAction",
        botId: botId(command.botId),
        action: allowedAction(command.action),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotRules":
      return {
        type: "setBotRules",
        botId: botId(command.botId),
        rules: command.rules === null ? null : botRules(command.rules),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotPermissions":
      if (command.permissions !== "full" && command.permissions !== "ask")
        throw new Error("invalid permissions");
      return {
        type: "setBotPermissions",
        botId: botId(command.botId),
        permissions: command.permissions,
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotClosedTo":
      return {
        type: "setBotClosedTo",
        botId: botId(command.botId),
        closedTo: closedTo(command.closedTo),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoModelAllowed":
      return {
        type: "undoModelAllowed",
        botId: botId(command.botId),
        id: id(command.id, "addition"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoForgottenMemory":
      return {
        type: "undoForgottenMemory",
        botId: botId(command.botId),
        turnId: id(command.turnId, "turn"),
        text: shortText(command.text, MAX_MEMORY_BYTES, "memory"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readMemoryChange":
      return {
        type: "readMemoryChange",
        botId: botId(command.botId),
        turnId: id(command.turnId, "turn"),
        itemId: id(command.itemId, "item id"),
        text: shortText(command.text, MAX_MEMORY_BYTES, "memory"),
      };
    case "undoMemoryChange":
      return {
        type: "undoMemoryChange",
        botId: botId(command.botId),
        turnId: id(command.turnId, "turn"),
        itemId: id(command.itemId, "item id"),
        text: shortText(command.text, MAX_MEMORY_BYTES, "memory"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoLearnedSkill":
      return {
        type: "undoLearnedSkill",
        botId: botId(command.botId),
        changeId: id(command.changeId, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "listBotSkills":
      return { type: command.type, botId: botId(command.botId) };
    case "readBotSkill":
      return { type: command.type, botId: botId(command.botId), name: skillName(command.name) };
    case "addBotSkill":
      return {
        type: command.type,
        botId: botId(command.botId),
        name: skillName(command.name),
        description: skillDescription(command.description),
        text: skillFileText(command.text),
        ...originOf(command.from),
        stamp: gatewayStampOf(command.stamp),
      };
    case "listBotReferences":
      return { type: command.type, botId: botId(command.botId) };
    case "readBotReference":
      return { type: command.type, botId: botId(command.botId), name: referenceName(command.name) };
    case "addBotReference":
      if (typeof command.text !== "string" || utf8Length(command.text) > MAX_REFERENCE_BYTES)
        throw new Error("A reference file holds at most 1 MB.");
      return {
        type: command.type,
        botId: botId(command.botId),
        name: referenceName(command.name),
        text: command.text,
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeBotReference":
      return {
        type: command.type,
        botId: botId(command.botId),
        name: referenceName(command.name),
        stamp: gatewayStampOf(command.stamp),
      };
    case "saveBotSkill":
      if (typeof command.hash !== "string" || !/^[a-f0-9]{64}$/i.test(command.hash))
        throw new Error("invalid skill revision");
      return {
        type: command.type,
        botId: botId(command.botId),
        name: skillName(command.name),
        description: skillDescription(command.description),
        text: skillFileText(command.text),
        hash: command.hash,
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeBotSkill":
      return {
        type: command.type,
        botId: botId(command.botId),
        name: skillName(command.name),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreBotSkill":
      return {
        type: command.type,
        botId: botId(command.botId),
        archived: skillName(command.archived),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoBotName":
      return {
        type: "undoBotName",
        botId: botId(command.botId),
        // A gateway's change is a short run id; the engine's is its rename's command id.
        run: id(command.run, "change"),
        from: shortText(command.from, MAX_BOT_NAME_CHARS * 2, "name"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "renameBot":
      return {
        type: "renameBot",
        botId: botId(command.botId),
        name: shortText(command.name, MAX_BOT_NAME_CHARS * 2, "name"),
        seen: shortText(command.seen, MAX_NAME_CHARS, "name"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readBotInstructions":
      return {
        type: "readBotInstructions",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "writeBotInstruction": {
      const name = oneOf(command.name, INSTRUCTION_FILES, "instruction file");
      const { content, expectedHash } = command;
      if (typeof content !== "string") throw new Error("invalid instruction content");
      const contentBytes = utf8Length(content);
      if (contentBytes > MAX_INSTRUCTION_EDIT_BYTES)
        throw new Error(instructionsTooLong(contentBytes, MAX_INSTRUCTION_EDIT_BYTES));
      if (
        expectedHash !== null &&
        (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedHash))
      )
        throw new Error("invalid instruction revision");
      return {
        type: "writeBotInstruction",
        botId: botId(command.botId),
        name,
        content,
        expectedHash,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "setBotLabel":
      return {
        type: "setBotLabel",
        botId: botId(command.botId),
        label: shortText(command.label, MAX_BOT_LABEL_CHARS * 2, "label"),
        seen: command.seen === null ? null : shortText(command.seen, MAX_NAME_CHARS, "label"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "dismissBotName":
      return {
        type: "dismissBotName",
        botId: botId(command.botId),
        run: shortText(command.run, 16, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "startOpenClawUpdate":
      return { type: "startOpenClawUpdate", stamp: gatewayStampOf(command.stamp) };
    case "dismissOpenClawUpdate":
      return { type: "dismissOpenClawUpdate" };
    case "checkOpenClawUpdate":
      return { type: "checkOpenClawUpdate" };
    case "releaseOpenClawUpdateHold":
      return { type: "releaseOpenClawUpdateHold" };
    case "finishBot":
      return {
        type: "finishBot",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        ...(command.account === undefined ? {} : { account: profileId(command.account) }),
      };
    case "startSignIn":
      return {
        type: "startSignIn",
        methodId: id(command.methodId, "sign-in method"),
        ...(command.signInId === undefined ? {} : { signInId: id(command.signInId, "sign-in") }),
        botId: command.botId === null || command.botId === undefined ? null : botId(command.botId),
      };
    case "answerSignIn":
      return {
        type: "answerSignIn",
        value: secretText(command.value),
        ...(command.setupToken === true ? { setupToken: true } : {}),
      };
    case "saveApiKey":
      return {
        type: "saveApiKey",
        provider: providerId(command.provider),
        key: secretText(command.key),
        botId: command.botId === null || command.botId === undefined ? null : botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        ...(command.signInId === undefined ? {} : { signInId: id(command.signInId, "sign-in") }),
      };
    case "chooseSignInAccount":
      return { type: "chooseSignInAccount", profileId: profileId(command.profileId) };
    case "setAccountLabel":
      return {
        type: "setAccountLabel",
        profileId: profileId(command.profileId),
        label: shortText(command.label, 128, "label"),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
        ...(command.was === undefined ? {} : { was: shortText(command.was, 128, "label") }),
      };
    case "disconnectAccount":
      return {
        type: "disconnectAccount",
        profileId: profileId(command.profileId),
        stamp: gatewayStampOf(command.stamp),
        ...(command.moveBotsTo === undefined ? {} : { moveBotsTo: profileId(command.moveBotsTo) }),
      };
    case "setNewBotsStart":
      return { type: "setNewBotsStart", profileId: profileId(command.profileId) };
    case "confirmAccountHome":
      return { type: "confirmAccountHome", profileId: profileId(command.profileId) };
    case "createBot":
      return {
        type: "createBot",
        name: shortText(command.name, 128, "name"),
        avatar:
          command.avatar === null || command.avatar === undefined
            ? null
            : shortText(command.avatar, 32_768, "picture"),
        account:
          command.account === null || command.account === undefined
            ? null
            : profileId(command.account),
        provider: providerId(command.provider),
        model: modelId(command.model),
        ...(command.verifyAccountModel === true ? { verifyAccountModel: true } : {}),
        effort:
          command.effort === null || command.effort === undefined
            ? null
            : id(command.effort, "effort"),
        ...(command.job === undefined
          ? {}
          : { job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job") }),
        ...(command.permissions === undefined
          ? {}
          : { permissions: oneOf(command.permissions, ["full", "ask"], "permissions") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "sendSetupMessage":
      return {
        type: "sendSetupMessage",
        key: sessionKey(command.key),
        text: messageText(command.text),
        stamp: gatewayStampOf(command.stamp),
        ...(command.id === undefined ? {} : { id: id(command.id, "message id") }),
      };
    case "readBotJob":
      return { type: "readBotJob", botId: botId(command.botId) };
    case "undoNewBot":
      return {
        type: "undoNewBot",
        run: id(command.run, "run"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "dismissNewBot":
      return { type: "dismissNewBot", run: id(command.run, "run") };
    case "setBotJob":
      if (
        command.expected !== undefined &&
        command.expected !== null &&
        (typeof command.expected !== "string" || !/^[a-f0-9]{64}$/.test(command.expected))
      )
        throw new Error("invalid job digest");
      return {
        type: "setBotJob",
        ...(command.expected !== undefined && { expected: command.expected }),
        botId: botId(command.botId),
        job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotPicture":
      if (
        command.expected !== null &&
        (typeof command.expected !== "string" || !/^[a-f0-9]{64}$/.test(command.expected))
      )
        throw new Error("invalid picture digest");
      if (
        command.read !== undefined &&
        command.read !== null &&
        (typeof command.read !== "string" || !/^[A-Za-z0-9:_=+/-]{1,128}$/.test(command.read))
      )
        throw new Error("invalid settings read");
      return {
        type: "setBotPicture",
        stamp: gatewayStampOf(command.stamp),
        botId: botId(command.botId),
        avatar: shortText(command.avatar, 32_768, "picture"),
        expected: command.expected,
        ...(command.read !== undefined && { read: command.read }),
      };
    case "readBotPicture":
      return {
        type: "readBotPicture",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "changeBotAccount":
      return {
        type: "changeBotAccount",
        botId: botId(command.botId),
        account:
          command.account === null || command.account === undefined
            ? null
            : profileId(command.account),
        provider: providerId(command.provider),
        model: modelId(command.model),
        effort:
          command.effort === null || command.effort === undefined
            ? null
            : id(command.effort, "effort"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotModel":
      return {
        type: "setBotModel",
        botId: botId(command.botId),
        model: modelId(command.model),
        effort:
          command.effort === null || command.effort === undefined
            ? null
            : id(command.effort, "effort"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "putBackModel":
      return {
        type: "putBackModel",
        botId: botId(command.botId),
        before: command.before === null ? null : id(command.before, "model"),
        after: command.after === null ? null : id(command.after, "model"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "disconnect":
      if (
        typeof command.gatewayUrl !== "string" ||
        command.gatewayUrl.length > MAX_GATEWAY_URL_CHARS
      )
        throw new Error("invalid url");
      return { type: "disconnect", gatewayUrl: command.gatewayUrl };
    case "nameGateway":
      if (
        typeof command.gatewayUrl !== "string" ||
        command.gatewayUrl.length > MAX_GATEWAY_URL_CHARS
      )
        throw new Error("invalid url");
      if (typeof command.name !== "string" || command.name.length > 1000)
        throw new Error("invalid name");
      return { type: "nameGateway", gatewayUrl: command.gatewayUrl, name: command.name };
    case "requestFullControl":
    case "dismissFullControl":
      if (
        typeof command.gatewayUrl !== "string" ||
        command.gatewayUrl.length > MAX_GATEWAY_URL_CHARS
      )
        throw new Error("invalid url");
      return {
        type: command.type,
        gatewayUrl: command.gatewayUrl,
        deviceId: id(command.deviceId, "device id"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "helpReadAgain":
      return { type: "helpReadAgain" };
    case "helpCheck":
      return command.subject === undefined
        ? { type: "helpCheck" }
        : { type: "helpCheck", subject: helpSubjectOf(command.subject) };
    case "suspend":
    case "retry":
      return {
        type: command.type,
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "connectDevGateway":
    case "helpRepair":
    case "helpClose":
    case "setupLook":
    case "setupCancel":
    case "setupConnect":
    case "setupStart":
    case "setupReset":
    case "setupCancelCode":
      return { type: command.type };
    case "setupConnectCode":
      if (typeof command.readId !== "string" || command.readId.length > MAX_ID_CHARS)
        throw new Error("That isn't a setup code Clawtrate can use.");
      return { type: "setupConnectCode", readId: command.readId };
    case "setupReadCode":
      if (typeof command.text !== "string" || command.text.length > MAX_SETUP_CODE_TEXT_CHARS)
        throw new Error("That isn't a setup code Clawtrate can use.");
      return { type: "setupReadCode", text: command.text };
    case "otherComputerRead":
    case "otherComputerConnect":
      if (typeof command.text !== "string" || command.text.length > MAX_OTHER_COMPUTER_LINK_CHARS)
        throw new Error("That isn't a setup code Clawtrate can use.");
      return { type: command.type, text: command.text };
    case "otherComputerUse":
      return {
        type: "otherComputerUse",
        computer: oneOf(command.computer, ["this", "other"] as const, "computer"),
      };
    case "otherComputerForget":
      if (command.homeId === undefined) return { type: command.type };
      return { type: command.type, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "useBotHome":
    case "retryBotHome":
      return { type: command.type, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "phoneWifiCode":
    case "phoneWifiOn":
    case "sharingOff":
      return { type: command.type };
    case "otherComputerPhoneCode":
      if (command.retry === undefined) return { type: command.type };
      if (typeof command.retry !== "boolean") throw new Error("Invalid retry.");
      return { type: command.type, retry: command.retry };
    case "phoneAddressCode":
      if (typeof command.address !== "string" || command.address.length > MAX_PHONE_ADDRESS_CHARS)
        throw new Error("That isn't an address Clawtrate can use.");
      return { type: "phoneAddressCode", address: command.address };
    case "phoneRemove":
      if (typeof command.deviceId !== "string" || command.deviceId.length > MAX_ID_CHARS)
        throw new Error("Invalid device.");
      return { type: "phoneRemove", deviceId: command.deviceId };
    case "machineAdd":
      if (typeof command.name !== "string" || command.name.length > MAX_SSH_NAME_CHARS)
        throw new Error("That isn't a machine's name.");
      return { type: "machineAdd", name: command.name };
    case "machineUse":
      return {
        type: "machineUse",
        computer: oneOf(command.computer, ["this", "machine"] as const, "computer"),
      };
    case "machinePhoneRemove":
      if (typeof command.deviceId !== "string" || command.deviceId.length > MAX_ID_CHARS)
        throw new Error("Invalid device.");
      return { type: "machinePhoneRemove", deviceId: command.deviceId };
    case "pairedDevices":
      return { type: "pairedDevices" };
    case "pairedDeviceRename":
      if (typeof command.name !== "string" || !isDeviceName(command.name))
        throw new Error("That name can't be used.");
      return {
        type: "pairedDeviceRename",
        stamp: devicesStampOf(command.stamp),
        deviceId: deviceIdOf(command.deviceId),
        name: command.name,
      };
    case "pairedDeviceRemove":
      return {
        type: "pairedDeviceRemove",
        stamp: devicesStampOf(command.stamp),
        deviceId: deviceIdOf(command.deviceId),
      };
    case "machinesFound":
    case "machineConnectAgain":
    case "machineRemove":
    case "machineForget":
    case "machineVerify":
      return { type: command.type };
    case "setupInstall":
      if (command.action === undefined) return { type: "setupInstall" };
      if (command.action === "continue" || command.action === "replace")
        return { type: "setupInstall", action: command.action };
      throw new Error("Invalid setup install action.");
    case "setupInstalled":
    case "setupCloseRemoval":
      return { type: command.type };
    case "setupRemove":
      if (typeof command.keepData !== "boolean") throw new Error("Invalid removal choice.");
      return { type: "setupRemove", keepData: command.keepData };
    case "sendMessage": {
      const ids = command.attachmentIds ?? [];
      if (
        !Array.isArray(ids) ||
        ids.length > MAX_ATTACHMENTS_PER_MESSAGE ||
        ids.some((each) => {
          try {
            id(each, "attachment id");
            return false;
          } catch {
            return true;
          }
        })
      ) {
        throw new Error("invalid attachments");
      }
      return {
        type: "sendMessage",
        key: sessionKey(command.key),
        text: messageText(command.text),
        mode: command.mode === "queue" ? "queue" : "auto",
        attachmentIds: ids as string[],
        ...(command.replyToId !== undefined
          ? { replyToId: id(command.replyToId, "message id") }
          : {}),
        ...(command.quotes !== undefined && { quotes: replyQuotes(command.quotes) }),
        ...linkKeysOf(command.linkKeys),
      };
    }
    case "answerLateQuestion": {
      const raw = command.choice;
      let choice: LateChoice;
      if (raw === "skip") choice = "skip";
      else {
        const given = asRecord(raw)?.answers;
        if (!Array.isArray(given) || given.length < 1 || given.length > 3)
          throw new Error("invalid answer");
        choice = {
          answers: given.map((each) => {
            const answer = asRecord(each);
            if (
              typeof answer?.option === "number" &&
              Number.isInteger(answer.option) &&
              answer.option >= 0 &&
              answer.option < 4
            )
              return { option: answer.option };
            if (typeof answer?.text === "string") return { text: messageText(answer.text) };
            throw new Error("invalid answer");
          }),
        };
      }
      if (command.stamp === undefined) throw new Error("invalid gateway");
      return {
        type: "answerLateQuestion",
        key: sessionKey(command.key),
        sessionId: id(command.sessionId, "session id"),
        runId: id(command.runId, "run id"),
        toolCallId: id(command.toolCallId, "tool call id"),
        choice,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "setTurnLimit":
      if (typeof command.minutes !== "number" || !Number.isInteger(command.minutes))
        throw new Error("invalid turn limit");
      return { type: "setTurnLimit", minutes: command.minutes };
    case "readBotGuides":
      return { type: "readBotGuides" };
    case "undoSkillChange":
      if (typeof command.reviewId !== "string" || !SKILL_REVIEW_ID.test(command.reviewId))
        throw new Error("invalid skill review");
      return {
        type: "undoSkillChange",
        agentId: botId(command.agentId),
        reviewId: command.reviewId,
        stamp: gatewayStampOf(command.stamp),
      };
    case "setShowChannelChats":
      if (typeof command.on !== "boolean") throw new Error("invalid channel chats setting");
      return { type: "setShowChannelChats", on: command.on };
    case "setShowOtherToolSessions":
      if (typeof command.on !== "boolean") throw new Error("invalid other tools setting");
      return { type: "setShowOtherToolSessions", on: command.on };
    case "setShowGatewayBot":
      if (typeof command.on !== "boolean") throw new Error("invalid gateway bot setting");
      return { type: "setShowGatewayBot", on: command.on };
    case "readComposerMenu": {
      if (command.trigger !== "/" && command.trigger !== "@") throw new Error("invalid menu");
      const query =
        command.query === undefined
          ? undefined
          : shortText(command.query, MAX_MENU_QUERY_CHARS, "query");
      return {
        type: "readComposerMenu",
        key: command.key === null && command.trigger === "@" ? null : sessionKey(command.key),
        trigger: command.trigger,
        ...(query !== undefined ? { query } : {}),
      };
    }
    case "linkTasks":
      if (!Array.isArray(command.keys) || command.keys.length > MAX_LINKED_TASKS)
        throw new Error("invalid task list");
      if (command.refuseUnlisted !== undefined && command.refuseUnlisted !== true)
        throw new Error("invalid task list");
      return {
        type: "linkTasks",
        keys: command.keys.map(sessionKey),
        ...(command.refuseUnlisted ? { refuseUnlisted: true as const } : {}),
      };
    case "attachLibrarySkill":
      return {
        type: "attachLibrarySkill",
        key: sessionKey(command.key),
        skillId: id(command.skillId, "skill id"),
        revision: id(command.revision, "skill revision"),
      };
    case "detachLibrarySkill":
      return {
        type: "detachLibrarySkill",
        key: sessionKey(command.key),
        skillId: id(command.skillId, "skill id"),
      };
    case "setReaction": {
      const emoji = command.emoji;
      if (typeof emoji !== "string" || emoji.length === 0 || emoji.length > 64)
        throw new Error("invalid emoji");
      return {
        type: "setReaction",
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
        emoji,
        remove: command.remove === undefined ? false : flag(command.remove),
      };
    }
    case "changeNotRunComputerUse":
      return {
        type: command.type,
        key: sessionKey(command.key),
        runId: id(command.runId, "run id"),
        restore: flag(command.restore),
        stamp: gatewayStampOf(command.stamp),
        ...(command.turnOn === undefined ? {} : { turnOn: flag(command.turnOn) }),
      };
    case "retryNotRun":
    case "dismissNotRun":
      return {
        type: command.type,
        key: sessionKey(command.key),
        runId: id(command.runId, "run id"),
        ...(command.stamp !== undefined ? { stamp: gatewayStampOf(command.stamp) } : {}),
      };
    case "retryMessage":
    case "deleteMessage":
    case "cancelQueued":
    case "sendQueuedNow":
    case "takeBackMessage":
    case "sendAgain":
      return {
        type: command.type,
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
        ...(command.type === "takeBackMessage" &&
          command.replyQuotes === true && { replyQuotes: true as const }),
      };
    case "unlinkThread":
      return {
        type: "unlinkThread",
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
        taskId: sessionKey(command.taskId),
        stamp: gatewayStampOf(command.stamp),
      };
    // The engine checks a call's voice, pace and place in a reply, and says why in its own words.
    case "startCall": {
      const { voice, pace } = command;
      if (voice !== undefined && voice !== null) shortText(voice, MAX_CALL_VOICE_CHARS, "voice");
      if (pace !== undefined && (typeof pace !== "number" || !Number.isFinite(pace)))
        throw new Error("invalid pace");
      return {
        type: "startCall",
        key: sessionKey(command.key),
        ...(voice === undefined ? {} : { voice: voice as string | null }),
        ...(pace === undefined ? {} : { pace: pace as number }),
      };
    }
    case "endCall":
      if (command.incomplete !== undefined && command.incomplete !== true)
        throw new Error("invalid call end");
      return {
        type: "endCall",
        key: sessionKey(command.key),
        callId: id(command.callId, "call id"),
        ...(command.incomplete === true ? { incomplete: true as const } : {}),
      };
    case "sendSpoken":
      return {
        type: "sendSpoken",
        key: sessionKey(command.key),
        callId: id(command.callId, "call id"),
        text: messageText(command.text),
      };
    case "heard":
      return {
        type: "heard",
        key: sessionKey(command.key),
        callId: id(command.callId, "call id"),
        messageId: id(command.messageId, "message id"),
        upTo: count(command.upTo, Number.MAX_SAFE_INTEGER, "place heard"),
      };
    case "callFeedback":
      return {
        type: "callFeedback",
        key: sessionKey(command.key),
        callId: id(command.callId, "call id"),
        feedback:
          command.feedback === null
            ? null
            : oneOf(command.feedback, ["good", "bad"] as const, "feedback"),
      };
    case "createTask": {
      if (typeof command.botId !== "string" || !BOT_ID_PATTERN.test(command.botId)) {
        throw new Error("invalid bot id");
      }
      const label = command.label;
      if (
        label !== undefined &&
        label !== null &&
        (typeof label !== "string" || label.length > MAX_LABEL_CHARS)
      ) {
        throw new Error("invalid label");
      }
      return {
        type: "createTask",
        botId: command.botId,
        text: messageText(command.text),
        label: label ?? null,
        ...linkKeysOf(command.linkKeys),
      };
    }
    case "stopRun":
      return { type: "stopRun", key: sessionKey(command.key), runId: id(command.runId, "run id") };
    case "answerQuestion":
      return {
        type: "answerQuestion",
        key: sessionKey(command.key),
        questionId: id(command.questionId, "question id"),
        answers: answers(command.answers),
        ...(command.stamp !== undefined ? { stamp: gatewayStampOf(command.stamp) } : {}),
      };
    case "dismissQuestion":
      return {
        type: "dismissQuestion",
        key: sessionKey(command.key),
        questionId: id(command.questionId, "question id"),
        ...(command.stamp !== undefined ? { stamp: gatewayStampOf(command.stamp) } : {}),
        ...(command.skip === true ? { skip: true as const } : {}),
      };
    case "resolveApproval": {
      const decision = command.decision;
      if (decision !== "allow-once" && decision !== "allow-always" && decision !== "deny") {
        throw new Error("invalid decision");
      }
      if (
        command.installClawtrate !== undefined &&
        (command.installClawtrate !== true || decision === "deny")
      )
        throw new Error("invalid installation decision");
      const days = command.expiresInDays;
      if (
        days !== undefined &&
        days !== null &&
        (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650)
      ) {
        throw new Error("invalid duration");
      }
      const shown = command.shownDigest;
      if (
        shown !== undefined &&
        shown !== null &&
        (typeof shown !== "string" || shown.length > 128)
      ) {
        throw new Error("invalid digest");
      }
      return {
        type: "resolveApproval",
        key: sessionKey(command.key),
        approvalId: id(command.approvalId, "approval id"),
        ...(command.installClawtrate === true && { installClawtrate: true as const }),
        decision,
        expiresInDays: days ?? null,
        shownDigest: shown ?? null,
      };
    }
    case "readApprovalText":
      return {
        type: "readApprovalText",
        key: sessionKey(command.key),
        approvalId: id(command.approvalId, "approval id"),
      };
    case "checkApproval":
      return {
        type: "checkApproval",
        key: sessionKey(command.key),
        approvalId: id(command.approvalId, "approval id"),
      };
    case "readHistoryItem":
      return {
        type: "readHistoryItem",
        key: sessionKey(command.key),
        itemId: id(command.itemId, "item id"),
        ...(command.priority === "low" ? { priority: "low" } : {}),
      };
    case "retryCreation":
    case "dismissCreation":
      return { type: command.type, creationId: id(command.creationId, "creation id") };
    case "readStepRaw":
      return {
        type: "readStepRaw",
        key: sessionKey(command.key),
        stepId: id(command.stepId, "step id"),
      };
    case "releaseAttachments": {
      const ids = command.attachmentIds;
      if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS_PER_MESSAGE)
        throw new Error("invalid attachments");
      return {
        type: "releaseAttachments",
        attachmentIds: ids.map((each) => id(each, "attachment id")),
      };
    }
    case "readRunRaw":
      return {
        type: "readRunRaw",
        key: sessionKey(command.key),
        runId: id(command.runId, "run id"),
      };
    case "openSession":
      return {
        type: "openSession",
        key: sessionKey(command.key),
        ...(command.preview === true ? { preview: true as const } : {}),
      };
    case "closeSession":
      return { type: "closeSession", key: sessionKey(command.key) };
    case "reloadSession":
      return {
        type: "reloadSession",
        key: sessionKey(command.key),
        ...(command.failed === undefined
          ? {}
          : { failed: shortText(command.failed, MAX_MESSAGE_LINE_CHARS, "error") }),
      };
    case "loadEarlier":
      return { type: "loadEarlier", key: sessionKey(command.key) };
    case "keepPlace": {
      const { item, offset } = command;
      if (typeof offset !== "number" || !Number.isFinite(offset) || Math.abs(offset) > 1e6)
        throw new Error("invalid offset");
      return {
        type: "keepPlace",
        key: sessionKey(command.key),
        item: item === null ? null : id(item, "item id"),
        offset: Math.round(offset),
      };
    }
    case "listTaskFiles":
      return { type: "listTaskFiles", key: sessionKey(command.key) };
    case "listHandedFiles":
      return {
        type: "listHandedFiles",
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readTaskFile":
    case "readCheckoutDiff":
      return { type: command.type, key: sessionKey(command.key), path: filePath(command.path) };
    case "readChatPicture":
      return {
        type: "readChatPicture",
        key: sessionKey(command.key),
        artifactId: id(command.artifactId, "picture id"),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
        ...pictureOffset(command.offset),
      };
    case "readChatFile":
      return {
        type: "readChatFile",
        key: sessionKey(command.key),
        artifactId: id(command.artifactId, "file id"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readSentPicture":
      return {
        type: "readSentPicture",
        key: sessionKey(command.key),
        messageKey: id(command.messageKey, "message key"),
        index: count(command.index, MAX_ATTACHMENTS_PER_MESSAGE - 1, "file index"),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
        ...pictureOffset(command.offset),
      };
    case "listMemory":
    case "listMemoryItems":
    case "readTurnContext":
      return { type: command.type, botId: botId(command.botId) };
    case "changeMemoryItem": {
      const { text } = command;
      if (text !== null && (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES))
        throw new Error("The memory exceeds the edit limit.");
      return {
        type: "changeMemoryItem",
        botId: botId(command.botId),
        id: id(command.id, "memory id"),
        text,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "addMemoryItem": {
      const { scope, text, taskId } = command;
      if (scope !== "personal" && scope !== "bot" && scope !== "task")
        throw new Error("invalid memory scope");
      if (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES)
        throw new Error("The memory exceeds the edit limit.");
      return {
        type: "addMemoryItem",
        botId: botId(command.botId),
        scope,
        ...(taskId === undefined ? {} : { taskId: id(taskId, "task id") }),
        text,
        ...originOf(command.from),
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "readMemory":
    case "writeMemory": {
      const path = filePath(command.path);
      if (
        path !== "MEMORY.md" &&
        path !== "USER.md" &&
        (!/^memory\/.+\.md$/i.test(path) || path.length > 512 || path.split("/").includes(".."))
      )
        throw new Error("invalid memory path");
      const target = { botId: botId(command.botId), path };
      if (command.type === "readMemory") return { type: command.type, ...target };
      const { content, expectedHash, stamp } = command;
      if (
        content !== null &&
        (typeof content !== "string" || utf8Length(content) > MAX_MEMORY_BYTES)
      )
        throw new Error("The memory file exceeds the edit limit.");
      if (
        expectedHash !== null &&
        (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedHash))
      )
        throw new Error("invalid memory revision");
      return {
        type: command.type,
        ...target,
        content,
        expectedHash,
        stamp: gatewayStampOf(stamp),
      };
    }
    case "listWorkspace":
      return {
        type: "listWorkspace",
        botId: botId(command.botId),
        path: filePath(command.path, true),
        offset: count(command.offset, 1_000_000, "offset"),
      };
    case "readWorkspaceFile":
      return {
        type: "readWorkspaceFile",
        botId: botId(command.botId),
        path: filePath(command.path),
        size:
          command.size === null || command.size === undefined
            ? null
            : count(command.size, Number.MAX_SAFE_INTEGER, "size"),
        key: command.key === null || command.key === undefined ? null : sessionKey(command.key),
      };
    case "readFileChunk":
      return {
        type: "readFileChunk",
        id: id(command.id, "transfer id"),
        index: count(command.index, 100_000, "index"),
      };
    case "releaseFile":
      return { type: "releaseFile", id: id(command.id, "transfer id") };
    case "newTask": {
      const label = command.label;
      if (
        label !== null &&
        label !== undefined &&
        (typeof label !== "string" || label.length > MAX_TASK_LABEL_CHARS)
      )
        throw new Error("invalid label");
      return { type: "newTask", botId: botId(command.botId), label: label ?? null };
    }
    case "newMainTask":
    case "listArchived":
      return { type: command.type, botId: botId(command.botId) };
    case "listTaskModels":
    case "setTaskModel": {
      const target = asRecord(command.task);
      if (!target) throw new Error("invalid task");
      const task = {
        key: sessionKey(target.key),
        botId: botId(target.botId),
        sessionId: target.sessionId === null ? null : id(target.sessionId, "session id"),
      };
      const stamp = gatewayStampOf(command.stamp);
      if (command.type === "listTaskModels") return { type: command.type, task, stamp };
      const input = asRecord(command.patch);
      if (
        !input ||
        Object.keys(input).some(
          (key) => key !== "model" && key !== "thinkingLevel" && key !== "fastMode",
        )
      )
        throw new Error("invalid model change");
      const patch: TaskModelPatch = {};
      if ("model" in input) {
        if (input.model === null) patch.model = null;
        else {
          const model = id(input.model, "model");
          const ref = parseModelRef(model);
          if (
            !ref ||
            ref.account !== null ||
            withoutProfile(model) !== model ||
            allowRefProblem({ provider: ref.provider, model: ref.model }) !== null
          )
            throw new Error("invalid model");
          patch.model = model;
        }
      }
      if ("thinkingLevel" in input)
        patch.thinkingLevel =
          input.thinkingLevel === null ? null : id(input.thinkingLevel, "thinking level");
      if ("fastMode" in input) {
        if (typeof input.fastMode !== "boolean") throw new Error("invalid fast mode");
        patch.fastMode = input.fastMode;
      }
      if (Object.keys(patch).length === 0) throw new Error("empty model change");
      const connectedAt: unknown = command.connectedAt;
      if (connectedAt === undefined) return { type: command.type, task, stamp, patch };
      if (
        connectedAt !== null &&
        !(typeof connectedAt === "number" && Number.isSafeInteger(connectedAt))
      )
        throw new Error("invalid connection");
      return { type: command.type, task, stamp, patch, connectedAt };
    }
    case "renameTask":
      if (typeof command.label !== "string" || command.label.length > MAX_TASK_LABEL_CHARS)
        throw new Error("invalid label");
      return {
        type: "renameTask",
        key: sessionKey(command.key),
        label: command.label,
        stamp: gatewayStampOf(command.stamp),
      };
    case "regenerateTaskName":
      return {
        type: "regenerateTaskName",
        key: sessionKey(command.key),
        sessionId: id(command.sessionId, "session"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "pinTask":
      return {
        type: "pinTask",
        key: sessionKey(command.key),
        pinned: flag(command.pinned),
        stamp: gatewayStampOf(command.stamp),
      };
    case "markTask": {
      const key = sessionKey(command.key);
      const unread = flag(command.unread);
      return command.opened !== undefined && flag(command.opened)
        ? { type: "markTask", key, unread, opened: true }
        : { type: "markTask", key, unread, opened: false, stamp: gatewayStampOf(command.stamp) };
    }
    case "archiveTask":
      return {
        type: "archiveTask",
        key: sessionKey(command.key),
        stop: flag(command.stop),
        stamp: gatewayStampOf(command.stamp),
      };
    case "deleteTask":
      return {
        type: "deleteTask",
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreTask":
      return {
        type: command.type,
        key: sessionKey(command.key),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "viewMac":
      if (typeof command.full !== "boolean") throw new Error("invalid view");
      return {
        type: "viewMac",
        key: sessionKey(command.key),
        full: command.full,
        ...(command.view === undefined ? {} : { view: shortText(command.view, 64, "view") }),
        stamp: phoneStampOf(command.stamp),
      };
    case "controlMac":
      if (typeof command.take !== "boolean") throw new Error("invalid control");
      return {
        type: "controlMac",
        take: command.take,
        stamp: phoneStampOf(command.stamp),
        ...(command.remote === undefined ? {} : { remote: macTarget(command.remote) }),
      };
    case "inputMac":
      return {
        type: "inputMac",
        remote: macTarget(command.remote),
        frameId: shortText(command.frameId, 64, "frame"),
        input: macInput(command.input),
        stamp: phoneStampOf(command.stamp),
      };
    case "computerShow":
      return { type: "computerShow", key: sessionKey(command.key) };
    case "computerLeave":
    case "computerTabs":
    case "computerWatch":
    case "computerStopWatching":
    case "computerTake":
    case "computerCancelTake":
    case "computerCheck":
    case "computerStopTask":
      return { type: command.type };
    case "computerChoose":
      return { type: "computerChoose", targetId: id(command.targetId, "tab id") };
    case "computerFrame":
      return {
        type: "computerFrame",
        n: count(command.n, Number.MAX_SAFE_INTEGER, "view"),
        after: count(command.after, Number.MAX_SAFE_INTEGER, "frame"),
      };
    case "computerInput":
      return { type: "computerInput", input: parseInput(command.input) };
    case "desktopRetry":
    case "desktopSetUp":
      return { type: command.type };
    case "desktopSignIn": {
      // The account name is empty for a computer that asks for a VNC password alone.
      const field = (value: unknown, what: string, empty = false) => {
        if (
          typeof value !== "string" ||
          (!empty && value.trim() === "") ||
          utf8Length(value) > MAX_SIGN_IN_BYTES
        )
          throw new Error(`invalid ${what}`);
        return value;
      };
      return {
        type: "desktopSignIn",
        username: field(command.username, "account name", true),
        password: field(command.password, "password"),
      };
    }
    case "desktopControl":
      return { type: "desktopControl", control: flag(command.control) };
    case "desktopRead":
      return { type: "desktopRead", n: count(command.n, Number.MAX_SAFE_INTEGER, "view") };
    case "desktopWrite": {
      if (typeof command.data !== "string" || command.data.length > MAX_DESKTOP_WRITE_CHARS)
        throw new Error("invalid desktop data");
      return {
        type: "desktopWrite",
        n: count(command.n, Number.MAX_SAFE_INTEGER, "view"),
        data: command.data,
      };
    }
    case "computerRelease": {
      const answer = command.answer;
      if (answer === null || answer === undefined) return { type: "computerRelease", answer: null };
      const a = answer as Record<string, unknown>;
      if (typeof a.itemId !== "string" || !QUESTION_ID_PATTERN.test(a.itemId))
        throw new Error("invalid answers");
      return {
        type: "computerRelease",
        answer: {
          questionId: id(a.questionId, "question id"),
          itemId: a.itemId,
          option: count(a.option, MAX_PROTOCOL_OPTIONS - 1, "option"),
        },
      };
    }
    case "readMachine": {
      const nodes = command.nodes;
      if (!Array.isArray(nodes) || nodes.length > 8) throw new Error("invalid nodes");
      return {
        type: "readMachine",
        key: sessionKey(command.key),
        nodes: nodes.map((each) => id(each, "node")),
        probe: command.probe === true,
      };
    }
    case "changeSidebar":
      return {
        type: "changeSidebar",
        change: sidebarChange(command.change),
        base:
          command.base === null || command.base === undefined ? null : parseSidebar(command.base),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "readUsage": {
      const period = command.period;
      if (period !== "today" && period !== "week" && period !== "month")
        throw new Error("invalid period");
      const timeZone = validTimeZone(command.timeZone);
      if (!timeZone) throw new Error("invalid time zone");
      return {
        type: "readUsage",
        botId: command.botId === null ? null : botId(command.botId),
        period,
        timeZone,
        detail: flag(command.detail),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    }
    case "readUsageLimits":
      return { type: "readUsageLimits", stamp: gatewayStampOf(command.stamp) };
    case "readWorkCounts":
      return {
        type: "readWorkCounts",
        stamp: gatewayStampOf(command.stamp),
        since: count(command.since, Number.MAX_SAFE_INTEGER, "time"),
      };
    case "changeBudget":
      return { type: "changeBudget", change: budgetChange(command.change) };
    case "refreshUsage":
    case "listRoutines":
      return { type: command.type };
    case "searchMessages":
      return {
        type: "searchMessages",
        query: searchQuery(command.query),
        botId: command.botId === null ? null : botId(command.botId),
        ...(command.stamp === undefined ? {} : { stamp: phoneStampOf(command.stamp) }),
      };
    case "searchRoutines":
      return {
        type: "searchRoutines",
        query: searchQuery(command.query),
        offset: count(command.offset, 1_000_000, "offset"),
      };
    case "searchFiles":
      return {
        type: "searchFiles",
        query: searchQuery(command.query),
        botId: botId(command.botId),
        ...(command.search === undefined
          ? {}
          : { search: count(command.search, Number.MAX_SAFE_INTEGER, "search") }),
        ...(command.stamp === undefined ? {} : { stamp: phoneStampOf(command.stamp) }),
      };
    case "endFileSearches":
      return { type: "endFileSearches" };
    case "readPlacement":
      return {
        type: "readPlacement",
        botId: botId(command.botId),
        part: oneOf(command.part, PLACEMENT_PARTS, "part"),
      };
    case "readMachines":
      return { type: "readMachines" };
    case "setCommandMachine": {
      if (command.host !== "gateway" && command.host !== "node") throw new Error("invalid host");
      return {
        type: "setCommandMachine",
        botId: botId(command.botId),
        host: command.host,
        nodeId: command.host === "node" ? id(command.nodeId, "machine") : null,
        baseHash:
          command.baseHash === null || command.baseHash === undefined
            ? null
            : id(command.baseHash, "hash"),
      };
    }
    case "readBotCopy":
      return { type: "readBotCopy", botId: botId(command.botId) };
    case "readBotExport":
      return { type: "readBotExport", botId: botId(command.botId) };
    case "checkBotImport":
      return {
        type: "checkBotImport",
        model: nullable(command.model, (v) => shortText(v, MAX_SHOWN_NAME_CHARS, "model")),
        effort: nullable(command.effort, (v) => shortText(v, MAX_SHOWN_NAME_CHARS, "effort")),
      };
    case "importBot":
      return {
        type: "importBot",
        attachmentId: id(command.attachmentId, "attachment id"),
        stamp: readStampOf(command.stamp),
        name: shortText(command.name, MAX_SHOWN_NAME_CHARS, "name"),
        ...(command.withoutModel === undefined ? {} : { withoutModel: flag(command.withoutModel) }),
        job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job"),
      };
    case "duplicateBot": {
      if (!Array.isArray(command.copy) || command.copy.length > COPY_ITEMS.length)
        throw new Error("invalid copy");
      const copy = command.copy.map((each) => oneOf(each, COPY_ITEMS, "copy"));
      return {
        type: "duplicateBot",
        botId: botId(command.botId),
        stamp: readStampOf(command.stamp),
        name: shortText(command.name, MAX_SHOWN_NAME_CHARS, "name"),
        copy: [...new Set(copy)],
        ...(command.account === undefined
          ? {}
          : { account: nullable(command.account, (v) => id(v, "account")) }),
        job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job"),
      };
    }
    case "checkBotCopy":
      return { type: "checkBotCopy", plan: copyPlan(command.plan) };
    case "retryBotCopy":
      return { type: "retryBotCopy", plan: copyPlan(command.plan) };
    case "findBotCopy":
      return {
        type: "findBotCopy",
        name: shortText(command.name, MAX_SHOWN_NAME_CHARS, "name"),
        stamp: readStampOf(command.stamp),
      };
    case "readBotDelete":
      return { type: "readBotDelete", botId: botId(command.botId) };
    case "deleteBot":
      return {
        type: "deleteBot",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        deleteFiles: flag(command.deleteFiles),
        reviewed: deleteReview(command.reviewed),
        typed: shortText(command.typed, MAX_SHOWN_NAME_CHARS, "typed text"),
      };
    case "finishBotDelete":
      return {
        type: "finishBotDelete",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotWorkspace":
      return {
        type: "setBotWorkspace",
        botId: botId(command.botId),
        path: shortText(command.path, MAX_PATH_CHARS, "path"),
      };
    case "setMachineDefaults": {
      if (!DEFAULTS_CHOICES.includes(command.choice as DefaultsChoice))
        throw new Error("invalid choice");
      return {
        type: "setMachineDefaults",
        machineId: id(command.machineId, "machine"),
        choice: command.choice as DefaultsChoice,
        expectedHash:
          command.expectedHash === null || command.expectedHash === undefined
            ? null
            : id(command.expectedHash, "hash"),
      };
    }
    case "renameMachine":
      return {
        type: "renameMachine",
        nodeId: id(command.nodeId, "machine"),
        name: shortText(command.name, MAX_MACHINE_NAME_CHARS, "name"),
      };
    case "removeMachine":
      return {
        type: "removeMachine",
        nodeId: id(command.nodeId, "machine"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "renameDevice":
      return {
        type: "renameDevice",
        deviceId: id(command.deviceId, "device"),
        name: shortText(command.name, MAX_MACHINE_NAME_CHARS, "name"),
      };
    case "removeDevice":
      return {
        type: "removeDevice",
        deviceId: id(command.deviceId, "device"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readDeviceRequests":
      return { type: "readDeviceRequests" };
    case "makePhoneCode":
      return { type: "makePhoneCode", stamp: phoneStampOf(command.stamp) };
    case "removePhoneCodeDevice":
      return {
        type: "removePhoneCodeDevice",
        setupId: setupIdOf(command.setupId),
        deviceId: id(command.deviceId, "device"),
        stamp: phoneStampOf(command.stamp),
      };
    case "readPhoneCodeUse":
      return {
        type: "readPhoneCodeUse",
        setupId: setupIdOf(command.setupId),
        stamp: phoneStampOf(command.stamp),
      };
    case "takeDevicePrompt":
      return { type: "takeDevicePrompt", requestId: id(command.requestId, "request") };
    case "approveDevice": {
      if (!Array.isArray(command.scopes) || command.scopes.length > FULL_SCOPES.length)
        throw new Error("invalid scopes");
      return {
        type: "approveDevice",
        requestId: id(command.requestId, "request"),
        code: shortText(command.code, 16, "code"),
        scopes: command.scopes.map((scope) => oneOf(scope, FULL_SCOPES, "scope")),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "listedOn"),
        stamp: gatewayStampOf(command.stamp),
        ...plainOf(command),
      };
    }
    case "approveMoreAccess": {
      const listOf = <T extends string>(value: unknown, options: readonly T[], what: string) => {
        if (!Array.isArray(value) || value.length > options.length)
          throw new Error(`invalid ${what}`);
        return value.map((each) => oneOf(each, options, what));
      };
      const shown = record(command.shown, "request");
      const digest = shown.originDigest;
      if (digest !== null && (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)))
        throw new Error("invalid origin");
      return {
        type: "approveMoreAccess",
        requestId: id(command.requestId, "request"),
        shown: {
          deviceId: id(shown.deviceId, "device"),
          publicKey: id(shown.publicKey, "key"),
          roles: listOf(shown.roles, ["operator"] as const, "role"),
          scopes: listOf(shown.scopes, FULL_SCOPES, "scope"),
          originDigest: digest,
          holds: listOf(shown.holds, FULL_SCOPES, "scope"),
        },
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "listedOn"),
        stamp: gatewayStampOf(command.stamp),
        ...plainOf(command),
      };
    }
    case "refuseDevice":
      return {
        type: "refuseDevice",
        requestId: id(command.requestId, "request"),
        why: oneOf(command.why, ["not-mine", "none-match"] as const, "reason"),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "listedOn"),
        stamp: gatewayStampOf(command.stamp),
        ...plainOf(command),
      };
    default:
      throw new Error("unknown command");
  }
}

export type BridgePolicy = {
  /** Connection details for the development gateway, when the host has them. */
  devGateway?: { url: string; token: string | null } | null;
  /** Files viewers added for their next message. */
  attachments?: AttachmentStore;
  /**
   * The most JSON characters a command's answer may have on this host's
   * channel. A whole approval text longer than it is not given, and so not
   * recorded as read: that approval stays deny-only for the viewer.
   */
  maxResultChars?: number;
  /** Tasks one viewer may hold open: `MAX_VIEWER_OPEN_TASKS` unless the host sets fewer. */
  maxOpenTasks?: number;
  /** Setting up on the host's own computer, where the host offers it. */
  setup?: SetupHost;
};

/**
 * One viewer's side of the bridge: a renderer window or a browser tab. It
 * remembers which transcripts this viewer opened, so closing a task in one tab
 * never closes it for another, and `dispose()` releases everything the viewer
 * held when its window or socket goes away.
 */
export type BridgeSession = {
  apply<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>>;
  /** The tasks this viewer has open: what its snapshots carry. */
  openTasks(): ReadonlySet<string>;
  /** This viewer's pane in `state.computer.panes`, once it showed the Computer tab: the only one its snapshots carry. */
  computerViewer(): string | null;
  dispose(): void;
};

/** The refusal of a reread from a view that doesn't hold the task, so the view can open it instead. */
export const NOT_OPEN_IN_VIEW = "That task isn't open in this view.";
/** A gateway reads runs a routine at a time: every routine's runs together are the engine's. */
export const HISTORY_ON_ENGINE = "Run history across routines needs the Clawtrate engine.";

export function createBridgeSession(
  client: ClawtrateClient,
  policy: BridgePolicy = {},
): BridgeSession {
  return new ViewerSession(client, policy);
}

/**
 * A viewer's session. Everything it keeps is an own property, so the
 * retention registry (`owners.ts`) can name each collection and a test can
 * find any it does not name.
 */
class ViewerSession implements BridgeSession {
  /**
   * The tasks this viewer has open, at most `openLimit`, each with the owner of what this opening
   * asked for: closing the task withdraws what the gateway has not been asked yet (a Stop).
   */
  private readonly open = new Map<string, object>();
  /** Task creations under way: they count against this viewer's open tasks before the gateway is asked. */
  private creating = 0;
  private disposed = false;
  private inFlight = 0;
  /** Names this viewer to the client, so what it asked for is withdrawn when it goes away. */
  private readonly owner = {};
  /** This viewer's Computer pane, named the first time this viewer shows the Computer tab. */
  private viewerId: string | null = null;
  private readonly client: ClawtrateClient;
  private readonly policy: BridgePolicy;

  /** Tasks this viewer may hold open: the host's count, at most `MAX_VIEWER_OPEN_TASKS`. */
  private readonly openLimit: number;

  constructor(client: ClawtrateClient, policy: BridgePolicy) {
    this.client = client;
    this.policy = policy;
    this.openLimit = hostLimit(policy.maxOpenTasks, MAX_VIEWER_OPEN_TASKS, "maxOpenTasks");
  }

  private get viewer(): string {
    this.viewerId ??= this.client.computerViewer();
    return this.viewerId;
  }

  /** Task commands act only on tasks this viewer has open. */
  private mine(key: string): string {
    if (!this.open.has(key)) throw new Error("This task is not open in this view.");
    return key;
  }

  /**
   * File reads answer this viewer: its transfers are its own, sized to its channel. A read for
   * an open task's conversation answers that task's opening, so closing it withdraws the read.
   */
  private fileOptions(key?: string): { owner: object; maxChars?: number } {
    return {
      owner: (key !== undefined && this.open.get(key)) || this.owner,
      ...(this.policy.maxResultChars !== undefined ? { maxChars: this.policy.maxResultChars } : {}),
    };
  }

  /** Who holds a transfer: the opening of the task it was read for, or this viewer. */
  private holder(id: string): object {
    return (
      [...this.open.values()].find((opening) => this.client.holdsFile(id, opening)) ?? this.owner
    );
  }

  private checkRoom(): void {
    if (this.open.size + this.creating >= this.openLimit) {
      throw new Error(`A view can hold ${this.openLimit} tasks open at once.`);
    }
  }

  /** A task this viewer asked to create, or to create again, is one of its open tasks from the start. */
  private async created(make: () => Promise<string>): Promise<{ key: string }> {
    this.checkRoom();
    this.creating += 1;
    let key: string;
    try {
      key = await make();
    } finally {
      this.creating -= 1;
    }
    // The client already counts this viewer's interest in the new task.
    if (this.disposed || this.open.has(key)) this.client.closeSession(key);
    else this.open.set(key, {});
    return { key };
  }

  /** A full list this view can receive: models after the bound are left out, `total` kept. */
  private fitList(list: ModelList): ModelList {
    const max = this.policy.maxResultChars;
    if (max === undefined || list.status !== "ready") return list;
    let models = list.models;
    while (models.length > 0 && JSON.stringify({ ...list, models }).length > max)
      models = models.slice(0, Math.floor(models.length * 0.9));
    return { ...list, models };
  }

  /** Export's read as this view can receive it: a file past the bound is offered unshown. */
  private exportResult(read: BotExportRead): BotExportRead {
    const max = this.policy.maxResultChars;
    if (max === undefined || JSON.stringify(read).length <= max) return read;
    const files = { ...read.files };
    for (const name of Object.keys(files) as Array<keyof typeof files>) {
      const file = files[name];
      if (file.state === "present") files[name] = { state: "unshown", lines: file.lines };
      if (JSON.stringify({ ...read, files }).length <= max) break;
    }
    return { ...read, files };
  }

  private routineResult(
    result: BotRoutines | RoutineRuns | RoutineHistory | CalendarRuns | RunConversation,
  ) {
    const max = this.policy.maxResultChars;
    if (max !== undefined && JSON.stringify(result).length > max)
      throw new RangeError("The gateway returned more routine data than this view can receive.");
    return result;
  }

  private async run(command: BridgeCommand): Promise<unknown> {
    const { client, policy, owner } = this;
    if (this.disposed) {
      if (command.type === "setBotPicture")
        throw new PictureSaveRefused("this viewer has disconnected");
      throw new Error("this viewer has disconnected");
    }
    switch (command.type) {
      case "connect":
        return client.connect({ url: command.url, token: command.token ?? null });
      case "connectDevGateway":
        if (!policy.devGateway) {
          throw new Error("No development gateway is configured on this host.");
        }
        return client.connect(policy.devGateway);
      case "disconnect":
        return client.disconnect(command.gatewayUrl);
      case "nameGateway":
        return client.nameGateway(command.gatewayUrl, command.name);
      case "setupLook":
      case "setupCancel":
      case "setupConnect":
      case "setupStart":
      case "setupReset":
      case "setupInstall": {
        const setup = policy.setup;
        if (!setup) throw new Error("This host doesn't set up OpenClaw on its computer.");
        if (command.type === "setupLook") return setup.look();
        if (command.type === "setupConnect") return setup.connect();
        if (command.type === "setupInstall") return setup.install(command.action);
        if (command.type === "setupStart") return setup.start();
        if (command.type === "setupCancel") return setup.cancel();
        return setup.reset();
      }
      case "setupInstalled":
      case "setupRemove":
      case "setupCloseRemoval": {
        const setup = policy.setup;
        if (!setup?.installed || !setup.remove || !setup.closeRemoval)
          throw new Error("This host doesn't remove OpenClaw from its computer.");
        if (command.type === "setupInstalled") return setup.installed();
        if (command.type === "setupRemove") return setup.remove(command.keepData);
        return setup.closeRemoval();
      }
      case "setupReadCode":
      case "setupConnectCode":
      case "setupCancelCode": {
        const setup = policy.setup;
        if (!setup?.readCode || !setup.connectCode || !setup.cancelCode)
          throw new Error("This host doesn't take setup codes.");
        if (command.type === "setupReadCode") return setup.readCode(command.text);
        if (command.type === "setupConnectCode") return setup.connectCode(command.readId);
        return setup.cancelCode();
      }
      case "suspend":
        return client.suspend(command.stamp);
      case "retry":
        return client.retryNow(command.stamp);
      case "helpCheck":
        return client.checkHelp(command.subject);
      case "helpReadAgain":
        return client.readHelpAgain();
      case "helpRepair":
        return client.repairHelp();
      case "helpClose":
        return client.closeHelp();
      case "openSession":
        if (!this.open.has(command.key)) {
          this.checkRoom();
          client.openSession(command.key);
          this.open.set(command.key, {});
        }
        return;
      case "closeSession": {
        const opening = this.open.get(command.key);
        if (!opening) return;
        this.open.delete(command.key);
        client.withdraw(opening);
        // This viewer's Computer pane on that task is left first: control is given back, the view ends.
        if (this.viewerId && client.state.computer?.panes[this.viewerId]?.key === command.key)
          client.computerLeave(this.viewerId);
        client.closeSession(command.key);
        return;
      }
      case "reloadSession":
        if (!this.open.has(command.key)) throw new Error(NOT_OPEN_IN_VIEW);
        return client.reloadSession(command.key, command.failed);
      case "loadEarlier":
        if (!this.open.has(command.key)) throw new Error(NOT_OPEN_IN_VIEW);
        return client.loadEarlier(command.key);
      case "keepPlace":
        return;
      case "requestAccess":
        return client.requestAccess(command.tier ?? "interactive", false, command.stamp);
      case "requestFullControl":
        return client.requestFullControl(command);
      case "dismissFullControl":
        return client.dismissFullControl(command);
      case "refreshRoutines":
        return client.refreshRoutines();
      case "readBotRoutines":
        return this.routineResult(await client.readBotRoutines(command.botId));
      case "readRoutineRuns":
        return this.routineResult(await client.readRoutineRuns(command.id, command.offset));
      case "readCalendarRuns":
        return this.routineResult(await client.readCalendarRuns(command.from, command.to));
      case "readRoutineHistory":
        throw new Error(HISTORY_ON_ENGINE);
      case "readRunConversation":
        return this.routineResult(
          await client.readRunConversation(command.id, {
            runId: command.runId,
            runAt: command.runAt,
            sessionKey: command.sessionKey,
          }),
        );
      case "createRoutine":
        return client.createRoutine(command.input, command.key, owner, command.stamp);
      case "readRoutineCreate":
      case "createBriefRoutine":
      case "updateBriefRoutine":
        // Only the engine keeps briefs.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "checkRoutineCreate":
        return client.checkRoutineCreate(command.key, command.input, command.stamp);
      case "checkRoutineUpdate":
        return client.checkRoutineUpdate(command.id, command, command.stamp);
      case "readRoutine":
        return client.readRoutine(command.id, command.stamp);
      case "updateRoutine":
        return client.updateRoutine(
          command.id,
          command.original,
          command.edit,
          command.expected,
          owner,
          command.stamp,
        );
      case "setRoutineEnabled":
        return client.setRoutineEnabled(
          command.id,
          command.enabled,
          owner,
          command.listedOn,
          command.stamp,
        );
      case "runRoutineNow":
        return client.runRoutineNow(command.id, owner, command.listedOn, command.stamp);
      case "removeRoutine":
        if (command.ifChange !== undefined) return { status: "not-sent", reason: "changed" };
        return client.removeRoutine(command.id, owner, command.listedOn, command.stamp);
      // A gateway deletes a routine at once: there is nothing to put back.
      case "restoreRoutine":
        return { status: "unsupported" } satisfies RoutineRestore;
      case "refreshAccounts":
        return client.refreshAccounts();
      // Only a host that can look on its own Mac answers this, before it gets here (#1657).
      case "checkClaudeCode":
        return { status: "unavailable", version: null, plan: null } satisfies ClaudeCodeCheck;
      // Only the desktop host makes or undoes this move, for a gateway on its own Mac.
      case "useClaudeCode":
      case "undoClaudeCode":
      case "createClaudeCodeBot":
      case "signInClaudeCode":
      case "setUpClaudeCode":
        throw new Error(CLAUDE_CODE_ELSEWHERE);
      // Only the desktop host on its engine works with another computer.
      case "otherComputerRead":
      case "otherComputerConnect":
      case "otherComputerUse":
      case "otherComputerForget":
      case "useBotHome":
      case "retryBotHome":
      case "otherComputerPhoneCode":
      case "phoneWifiCode":
      case "phoneWifiOn":
      case "phoneAddressCode":
      case "phoneRemove":
      case "sharingOff":
      case "machinesFound":
      case "machineAdd":
      case "machineConnectAgain":
      case "machineRemove":
      case "machineForget":
      case "machineUse":
      case "machinePhoneRemove":
      case "machineVerify":
      case "pairedDevices":
      case "pairedDeviceRename":
      case "pairedDeviceRemove":
        throw new Error(NO_OTHER_COMPUTER);
      case "cancelClaudeCodeSignIn":
        return;
      case "claudeCodeSetUp":
        return { phase: "none", available: false } satisfies ClaudeCodeSetUpState;
      case "claudeCodeMoves":
        return [];
      case "findAccounts":
        return client.findAccounts();
      case "installAgent":
      case "signInAgent":
      case "stopAgentSignIn":
      case "sendAgentSignInCode":
      case "checkEngineUpdate":
      case "updateEngine":
      case "dismissEngineUpdate":
      case "askAgent":
      case "readWorkCounts":
      case "stopAskingAgent":
      case "listAskableSubscriptions":
      case "importHomes":
      case "importPreview":
      case "importStart":
      case "importStop":
      case "importStarted":
      case "importSettle":
      case "importRelease":
      case "importResult":
      case "importUndo":
        // Only the engine sets its agents' programs up, asks them a question, brings bots over and
        // updates itself.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "loadModelCatalog":
        return this.fitList(await client.loadModelCatalog(command.provider));
      case "refreshModels":
        return client.refreshModels(command.provider, command.stamp);
      case "checkLock":
        return client.checkLock(command.botId);
      case "startSignIn":
        return client.startSignIn(command.methodId, command.botId, command.signInId);
      case "answerSignIn":
        return client.answerSignIn(command.value, command.setupToken);
      case "cancelSignIn":
        return client.cancelSignIn(command.signInId, command.setupToken);
      case "dismissSignIn":
        return client.dismissSignIn(command.signInId);
      case "recheckSignIn":
        return client.recheckSignIn();
      case "chooseSignInAccount":
        return client.chooseSignInAccount(command.profileId);
      case "saveApiKey":
        return client.saveApiKey(
          command.provider,
          command.key,
          command.botId,
          command.stamp,
          command.signInId,
        );
      case "setAccountLabel":
        return client.setAccountLabel(command.profileId, command.label);
      case "disconnectAccount":
        return client.disconnectAccount(command.profileId, command.stamp);
      case "setNewBotsStart":
      case "confirmAccountHome":
        // Only the engine keeps where new bots start, and its subscriptions' folders.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "createBot":
        return client.createBot(
          {
            name: command.name,
            avatar: command.avatar,
            account: command.account,
            provider: command.provider,
            model: command.model,
            effort: command.effort,
            ...(command.verifyAccountModel ? { verifyAccountModel: true } : {}),
            ...(command.job === undefined ? {} : { job: command.job }),
          },
          command.stamp,
        );
      case "sendSetupMessage":
        return client.sendSetupMessage(
          this.mine(command.key),
          command.text,
          command.stamp,
          command.id,
        );
      case "readBotJob":
        return client.readBotJob(command.botId);
      case "undoNewBot":
        return client.undoNewBot(command.run, command.stamp);
      case "dismissNewBot":
        return client.dismissNewBot(command.run);
      case "setBotJob":
        return client.setBotJob(command.botId, command.job, command.stamp, command.expected);
      case "dismissBotCreation":
        return client.dismissBotCreation(command.failedOnly);
      case "finishBot":
        return client.finishBot(command.botId, command.stamp, command.account);
      case "changeBotAccount":
        return client.changeBotAccount(
          command.botId,
          command.account,
          command.provider,
          command.model,
          command.effort,
          command.stamp,
        );
      case "setBotModel":
        return client.setBotModel(command.botId, command.model, command.effort, command.stamp);
      case "removeBotFallbacks":
        return client.removeBotFallbacks(command.botId, command.stamp);
      case "setModelDefaults":
        return client.setModelDefaults(
          command.values,
          command.restart,
          command.stamp,
          command.edit,
          command.changeId,
        );
      case "putBackModelDefaults":
        return client.putBackModelDefaults(command.stamp, command.changeId, command.restart);
      case "changeGatewaySetting":
        // Refused unless All OpenClaw settings offers the setting a control, by the very function
        // its rows were offered by and the schema read on this connection (`changeRefusal`), before
        // anything is written. The engine doesn't apply it: whoever calls the engine's
        // `changeGatewaySetting` another way applies `changeRefusal` first.
        {
          // Only a switch, a choice or a number is changed here: a value that is not `true`,
          // `false`, a plain text or a finite number is refused before anything is read; then one
          // the setting's listed kind doesn't take, and the engine checks it against the fresh
          // lookup's own list or bounds.
          const value: unknown = command.value;
          if (
            typeof value !== "boolean" &&
            typeof value !== "string" &&
            !(typeof value === "number" && Number.isFinite(value))
          )
            throw new Error(CANT_CHANGE_HERE);
          const refused = await client.gatewaySettingRefusal(
            command.path,
            command.stamp,
            command.value,
          );
          if (refused) throw new Error(refused);
        }
        return client.changeGatewaySetting(
          command.path,
          command.value,
          command.shown,
          command.stamp,
          command.label,
        );
      case "saveGatewaySettings":
        return client.saveGatewaySettings(command.stamp);
      case "searchGatewaySettings":
        return client.searchGatewaySettings(command.query, command.stamp);
      case "discardGatewaySettings":
        return client.discardGatewaySettings();
      case "settleGatewaySetting":
        return client.settleGatewaySetting(
          command.path,
          command.keep,
          command.since,
          command.value,
          command.stamp,
        );
      case "switchToClaudeCode":
        return client.switchToClaudeCode(command.botId, command.stamp, command.connectedAt);
      case "putBackModel":
        return client.putBackModel(command.botId, command.before, command.after, command.stamp);
      case "setBotEffort":
        return client.setBotEffort(
          command.botId,
          { provider: command.provider, model: command.model },
          command.effort,
          command.stamp,
        );
      case "setBotFastMode":
        return client.setBotFastMode(command.botId, command.on, command.stamp);
      case "viewMac":
      case "controlMac":
      case "inputMac":
      case "setBotComputer":
      case "setBotPermissions":
      case "setBotClosedTo":
      case "setBotUsesProfile":
      case "setBotRules":
      case "removeAllowedAction":
      case "listMemoryItems":
      case "readTurnContext":
      case "changeMemoryItem":
      case "undoForgottenMemory":
      case "readMemoryChange":
      case "undoMemoryChange":
      case "addMemoryItem":
      case "undoLearnedSkill":
      case "listBotSkills":
      case "readBotSkill":
      case "addBotSkill":
      case "listBotReferences":
      case "readBotReference":
      case "addBotReference":
      case "removeBotReference":
      case "saveBotSkill":
      case "removeBotSkill":
      case "restoreBotSkill":
        // Only the engine keeps these.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "allowBotModel":
        return client.allowBotModel(
          command.botId,
          { provider: command.provider, model: command.model },
          command.stamp,
        );
      case "undoModelAllowed":
        return client.undoModelAllowed({ botId: command.botId, id: command.id }, command.stamp);
      case "undoBotName":
        return client.undoBotName(command.botId, command.run, command.from, command.stamp);
      case "dismissBotName":
        return client.dismissBotName(command.botId, command.run, command.stamp);
      case "renameBot":
        return client.renameBot(command.botId, command.name, command.seen, command.stamp);
      case "setBotLabel":
        return client.setBotLabel(command.botId, command.label, command.seen, command.stamp);
      case "readBotInstructions":
        return client.readBotInstructions(command.botId, command.stamp);
      case "writeBotInstruction":
        return client.writeBotInstruction(
          command.botId,
          command.name,
          command.content,
          command.expectedHash,
          command.stamp,
        );
      case "startOpenClawUpdate":
        return client.startOpenClawUpdate(command.stamp);
      case "dismissOpenClawUpdate":
        return client.dismissOpenClawUpdate();
      case "checkOpenClawUpdate":
        return client.checkOpenClawUpdate();
      case "releaseOpenClawUpdateHold":
        return client.releaseOpenClawUpdateHold();
      case "setBotPicture":
        return client.setBotPicture(
          command.botId,
          command.avatar,
          command.expected,
          command.stamp,
          command.read,
        );
      case "readBotPicture":
        return client.readBotPicture(command.botId, command.stamp);
      case "undoSkillChange":
        return client.undoSkillChange(command.agentId, command.reviewId, command.stamp, owner);
      case "refreshCheckIns":
        return client.refreshCheckIns(command.botId);
      case "saveCheckIn":
        return client.saveCheckIn(
          command.saveId,
          command.botId,
          {
            stamp: command.stamp,
            every: command.every,
            prompt: command.prompt,
            was: command.was,
            kept: command.kept,
          },
          owner,
        );
      case "dismissCheckInSave":
        return client.dismissCheckInSave(command.saveId);
      case "sendMessage": {
        if (command.quotes?.length)
          throw new Error("This connection cannot send quotes from replies.");
        const key = this.mine(command.key);
        if (command.attachmentIds.length > 0 && !policy.attachments) {
          throw new Error("This host does not take files.");
        }
        // The files leave the store as the message takes them, so they are never counted twice;
        // a refused message puts them back.
        const taken = policy.attachments?.take(command.attachmentIds) ?? {
          attachments: [],
          restore: () => {},
        };
        try {
          const messageId = client.sendMessage(key, command.text, {
            mode: command.mode,
            attachments: taken.attachments,
            ...(command.replyToId ? { replyToId: command.replyToId } : {}),
          });
          return { messageId };
        } catch (error) {
          taken.restore();
          throw error;
        }
      }
      case "answerLateQuestion":
        return {
          messageId: await client.answerLateQuestion(
            this.mine(command.key),
            { sessionId: command.sessionId, runId: command.runId, toolCallId: command.toolCallId },
            command.choice,
            command.stamp,
          ),
        };
      case "retryMessage":
        return client.retryMessage(this.mine(command.key), command.messageId);
      case "deleteMessage":
        return client.deleteMessage(this.mine(command.key), command.messageId);
      case "cancelQueued":
        return client.cancelQueued(this.mine(command.key), command.messageId);
      case "sendQueuedNow":
        return client.sendQueuedNow(this.mine(command.key), command.messageId);
      case "sendAgain":
        return { messageId: client.sendAgain(this.mine(command.key), command.messageId) };
      case "unlinkThread":
        // Only the engine keeps a sent link apart from the message's words.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "startCall":
      case "endCall":
      case "sendSpoken":
      case "heard":
      case "callFeedback":
        // Only the engine keeps calls.
        throw Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });
      case "changeNotRunComputerUse":
        return client.changeNotRunComputerUse(
          this.mine(command.key),
          command.runId,
          command.restore,
          command.stamp,
          this.open.get(command.key),
          command.turnOn === true,
        );
      case "retryNotRun":
        client.retryNotRun(this.mine(command.key), command.runId, command.stamp);
        return;
      case "dismissNotRun":
        return client.dismissNotRun(this.mine(command.key), command.runId);
      case "takeBackMessage": {
        const key = this.mine(command.key);
        if (!policy.attachments) {
          const back = client.takeBack(key, command.messageId);
          if (back.attachments.length > 0) throw new Error("This host does not take files.");
          return { text: back.text, attachments: [] };
        }
        // All or nothing: the whole batch is checked, bytes and count, before the message
        // is taken back; when it cannot fit, the message stays exactly as it was.
        const files = client.peekTakeBack(key, command.messageId).attachments;
        if (!policy.attachments.fits(files)) throw new Error(TAKE_BACK_NO_ROOM);
        const back = client.takeBack(key, command.messageId);
        return { text: back.text, attachments: policy.attachments.restore(back.attachments) };
      }
      case "createTask":
        // Until the gateway is asked, a viewer that goes away takes its request with it.
        return this.created(() =>
          client.createTask(command.botId, command.text, {
            ...(command.label ? { label: command.label } : {}),
            owner,
          }),
        );
      case "stopRun":
        return client.stopRun(this.mine(command.key), command.runId, { owner });
      case "setTurnLimit":
        return client.setTurnLimit(command.minutes);
      case "readBotGuides":
        return client.readBotGuides();
      case "setShowChannelChats":
        return client.setShowChannelChats(command.on);
      case "setShowOtherToolSessions":
        return client.setShowOtherToolSessions(command.on);
      case "setShowGatewayBot":
        return client.setShowGatewayBot(command.on);
      case "linkTasks":
        // Other tasks than the open one: what the sidebar lists is what this viewer may link.
        return client.linkTasks(command.keys);
      case "readComposerMenu":
        // "@" lists the gateway's bots and routines, for a new task too; "/" an open task's.
        return client.readComposerMenu(
          command.key === null ? null : this.mine(command.key),
          command.trigger,
          command.query,
        );
      case "attachLibrarySkill":
        return client.attachLibrarySkill(this.mine(command.key), command.skillId, command.revision);
      case "detachLibrarySkill":
        return client.detachLibrarySkill(this.mine(command.key), command.skillId);
      case "setReaction":
        return client.setReaction(
          this.mine(command.key),
          command.messageId,
          command.emoji,
          command.remove,
          { owner },
        );
      // A stamped answer is the task's opening's: leaving the chat ends one that hasn't gone.
      case "answerQuestion":
        return client.answerQuestion(this.mine(command.key), command.questionId, command.answers, {
          owner: command.stamp ? (this.open.get(command.key) ?? owner) : owner,
          ...(command.stamp ? { stamp: command.stamp } : {}),
        });
      case "dismissQuestion":
        return client.dismissQuestion(this.mine(command.key), command.questionId, {
          owner: command.stamp ? (this.open.get(command.key) ?? owner) : owner,
          ...(command.stamp ? { stamp: command.stamp } : {}),
          ...(command.skip ? { skip: true } : {}),
        });
      case "resolveApproval":
        return client.resolveApproval(
          this.mine(command.key),
          command.approvalId,
          command.decision,
          {
            expiresInDays: command.expiresInDays,
            owner,
            shownDigest: command.shownDigest ?? null,
          },
        );
      case "readApprovalText":
        return client.readApprovalText(this.mine(command.key), command.approvalId, {
          owner,
          ...(policy.maxResultChars !== undefined ? { maxChars: policy.maxResultChars } : {}),
        });
      case "checkApproval":
        return client.checkApproval(this.mine(command.key), command.approvalId);
      case "readHistoryItem":
        return client.readHistoryItem(this.mine(command.key), command.itemId, command.priority);
      case "retryCreation":
        return this.created(() => client.retryCreation(command.creationId, { owner }));
      case "dismissCreation":
        return client.dismissCreation(command.creationId);
      case "readStepRaw":
        return client.readStepRaw(this.mine(command.key), command.stepId);
      case "readRunRaw":
        return client.readRunRaw(this.mine(command.key), command.runId);
      case "releaseAttachments":
        // What a removed chip reserved is free again at once, not when it would expire.
        this.policy.attachments?.release(command.attachmentIds);
        return;
      case "listTaskFiles":
        return client.listTaskFiles(this.mine(command.key), this.fileOptions());
      case "listHandedFiles":
        return client.listHandedFiles(this.mine(command.key), this.fileOptions(), command.stamp);
      case "readTaskFile":
        return client.readTaskFile(this.mine(command.key), command.path, this.fileOptions());
      case "readCheckoutDiff":
        return client.readCheckoutDiff(this.mine(command.key), command.path, this.fileOptions());
      case "readChatPicture":
        return client.readChatPicture(
          this.mine(command.key),
          command.artifactId,
          this.fileOptions(command.key),
          command.stamp,
        );
      case "readChatFile":
        return client.readChatFile(
          this.mine(command.key),
          command.artifactId,
          this.fileOptions(command.key),
          command.stamp,
        );
      case "readSentPicture":
        return client.readSentPicture(
          this.mine(command.key),
          command.messageKey,
          command.index,
          this.fileOptions(command.key),
          command.stamp,
        );
      case "listMemory":
        return client.listMemory(command.botId);
      case "readMemory":
        return client.readMemory(command.botId, command.path);
      case "writeMemory":
        return client.writeMemory(
          command.botId,
          command.path,
          command.stamp,
          command.expectedHash,
          command.content,
        );
      case "listWorkspace":
        return client.listWorkspace(
          command.botId,
          command.path,
          command.offset,
          this.fileOptions(),
        );
      case "readWorkspaceFile":
        return client.readWorkspaceFile(
          command.botId,
          command.path,
          command.size,
          command.key === null ? null : this.mine(command.key),
          this.fileOptions(),
        );
      case "readFileChunk":
        return client.readFileChunk(command.id, command.index, this.holder(command.id));
      case "releaseFile":
        return client.releaseFile(command.id, this.holder(command.id));
      case "newTask":
        return { key: await client.newTask(command.botId, { label: command.label, owner }) };
      case "newMainTask":
        return { key: await client.newMainTask(command.botId, { owner }) };
      case "listTaskModels":
        return client.listTaskModels(command.task, command.stamp);
      case "setTaskModel":
        return client.setTaskModel(
          command.task,
          command.stamp,
          command.patch,
          owner,
          ...(command.connectedAt === undefined ? [] : [{ connectedAt: command.connectedAt }]),
        );
      case "renameTask":
        return client.renameTask(command.key, command.label, { owner, stamp: command.stamp });
      case "regenerateTaskName":
        return client.regenerateTaskName(command.key, command.sessionId, {
          owner,
          stamp: command.stamp,
        });
      case "pinTask":
        return client.pinTask(command.key, command.pinned, { owner, stamp: command.stamp });
      case "markTask":
        return client.markTask(
          command.key,
          command.unread,
          command.opened ? { owner, opened: true } : { owner, stamp: command.stamp },
        );
      case "archiveTask":
        return client.archiveTask(command.key, { stop: command.stop, owner, stamp: command.stamp });
      case "restoreTask":
        return client.restoreTask(command.key, {
          owner,
          ...(command.stamp === undefined ? {} : { stamp: command.stamp }),
        });
      case "deleteTask":
        return client.deleteTask(command.key, { owner, stamp: command.stamp });
      case "listArchived":
        return client.listArchived(command.botId);
      case "changeSidebar":
        return client.changeSidebar(command.change, command.base, {
          owner,
          ...(command.stamp === undefined ? {} : { stamp: command.stamp }),
        });
      case "computerShow":
        client.computerShow(this.viewer, this.mine(command.key));
        return { viewer: this.viewer };
      case "computerLeave":
        return client.computerLeave(this.viewer);
      case "computerTabs":
        return client.computerTabs(this.viewer);
      case "computerChoose":
        return client.computerChoose(this.viewer, command.targetId);
      case "computerWatch":
        return client.computerWatch(this.viewer);
      case "computerStopWatching":
        return client.computerStopWatching(this.viewer);
      case "computerFrame":
        return client.computerFrame(this.viewer, command.n, command.after);
      case "computerTake":
        return client.computerTake(this.viewer);
      case "computerCancelTake":
        return client.computerCancelTake(this.viewer);
      case "computerInput":
        return { sent: client.computerInput(this.viewer, command.input) };
      case "computerRelease":
        return client.computerRelease(this.viewer, command.answer);
      case "computerCheck":
        return client.computerCheck(this.viewer);
      case "computerStopTask": {
        // Only the task of this viewer's pane, while this viewer has that task open.
        const key = this.viewerId ? client.state.computer?.panes[this.viewerId]?.key : undefined;
        if (key) this.mine(key);
        // Asked for this opening of the task: closing it withdraws a Stop not yet sent.
        return client.computerStopTask(this.viewer, {
          owner: (key && this.open.get(key)) || owner,
        });
      }
      case "desktopRetry":
        return client.desktopRetry(this.viewer);
      case "desktopSetUp":
        return client.desktopSetUp(this.viewer);
      case "desktopSignIn":
        return client.desktopSignIn(this.viewer, {
          username: command.username,
          password: command.password,
        });
      case "desktopControl":
        return client.desktopControl(this.viewer, command.control);
      case "desktopRead":
        return client.desktopRead(this.viewer, command.n);
      case "desktopWrite":
        return client.desktopWrite(this.viewer, command.n, command.data);
      case "readMachine":
        return client.readMachine(this.mine(command.key), command.nodes, command.probe);
      case "readUsage":
        return client.readUsage(
          {
            botId: command.botId,
            period: command.period,
            timeZone: command.timeZone,
            detail: command.detail,
          },
          command.stamp,
        );
      case "readUsageLimits":
        return client.readUsageLimits(command.stamp);
      case "changeBudget":
        return client.changeBudget(command.change, { owner });
      case "refreshUsage":
        return client.refreshUsage();
      case "listRoutines":
        return client.listRoutines();
      case "searchMessages":
        return client.searchMessages(command.query, command.botId);
      case "searchRoutines":
        return client.searchRoutines(command.query, command.offset);
      case "searchFiles":
        return client.searchFiles(command.query, command.botId);
      // The gateway reads each search at once: none waits to be dropped.
      case "endFileSearches":
        return;
      case "readPlacement":
        return client.readPlacement(command.botId, command.part);
      case "readMachines":
        return client.readMachines();
      case "setCommandMachine":
        // A machine without its id is refused, never read as the gateway's machine.
        if (command.host === "node" && !command.nodeId) throw new Error("invalid machine");
        return client.setCommandMachine(
          command.botId,
          command.host === "node" && command.nodeId
            ? { host: "node", nodeId: command.nodeId }
            : { host: "gateway" },
          command.baseHash,
        );
      case "setBotWorkspace":
        return client.setBotWorkspace(command.botId, command.path);
      case "readBotCopy":
        return client.readBotCopy(command.botId);
      case "readBotExport":
        return this.exportResult(await client.readBotExport(command.botId));
      case "checkBotImport":
        return client.checkBotImport(command.model, command.effort);
      case "importBot": {
        // The file the viewer attached leaves the store: the host reads it again, in its order.
        const bytes = (() => {
          try {
            const taken = policy.attachments?.take([command.attachmentId]).attachments[0];
            return taken ? fromBase64(taken.content) : null;
          } catch {
            return null;
          }
        })();
        if (!bytes)
          return {
            kind: "not-sent",
            message: "The file is no longer here; choose it again. Nothing was made.",
          };
        return client.importBot(
          bytes,
          {
            stamp: command.stamp,
            name: command.name,
            ...(command.withoutModel === true ? { withoutModel: true } : {}),
            job: command.job,
          },
          { owner },
        );
      }
      case "duplicateBot":
        return client.duplicateBot(
          {
            botId: command.botId,
            stamp: command.stamp,
            name: command.name,
            copy: command.copy,
            ...(command.account === undefined ? {} : { account: command.account }),
            job: command.job,
          },
          { owner },
        );
      case "checkBotCopy":
        return client.checkBotCopy(command.plan);
      case "retryBotCopy":
        return client.retryBotCopy(command.plan, { owner });
      case "findBotCopy":
        return client.findBotCopy(command.name, command.stamp);
      case "readBotDelete":
        return client.readBotDelete(command.botId);
      case "deleteBot":
        return client.deleteBot(
          {
            botId: command.botId,
            stamp: command.stamp,
            deleteFiles: command.deleteFiles,
            reviewed: command.reviewed,
            typed: command.typed,
          },
          { owner },
        );
      case "finishBotDelete":
        return client.finishBotDelete({ botId: command.botId, stamp: command.stamp });
      case "setMachineDefaults":
        return client.setMachineDefaults(command.machineId, command.choice, command.expectedHash, {
          owner,
        });
      case "renameMachine":
        return client.renameMachine(command.nodeId, command.name);
      case "removeMachine":
        return client.removeMachine(command.nodeId, command.stamp);
      case "renameDevice":
        return client.renameDevice(command.deviceId, command.name, { owner });
      case "removeDevice":
        return client.removeDevice(command.deviceId, command.stamp);
      case "readDeviceRequests":
        return client.readDeviceRequests();
      case "makePhoneCode": {
        // Only a host with its own native dialog makes a code, and only after that dialog; asked
        // of the host's own object, its receiver.
        const setup = policy.setup;
        if (!setup?.phoneCode) throw new Error(NO_PHONE_CODES);
        return setup.phoneCode(command.stamp);
      }
      // Following a code and removing its device are offered only where codes are made.
      case "readPhoneCodeUse":
        if (!policy.setup?.phoneCode) throw new Error(NO_PHONE_CODES);
        return client.readPhoneCodeUse(command.setupId, command.stamp);
      case "removePhoneCodeDevice":
        if (!policy.setup?.phoneCode) throw new Error(NO_PHONE_CODES);
        return client.removePhoneCodeDevice(command.setupId, command.deviceId, command.stamp);
      case "takeDevicePrompt":
        return { taken: client.takeDevicePrompt(command.requestId) };
      case "approveDevice":
        return plainly(
          command.plain,
          client.approveDevice(
            command.requestId,
            command.code,
            command.scopes,
            command.listedOn,
            command.stamp,
          ),
        );
      case "approveMoreAccess":
        return plainly(
          command.plain,
          client.approveMoreAccess(
            command.requestId,
            command.shown,
            command.listedOn,
            command.stamp,
          ),
        );
      case "refuseDevice":
        return plainly(
          command.plain,
          client.refuseDevice(command.requestId, command.why, command.listedOn, command.stamp),
        );
    }
  }

  apply<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> {
    // Giving back control closes the old observer before it waits for anything.
    if (command.type === "computerLeave" || (command.type === "desktopControl" && !command.control))
      return this.run(command) as Promise<BridgeResultFor<C>>;
    if (this.inFlight >= MAX_VIEWER_PENDING_COMMANDS) {
      const busy = "Too many requests are waiting; try again when they finish.";
      if (command.type === "setBotPicture") return Promise.reject(new PictureSaveRefused(busy));
      // A delete refused here never reached the host's client: its outcome says nothing was
      // sent, as the host's other refusals do, so the viewer doesn't take it for a lost answer.
      if (
        command.type === "deleteBot" ||
        command.type === "finishBotDelete" ||
        command.type === "duplicateBot" ||
        command.type === "importBot"
      )
        return Promise.resolve({
          kind: "not-sent",
          message: `${busy} Nothing was sent.`,
        } as BridgeResultFor<C>);
      return Promise.reject(new Error(busy));
    }
    this.inFlight += 1;
    return this.run(command).finally(() => {
      this.inFlight -= 1;
    }) as Promise<BridgeResultFor<C>>;
  }

  openTasks(): ReadonlySet<string> {
    return new Set(this.open.keys());
  }

  computerViewer(): string | null {
    return this.viewerId;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // What this viewer asked for and the gateway has not been asked yet goes with it, now.
    this.client.withdraw(this.owner);
    // Control is given back and the view ends, as on leaving the tab.
    const viewer = this.viewerId;
    if (viewer) this.client.computerDispose(viewer);
    for (const [key, opening] of this.open) {
      this.client.withdraw(opening);
      this.client.closeSession(key);
    }
    this.open.clear();
  }
}

/**
 * Coalesce rapid store updates into one snapshot per tick, so a burst of
 * streaming events does not flood IPC or the bridge socket.
 */
export function batchSnapshots(
  subscribe: (listener: (state: ClawtrateState) => void) => () => void,
  emit: (state: ClawtrateState) => void,
  delayMs = 16,
  /** A first usable view can go out immediately, including any changes already waiting. */
  immediate?: (state: ClawtrateState) => boolean,
): () => void {
  let pending: ClawtrateState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const latest = pending;
    pending = null;
    if (latest) emit(latest);
  };
  const unsubscribe = subscribe((state) => {
    pending = state;
    if (immediate?.(state)) {
      if (timer !== null) clearTimeout(timer);
      flush();
    } else timer ??= setTimeout(flush, delayMs);
  });
  return () => {
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
