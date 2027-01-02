// The contract between a host process (Electron main, the web preview host) and
// the renderer. The host owns the gateway connection; the renderer receives state
// snapshots and sends commands. Transport is IPC in Electron and a WebSocket on the web.

import { CHAT_SERVICES, type ChatServiceName } from "./chat-service.ts";
import type { PageWrite } from "./page-merge.ts";
import type { AppExportFile } from "./app-export.ts";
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
import { isGivenName, PLAIN_GIVEN_NAME } from "./bot-file.ts";
import {
  MAX_MEMORY_BYTES,
  type MemoryChange,
  type MemoryDocument,
  type MemoryItems,
  type MemoryItemSource,
  type MemoryCut,
  type MemoryList,
  type TurnContext,
  type MemoryScope,
  type RememberedEntry,
  type BotReferences,
  type ReferenceNow,
  type ReferenceOrigin,
} from "./memory.ts";
import type { TaskNameOutcome } from "./task-names.ts";
import type { AppSettingAnswer, AppSettingAsk, PageSetting } from "./app-settings.ts";
import type { DesktopUpdates, UpdateTrack } from "./desktop-updates.ts";
import type { ChatLinkDelivery } from "./chat-link.ts";
import type { LinkedThread } from "./thread-link.ts";
import type { DesktopNotifications } from "./notifications.ts";
import type { SpeechSource } from "./speech.ts";
import type { CallSpeechSource, VoiceSource } from "./call-speech.ts";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_PENDING_ATTACHMENTS,
  MAX_SWEPT_ATTACHMENTS,
  type AttachmentInfo,
  type AttachmentStore,
  type StoredAttachments,
  validateAttachmentMeta,
} from "./attachments.ts";
import { MAX_MESSAGE_CHARS } from "./send-size.ts";
import type { CheckoutDiff, FileRead, TaskFileList, WorkspacePage } from "./files.ts";
import type { ExchangePlace, ExchangeRead } from "./exchange.ts";
import type { HandedFileList } from "./handed-files.ts";
import type { ClaudeCodeSwitch } from "./found-accounts.ts";
import {
  MAX_REDUCED_PICTURE_BYTES,
  type ChatPictureRead,
  type SentPictureRead,
} from "./pictures.ts";
import { type CreatedBot } from "./accounts-engine.ts";
import type { ChatFileRead } from "./chat-files.ts";
import type {
  ClaudeCodeCheck,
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
  type FolderRemoval,
  type ModelList,
  type ModelRefresh,
} from "./accounts.ts";
import { allowRefProblem, withoutProfile } from "./model-allow.ts";
import {
  MAX_OTHER_COMPUTER_LINK_CHARS,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BackgroundEngineDrawn,
  type LetInWay,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  type OtherComputerRead,
} from "./other-computer.ts";
import {
  MAX_KEY_PRINT_CHARS,
  MAX_SSH_NAME_CHARS,
  type FoundMachine,
  type MachineResult,
} from "./ssh-machines.ts";
import {
  MAX_PHONE_ADDRESS_CHARS,
  type EngineKeyRenewal,
  type PhoneAddressCode,
  type PhoneRemoval,
  type PhoneTailscaleCode,
  type PhoneWifiCode,
  type SharingOff,
  type TailscaleLook,
  type TailscaleOff,
  type WifiOn,
} from "./phone-wifi.ts";
import {
  isDeviceName,
  isMarkCode,
  type DevicesStamp,
  type OwnMark,
  type OwnMarkCode,
  type OwnMarkEnd,
  type PairedDeviceChange,
  type PairedDevicesRead,
} from "./paired-devices.ts";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  type BotTeamPress,
  type BotTeamSettings,
  type TeamAskedRead,
  type TeamEntriesRead,
} from "./bot-teams.ts";
import {
  APP_ICONS,
  APP_NAME_MAX_CHARS,
  APP_TINTS,
  appOpsOf,
  pageValuesOf,
  type AppAccess,
  type AppActivity,
  type AppChangesRead,
  type AppDetail,
  type AppIcon,
  type AppOp,
  type AppExport,
  type AppRecordsPage,
  type AppSource,
  type AppTint,
  type AppWriteOutcome,
  type PageValues,
  type RemovedApp,
  MAX_APPS,
} from "./apps.ts";
import type {
  WorkCode,
  LocalWorkRequest,
  LocalWorkResult,
  WorkJoinResult,
  WorkMachineRemoval,
} from "./work-machines.ts";
import { MOVE_BOTS_MAX, type MoveAllow, type MoveStart } from "./move-bots.ts";
import type { ComputerAskAnswer } from "./computer-asks.ts";
import type { JoinAnswer } from "./joining.ts";
import {
  PERSON_ROLES,
  type CodeFor,
  type PeopleRead,
  type PersonChange,
  type PersonCode,
  type PersonRole,
  type UnclaimedRoutines,
} from "./people.ts";
import type { QuestionAnswer, RunRawRead, StepRead } from "./runs.ts";
import {
  MAX_SIDEBAR_BOTS,
  parseSidebar,
  sectionName,
  type SidebarChange,
  type SidebarPrefs,
} from "./sidebar.ts";
import {
  MAX_TASK_LABEL_CHARS,
  type ArchivedList,
  type ArchivedMany,
  type ArchivedPlace,
  type ArchivedTogether,
  type ArchiveResult,
} from "./task-actions.ts";
import {
  MAX_FILE_NAME_CHARS,
  MAX_FILES_READ_PER_RUN,
  MAX_ID_CHARS,
  MAX_MESSAGE_LINE_CHARS,
  MAX_NAME_CHARS,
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
  BotChange,
  BotChanger,
  BotClosedTo,
  BotRuns,
  BotWeek,
  WeekLimitAsked,
  WeekLimitRefused,
  AgentInstallEnd,
  AgentSignInStart,
  AllowedAction,
  ReadScope,
  EngineAgentKind,
  ReviewedStart,
  SignInAccount,
  ImportHome,
  ImportPreview,
  ImportResult,
  ClawtrateState,
  DeletedBots,
  RemovedBots,
  GatewayStamp,
  MacLevel,
  PhoneStamp,
  HelloStamp,
  ImportStamp,
  ReadStamp,
  TranscriptItem,
  GoogleAbility,
  GoogleActivity,
  GoogleCapability,
  GoogleGroup,
  GoogleRemoval,
  GoogleRemovalQuestion,
  GoogleSendActivity,
  GoogleSignIn,
  GoogleSignInAsk,
  GoogleSignInCancel,
  ServiceLinkChannel,
  ServiceWaitCard,
  ServiceWaitDecision,
  T3CodeLook,
} from "./types.ts";
import { GOOGLE_ABILITIES, GOOGLE_GROUPS, WEEK_TOKENS_MAX, WEEK_TOKENS_MIN } from "./types.ts";
import type { SetupOffer } from "./setup.ts";
import {
  BRIEF_READS,
  isRoutineRunGuard,
  MAX_DRAFT_KEY_CHARS,
  MAX_ROUTINE_FILES,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  type BotRoutines,
  type BriefDelivery,
  type BriefRead,
  type BriefRoutineEdit,
  type NewBriefRoutine,
  type ProposalPress,
  type CalendarRuns,
  type RoutineRuns,
  type RoutineHistory,
  type NewRoutine,
  type RoutineDetail,
  type RoutineFields,
  type RoutineFile,
  type RoutineFilesNamed,
  type RoutineRevision,
  type RoutineRemove,
  type RoutineKeep,
  type RoutineRestore,
  type RoutineRunNow,
  type RoutineSchedule,
  type RoutineSaveCheck,
  type RoutineWrite,
  type RunConversation,
  type RoutineTeamCheck,
  type UnreadRoutine,
} from "./routines.ts";
import {
  MAX_SEARCH_QUERY_CHARS,
  type FileSearch,
  type MessageSearch,
  type SearchedTo,
  type RoutineSearch,
} from "./search.ts";
import { MAX_MENU_QUERY_CHARS, type MenuAnswer } from "./composer-menus.ts";
import type { UsageBusy, UsageReport } from "./usage-engine.ts";
import {
  MAX_ROUTINE_NAME_CHARS,
  validTimeZone,
  type BudgetChange,
  type BudgetRoutine,
  type ProviderLimits,
  USAGE_RANGES,
  type UsageHistory,
  type UsageRange,
  type WorkCounts,
  type UsagePeriod,
} from "./usage.ts";
import { MAX_PATH_CHARS } from "./machines.ts";
import {
  MAX_SHARED_NAMES,
  MAX_SHOWN_NAME_CHARS,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BotDeleteReview,
  type BotRestoreOutcome,
} from "./bot-delete.ts";
import {
  COPY_ITEMS,
  COPY_ROWS,
  MAX_COPY_SETTING_CHARS,
  MAX_COPY_SHOWN_CHARS,
  type BotCopyOutcome,
  type BotMade,
  type GivenToBot,
  type ImportRunsOn,
  type BotCopySource,
  type CopyOrigin,
  type BotExportRead,
  type ImportModelCheck,
  type CopyItem,
  type CopyPlan,
  type CopyRow,
  type CopyRowStatus,
} from "./bot-copy.ts";

export type MacView = {
  /** Present only when the engine verified the same owner before and after capture. */
  turnId?: string;
  working: boolean;
  /**
   * Beside `working`: the bot takes a picture of that Mac now, or just did. Absent while it does
   * anything else, and from an engine that doesn't say.
   */
  looks?: true;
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
/** `runId` for a view opened from the chat: its control ends with that run. */
type MacTarget = { key: string; view: string; runId?: string };

/** A retry the connected engine cannot hold to the plan and computer shown. */
export const UPDATE_TO_TRY_AGAIN = "Update the engine to try this again.";

/** Where a retry may run. Null means the engine's own computer. */
export type RetryTarget = { subscription: string; worksOn: string | null };

/**
 * What a bot's program kept of "Always allow" in the bot's folder: the texts as its settings file
 * has them. `more`: a repository above the folder may hold others.
 */
export interface KeptRules {
  rules: string[];
  hash: string;
  more?: true;
}

export type BridgeCommand =
  | { type: "connect"; url: string; token?: string | null }
  /** Forget the gateway at this address, the one the viewer shows; refused if another is selected. */
  | { type: "disconnect"; gatewayUrl: string }
  /** A name for this gateway on this device; empty removes it. Never sent to the gateway. */
  | { type: "nameGateway"; gatewayUrl: string; name: string }
  /**
   * Bots on another computer (`other-computer.ts`), answered by the desktop host on its engine:
   * read a pasted setup link, connect with it, go back to this computer's bots or to the other's,
   * forget the other, and make a phone's code there (`retry`: on a machine reached over SSH, keep
   * its engine running first, which makes its Tailscale entry).
   */
  | { type: "otherComputerRead"; text: string }
  // `homeId`: the listed computer whose page the code was pasted on, connected again where it is.
  | { type: "otherComputerConnect"; text: string; by?: string; homeId?: string }
  /**
   * Ends the wait for a yes of the setup under way (`MachineState.setup`), of either kind: whether
   * there was one, once that setup is over.
   */
  | { type: "otherComputerCancel" }
  | { type: "otherComputerUse"; computer: "this" | "other" }
  | { type: "otherComputerForget"; homeId?: string }
  /** Try secure storage again for a computer paired by code, without connecting again. */
  | { type: "otherComputerSave"; homeId: string }
  /**
   * A name of the person's own for the computer `homeId`, by SSH or setup code, kept on this one
   * only; null gives it its own name back.
   */
  | { type: "otherComputerRename"; homeId: string; name: string | null }
  | { type: "useBotHome"; homeId: string }
  | { type: "retryBotHome"; homeId: string }
  | { type: "otherComputerPhoneCode"; retry?: boolean }
  /** On a Mac: opens System Settings where the person lets this app use the local network. */
  | { type: "otherComputerLocalNetwork" }
  /**
   * The engine that runs in the background on this Mac (`connection.backgroundEngine`), answered by
   * the desktop host alone, each for the person's press: look at it now; connect to it again
   * (`sharing`: the button said it turns its sharing on); open Clawtrate without it; and remove it
   * from this app while the app is open on it; and, only for the one in its usual folder, start it
   * where it stopped, and update it, which goes on after the answer (`BackgroundEngine.update`).
   * `backgroundEngineLoginItems` opens the page of System Settings where macOS lists what may run in
   * the background. `drawn`: what the screen showed when it was pressed.
   * `backgroundEngineCheck` is a screen's own look as it opens, which only tells what it finds, and
   * `backgroundEngineCancel` ends its wait for a yes (`BackgroundEngine.join`), and answers as
   * `otherComputerCancel` does.
   */
  | { type: "backgroundEngineCheck" }
  | { type: "backgroundEngineCancel" }
  | { type: "backgroundEngineLook" }
  | { type: "backgroundEngineConnect"; drawn: BackgroundEngineDrawn; sharing: boolean }
  | { type: "backgroundEngineWithout"; drawn: BackgroundEngineDrawn }
  | { type: "backgroundEngineRemove"; drawn: BackgroundEngineDrawn }
  | { type: "backgroundEngineStart"; drawn: BackgroundEngineDrawn }
  | { type: "backgroundEngineUpdate"; drawn: BackgroundEngineDrawn }
  | { type: "backgroundEngineLoginItems" }
  | { type: "backgroundEngineLetIn"; drawn: BackgroundEngineDrawn; way: LetInWay }
  | { type: "backgroundEngineNewKey"; drawn: BackgroundEngineDrawn }
  /** Goes back to the version before; `to`: the one the button named, null for none. */
  | { type: "backgroundEngineBack"; drawn: BackgroundEngineDrawn; to: string | null }
  | { type: "backgroundEngineSharingOff"; drawn: BackgroundEngineDrawn }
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
  /** A new key for this computer's own engine, where the one devices check is gone or can't be read. */
  | { type: "engineKeyRenew" }
  /**
   * With Tailscale, on this computer's own engine, the one whose id the window shows
   * (`connection.gatewayId`): turn its entry in Tailscale on and make a code for the address it
   * serves, or turn that entry off. Each is refused for any other engine.
   */
  | { type: "phoneTailscaleCode"; engineId: string }
  | { type: "phoneTailscaleOff"; engineId: string }
  /**
   * The same engine made to look at Tailscale as the Sharing card or the phone's sheet opens, unless
   * it just did. It turns nothing on or off; what it saw comes in the state.
   */
  | { type: "phoneTailscaleLook"; engineId: string }
  /**
   * Bots on a machine reached over SSH (`ssh-machines.ts`), answered by the desktop host on its
   * engine: list the person's machines, add one by its SSH name (its progress is in
   * `connection.machine`), connect it again, remove Clawtrate from it, only forget it here
   * (Clawtrate and its bots stay there), go to its bots or back to this computer's, remove the
   * phone that joined it with a code made there, and open the page of the Tailscale check its try
   * waits on (`MachineState.check`) in the browser.
   */
  | { type: "machinesFound" }
  // `by`: the window that pressed a setup, so another window can say one runs.
  // `trust`: the key a new computer showed (`shownKeyOf`), once the person said yes to it.
  | { type: "machineAdd"; name: string; by?: string; trust?: string }
  // `homeId`: the machine's own, among several; without it, the one in use.
  // `cancel`: ends the one under way for it instead, such as one that waits on Tailscale's check.
  // `newKey`: first has its engine make a new key, where the one devices check is gone or can't be
  // read. That one answers once it is over: `done`, or `no-new-key` where there is still none.
  | {
      type: "machineConnectAgain";
      by?: string;
      homeId?: string;
      cancel?: true;
      trust?: string;
      newKey?: true;
    }
  | { type: "machineRemove"; homeId?: string }
  | { type: "machineForget"; homeId?: string }
  | { type: "machineUse"; computer: "this" | "machine"; homeId?: string }
  | { type: "machinePhoneRemove"; deviceId: string }
  // A first Add has no home yet. Match its SSH name and the check the window showed.
  | { type: "machineVerify"; key: number; target: string; homeId?: never }
  | { type: "machineVerify"; key: number; homeId: string; target?: never }
  // The engine's own update, run on that machine over SSH: for one too old to be asked
  // (`updateEngine`). It goes on as `engineUpdate` shows it. `stops`: the person was told which bots
  // at work it stops; without it, it starts only while none is at work.
  | { type: "machineUpdateEngine"; homeId: string; stops?: true }
  /**
   * The devices let in to the engine in use (`paired-devices.ts`), answered by the desktop host on
   * that engine: read the list, then rename or remove one device of it, or say whether it is the
   * owner's own, carrying where the list was read.
   */
  | { type: "pairedDevices" }
  | { type: "pairedDeviceRename"; stamp: DevicesStamp; deviceId: string; name: string }
  | { type: "pairedDeviceRemove"; stamp: DevicesStamp; deviceId: string }
  // `code`: what that device shows, for `mine: true`, which the engine takes only with it.
  | {
      type: "pairedDeviceMark";
      stamp: DevicesStamp;
      deviceId: string;
      mine: boolean;
      code?: string;
    }
  /**
   * This device's own mark on the engine in use: read it, make a code to be marked with, wait for
   * how that code's request ended, open this Mac's Terminal with its line, or take the mark back.
   * The Terminal is asked for by the computer's id: the host has the line, and takes none.
   */
  | { type: "ownMark" }
  | { type: "ownMarkCode" }
  | { type: "ownMarkEnd"; id: string }
  | { type: "ownMarkTerminal"; homeId: string }
  | { type: "ownMarkDrop" }
  /** The notice of a device marked as the owner's own was said (`deviceMarked`, `markedAlready`). */
  | { type: "dismissDeviceMarked"; id: string }
  /** The notice of a computer whose engine is another one now was said (`newEngine`). */
  | { type: "dismissNewEngine"; id: string }
  /**
   * The notice of another device that joined as this person was closed (`deviceJoined`), and Remove on
   * it, once confirmed: on the engine that told of it, which need not be the one in use. The host answers Remove on
   * the same terms as the paired devices.
   */
  | { type: "dismissDeviceJoined"; id: string }
  | { type: "removeDeviceJoined"; id: string }
  /**
   * The computers that run the engine in use's bots (`work-machines.ts`): make a code for another
   * to join, or remove one.
   */
  | { type: "workCode" }
  | { type: "workMachineRemove"; machineId: string }
  /**
   * Moving this computer's bots to the engine it joined (`move-bots.ts`): on this computer's
   * engine, move these; on the engine they go to, let a computer that joined it, one of
   * `workMachines`, bring at most `bots` of its own.
   */
  | { type: "moveBots"; botIds: string[] }
  | { type: "moveAllow"; machineId: string; bots: number; linkId?: string }
  /** A yes or a no to a device waiting to join the engine in use (`ClawtrateState.joining`). */
  | { type: "answerJoin"; requestId: string; yes: boolean }
  /**
   * The people of the engine in use (`people.ts`): read them, make a code for one (answered by the
   * desktop host, as a code lets a device in), take a code back, change what someone may do, remove
   * them, say how others see the owner, and read and take the routines that are nobody's.
   */
  | { type: "listPeople" }
  /** `instead`: the open code this one takes the place of. */
  | { type: "personCode"; person: CodeFor; instead?: string }
  | { type: "cancelPersonCode"; codeId: string }
  | { type: "setPersonRole"; personId: string; role: PersonRole }
  | { type: "removePerson"; personId: string }
  | { type: "setOwnerName"; name: string }
  | { type: "listUnclaimedRoutines" }
  | { type: "claimRoutine"; routineId: string; mark: string }
  /** A yes or a no to a change to the computers a bot elsewhere asks for (`computerAsks`). */
  | { type: "answerComputerAsk"; askId: string; yes: boolean }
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
   * task the view has open, which the desktop app keeps as a machine's open chat. Nobody reads a
   * task held only so: a reply there is left unread until a view opens it as its own (#4268).
   * `spare`: held only while there is room, until it is opened again without it: with no room left
   * for another task, this one is closed first.
   */
  | { type: "openSession"; key: string; preview?: true; spare?: true }
  /** `preview`: the hold a preview opened, for a host that counts both. */
  | { type: "closeSession"; key: string; preview?: true }
  /**
   * Read a task this viewer holds again, as the retry of a failed history read.
   * With `failed`, the host reads only if the task is still in `error` with that error.
   */
  | { type: "reloadSession"; key: string; failed?: string }
  /**
   * Read the page before what an open task shows: its reader reached the top (#1670). With `way`,
   * also once no more fits, and what is farthest from there is let go (`Transcript.gapBefore`):
   * `up`, above all that is shown; `down`, below the older part; `newest`, above the newest one.
   */
  | { type: "loadEarlier"; key: string; way?: "up" | "down" | "newest" }
  /**
   * Where the reader is in an open task, on another machine's engine: the message at the reading
   * line and how far its top is from it, or null at the end. The desktop app keeps it with the
   * task's kept view (`ConnectionState.saved`); every other host takes it and does nothing.
   */
  | { type: "keepPlace"; key: string; item: string | null; offset: number }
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
      /**
       * On an engine, from a composer that keeps files with its draft: those of `attachmentIds` the
       * engine holds, by its ids, and what each is. With it, none included, a refusal says what
       * became of the files (`refusedFiles`).
       */
      engineFiles?: AttachmentInfo[];
      /** The gateway's id of the message this one replies to (F-067). */
      replyToId?: string;
      quotes?: ReplyQuote[];
      app?: string;
      /**
       * The id its command goes under, chosen by the caller: its row in the outbox has it while it
       * goes, and the row or message that takes its place keeps it as `idempotencyKey`. On the
       * engine only.
       */
      sendId?: string;
      /**
       * The page keeps its words on the disk until this is answered, and asks what became of it at its
       * next start: cut off by the app's own end, it isn't answered (`sends-going.ts`).
       */
      kept?: true;
      /**
       * The keys of the tasks the composer's chips link. A host that lets a message's bot read
       * what it links reads them here, never from the text; a gateway ignores them.
       */
      linkKeys?: string[];
      /**
       * On an engine that offers it (`ConnectionState.handTo`), the id of another bot this message
       * goes straight to, from this task, instead of to the task's own bot. Only words and links.
       */
      handTo?: string;
      /**
       * Sent once though its bot has used its tokens for the week (`refusedWeekLimit`), as each
       * command below that has it: a send of its own, never the refused one's `sendId` again.
       */
      pastWeekLimit?: true;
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
  // Direct paired sessions are already bound to one computer. A window must supply its stamp.
  | { type: "setTurnLimit"; minutes: number; stamp?: HelloStamp; seen?: number }
  /** Whether the bots of an engine that was copied from another computer work there (`engineCopied`). */
  | { type: "answerCopied"; here: boolean; stamp: HelloStamp }
  /**
   * What the engine says of T3 Code on its computer, for its row under Connections: whether it is
   * there, and why this connection may not turn it on or off for the bots.
   */
  | { type: "lookT3Code"; stamp: HelloStamp }
  /** Turns T3 Code on or off for every bot of the engine, its owner alone. One press, one write. */
  | { type: "setT3Code"; on: boolean; stamp: HelloStamp }
  /**
   * Undo a background skill review's change, the gateway's own way, on the gateway `stamp` names
   * (OpenClaw 2026.11.10, admin): the bot and the review a skill note's mark names.
   */
  | { type: "undoSkillChange"; agentId: string; reviewId: string; stamp: GatewayStamp }
  /** "Show external channel chats": list chats from Discord, Telegram and other channels, or not. */
  | { type: "setShowChannelChats"; on: boolean }
  /** "Show the gateway's own bot": list the gateway's default bot beside the others, or not. */
  | { type: "setShowGatewayBot"; on: boolean }
  /**
   * What the composer's "/" or "@" menu lists for a task: read now, kept nowhere (F-071, F-070).
   * `key` null is a new task not made yet, which only "@" lists for: what "/" lists is the task's.
   */
  | { type: "readComposerMenu"; key: string | null; trigger: "/" | "@"; query?: string }
  /**
   * The links of these tasks for a message or a copy (`linkTasks`): only those the sidebar lists on
   * the connected gateway, their titles without the credential the client uses there.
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
  /**
   * On the engine: a waiting message that asks where to go (`OutgoingMessage.meantFor`), sent with
   * what its bot runs on now. `account` and `worksOn` are what the person was shown, and nothing goes
   * once the bot is on another; `worksOn` is left out where the engine names no computers.
   */
  | {
      type: "sendQueuedWith";
      key: string;
      messageId: string;
      account: string;
      worksOn?: string | null;
    }
  /**
   * Take a held or queued message back to edit it: its words and files, files held again under new
   * ids. On the engine, `look` only says what it would give back, and `editId` is the id it is
   * taken out under, for `findSent` when the answer is lost (`unsureSend`).
   */
  | {
      type: "takeBackMessage";
      key: string;
      messageId: string;
      replyQuotes?: true;
      look?: true;
      editId?: string;
      /** From the rail, for the last waiting message even if the task isn't open. */
      settling?: GatewayStamp;
    }
  /**
   * On the engine: what became of the message sent to this task as `sendId`, also by an app that has
   * ended since. Once it is "not-sent" it can't arrive any more. With `edit`, `sendId` is the
   * `editId` that message was to be taken back under: it is by now ("taken-back"), or it stays in
   * its chat and can't be taken out under that id any more ("sent").
   */
  | { type: "findSent"; key: string; sendId: string; edit?: string }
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
  | { type: "sendSpoken"; key: string; callId: string; text: string; pastWeekLimit?: true }
  /**
   * How much of a bot's reply spoken on the call the person heard before its playback was cut: a
   * place in its text, in UTF-16 units.
   */
  | { type: "heard"; key: string; callId: string; messageId: string; upTo: number }
  /** Good call or Bad call, or null to take it back. */
  | { type: "callFeedback"; key: string; callId: string; feedback: "good" | "bad" | null }
  /** Send a held message's words and files again as a new message (Try again on a failed turn). */
  | {
      type: "sendAgain";
      withoutApp?: string;
      key: string;
      messageId: string;
      pastWeekLimit?: true;
      /** Only while its bot works as this failed run did: on its plan, on its computer. */
      asRun?: string;
      retryOn?: RetryTarget;
    }
  /** On the engine, that of a run its plan's limit stopped, once the limit resets; or no longer. */
  | { type: "sendAtReset"; key: string; runId: string; cancel?: true }
  | {
      type: "retryNotRun" | "dismissNotRun";
      withoutApp?: string;
      key: string;
      runId: string;
      stamp?: GatewayStamp;
      pastWeekLimit?: true;
      /** As `sendAgain`'s. */
      asRun?: string;
      retryOn?: RetryTarget;
    }
  | {
      type: "changeNotRunComputerUse";
      key: string;
      runId: string;
      restore: boolean;
      stamp: GatewayStamp;
      /** "Turn it back on": a new write of `true` when the card has no Put back. */
      turnOn?: boolean;
    }
  /**
   * A new task under a bot with its first message. The viewer then has it open; with `aside`, it
   * runs on its own, open here only if the viewer opens it, which it may before this is answered.
   */
  | {
      type: "createTask";
      botId: string;
      text: string;
      label: string | null;
      aside?: true;
      /** As for `sendMessage`. */
      kept?: true;
      linkKeys?: string[];
      pastWeekLimit?: true;
    }
  | { type: "stopRun"; key: string; runId: string }
  /**
   * Each answer is text as typed, or a shown option named by its original place (`{option}`).
   * `stamp` is where the card was shown: with it, nothing goes to another gateway, and an earlier
   * answer whose outcome wasn't read back is read first.
   */
  | {
      type: "answerQuestion";
      key: string;
      questionId: string;
      answers: Record<string, QuestionAnswer[]>;
      /** For the run that waits alone: it starts no other if that one is over by then. */
      liveOnly?: true;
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
   * `allow-always`. `allow-run` is for this Mac's card alone. An approval whose text was cut is allowed only with the
   * `shownDigest` `readApprovalText` returned with its whole text.
   */
  | {
      type: "resolveApproval";
      /** A standing read echoes the file or folder actually shown on the card. */
      readScope?: ReadScope;
      key: string;
      approvalId: string;
      /** Sent only by the Mac consent card that explains the installation. */
      installClawtrate?: true;
      decision: "allow-run" | "allow-once" | "allow-always" | "deny";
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
   * hold it yet. Two runs of a task can give a step the same id: `runId` names
   * the run it is read of, and without one the task's first such step is read.
   */
  | { type: "readStepRaw"; key: string; stepId: string; runId?: string }
  | { type: "readRunRaw"; key: string; runId: string }
  /** Files the viewer attached and then removed from its draft: the host lets them go. */
  | { type: "releaseAttachments"; attachmentIds: string[] }
  /** Files the viewer attached and still shows: the host keeps them, and answers those it lost. */
  | { type: "keepAttachments"; attachmentIds: string[] }
  /**
   * The host writes these files to its disk too, so they are there after a restart, and answers
   * which are on it by then (`StoredAttachments`). Only the desktop app's own window has a place for
   * them.
   */
  | { type: "storeAttachments"; attachmentIds: string[] }
  /** As a page starts: all the files a draft or a kept message names. Others go from the disk. */
  | { type: "sweepAttachments"; attachmentIds: string[] }
  /** Ask again, with its own key, for a task creation the gateway refused, or whose outcome is unknown (it may create a second task). */
  | { type: "retryCreation"; creationId: string }
  /** Forget a task creation that failed, settled or cannot be established. */
  | { type: "dismissCreation"; creationId: string }
  /** A task's files and its folder, read now. */
  | { type: "listTaskFiles"; key: string }
  /**
   * The files the bot handed over in the task, as the gateway lists them (`HandedFileList`). With
   * `named`, only those a quote names `title` (`quoteTitle`), of messages before the message
   * `before`, however many files the task has (#4223): refused when they can't all be read. Beside
   * one of those, also those sent since, before the message `until` (#5262).
   */
  | {
      type: "listHandedFiles";
      /** One page after this message ordinal, null for the newest page. */
      after?: number | null;
      key: string;
      stamp: GatewayStamp;
      named?: { title: string; before: string; until?: string };
    }
  /**
   * The messages between the open task's bot and `botId` that this task started, a page at a time:
   * the newest, or the ones before the place an answer named (`ExchangeRead.earlier`). With
   * `startedKey`, only the message that started that task of `botId`'s, and its reply.
   */
  | {
      type: "readExchange";
      key: string;
      botId: string;
      stamp: GatewayStamp;
      before?: ExchangePlace;
      startedKey?: string;
    }
  /**
   * What the bots asked from `key`, a bot team's open chat, said and asked for there, each from its
   * own task, paged as `readExchange` is. With `startedKey`, only that task's.
   */
  | {
      type: "readTeamEntries";
      key: string;
      stamp: GatewayStamp;
      before?: ExchangePlace;
      startedKey?: string;
    }
  /** Where each bot asked from that chat stands. */
  | { type: "readTeamAsked"; key: string; stamp: GatewayStamp }
  /** One of a task's files, by the path its list gave, from the reader its place allows. */
  | { type: "readTaskFile"; key: string; path: string }
  | { type: "listMemory"; botId: string }
  /** On the engine: the bot's memory items in every scope, the person's profile among them. */
  | { type: "listMemoryItems"; botId: string }
  | {
      type: "importMemoryNotes";
      botId: string;
      notes: { name: string; text: string }[];
      stamp: GatewayStamp;
    }
  | { type: "undoMemoryImport"; botId: string; undo: string; stamp: GatewayStamp }
  | {
      type: "shareMemoryItem";
      botId: string;
      id: string;
      revision: string;
      entryId: string;
      teamId: string;
      stamp: GatewayStamp;
    }
  | { type: "unshareMemoryItem"; entryId: string; teamId: string; stamp: GatewayStamp }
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
  /**
   * On the engine: one memory item as its file holds it, for an edit to start from (#6382), of a bot
   * or, for null, of the person's profile alone. `revision` is the one it was listed with.
   */
  | {
      type: "readMemoryItemSource";
      botId: string | null;
      id: string;
      revision: string;
      /** The item's lasting id, which the engine holds it to (#6687); missing from an older one. */
      entryId?: string;
      stamp: GatewayStamp;
    }
  /** On the engine: that source changed, only while its file is as it was listed. */
  | {
      type: "editMemoryItemSource";
      botId: string | null;
      id: string;
      revision: string;
      /** The item's lasting id, which the engine holds it to (#6687); missing from an older one. */
      entryId?: string;
      text: string;
      stamp: GatewayStamp;
    }
  /** On the engine: one item removed, only while its file is as it was listed (#6390). */
  | {
      type: "removeMemoryItem";
      botId: string | null;
      id: string;
      revision: string;
      /** The item's lasting id, which the engine holds it to (#6687); missing from an older one. */
      entryId?: string;
      stamp: GatewayStamp;
    }
  /** On the engine: its Undo, with what the removal answered. Refused when the file changed since. */
  | {
      type: "putMemoryItemBack";
      botId: string | null;
      undo: string;
      text: string;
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
      /** Kept as the person typed it, line breaks and spacing too (#6451), or refused. */
      typed?: true;
      stamp: GatewayStamp;
    }
  /** On the engine: the person's profile alone, no bot named: refused where it isn't theirs. */
  | { type: "listProfileItems" }
  /** On the engine: one item of the person's profile changed, or removed for null. */
  | { type: "changeProfileItem"; id: string; text: string | null; stamp: GatewayStamp }
  /** On the engine: one item added to the person's profile; `typed` as for a bot's. */
  | { type: "addProfileItem"; text: string; typed?: true; stamp: GatewayStamp }
  /** On the engine: what the bot has of the references a person gave it (#3857). */
  | { type: "listBotReferences"; botId: string }
  /**
   * On the engine: how the files `names` the person gave the bot stand now, for the answers on
   * screen that read them (#3867). It reads no other file.
   */
  | { type: "checkBotReferences"; botId: string; names: string[]; source?: CopyOrigin }
  /** On the engine: the text of one file in the bot's `references/`, as it is now. */
  | { type: "readBotReference"; botId: string; source?: CopyOrigin; name: string }
  /** On the engine: a person's text file put in the bot's `references/` for it to use. */
  | { type: "addBotReference"; botId: string; name: string; text: string; stamp: GatewayStamp }
  /**
   * On the engine: a file taken out of the bot's `references/`; what it remembered stays. `listed`
   * is the file as the person saw it (`BotReferences`): one that isn't so any more stays.
   */
  | {
      type: "removeBotReference";
      botId: string;
      name: string;
      listed?: { addedAt: number; missing: boolean };
      stamp: GatewayStamp;
    }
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
  /**
   * On the engine: the tasks a routine's runs made that `archiveTasks` would archive now. An older
   * engine refuses.
   */
  | { type: "readOldRuns"; id: string }
  /**
   * On the engine: a routine held for its bot team's chat, as that team and chat are now. With
   * `next`, also one that is on whose next run would be held; `not-held` then says it won't be.
   */
  | { type: "readRoutineTeam"; id: string; next?: true }
  /**
   * On the engine: the routines whose last runs their person left unread, at least 5 over at least
   * 14 days, which only told them something. An older engine refuses.
   */
  | { type: "readUnreadRoutines" }
  /** On the engine: a page of every routine's runs, or one bot's, newest first, from `offset`. */
  | { type: "readRoutineHistory"; botId: string | null; offset: number }
  /** Every routine's runs, or one bot's, due from `from` to `to` (epoch ms), for the calendar. */
  | { type: "readCalendarRuns"; from: number; to: number; botId?: string }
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
  | {
      type: "readTeamRoutine";
      taskId: string;
      botId: string;
      teamId: string;
      teamRevision: number;
      stamp: GatewayStamp;
    }
  | {
      type: "createTeamRoutine";
      taskId: string;
      teamId: string;
      teamRevision: number;
      guard: string;
      input: NewRoutine;
      commandId: string;
      stamp: GatewayStamp;
      /** The same create once more: its first answer never came, and the engine settles its id. */
      again?: true;
    }
  // With reuseKey the editor gives each create its own command id and retries only that payload.
  | { type: "createRoutine"; input: NewRoutine; key: string; reuseKey?: true; stamp: GatewayStamp }
  /**
   * On an engine that keeps briefs (`ConnectionState.briefs`): make a brief routine, the engine's
   * `checkin.create` with its `purpose`, `reads` and `deliver`, and its `taskId` only on an engine
   * that takes one (`ConnectionState.briefRoutines`). Answered as a routine's write.
   */
  | {
      type: "createBriefRoutine";
      input: NewBriefRoutine;
      commandId?: string;
      /** Turned on from a proposal's card: what it showed, for its receipt. */
      proposal?: ProposalPress;
      stamp: GatewayStamp;
    }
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
      /** Saved from a proposal's card: what it showed, for its receipt. */
      proposal?: ProposalPress;
      stamp: GatewayStamp;
    }
  /**
   * After a create whose answer never came: the routine its draft made, found
   * by the draft's key, against `input`. Refused when any other gateway answers.
   */
  | {
      type: "checkRoutineCreate";
      key: string;
      reuseKey?: true;
      input: RoutineFields;
      stamp: GatewayStamp;
    }
  /**
   * The files of the chat `key` that a routine's instruction names, before it is saved; reads only.
   * `files`: the ids chosen for it so far, to be told if its bot can't run with one; `routineId`: the
   * routine they are for, when it is already made.
   */
  | {
      type: "readRoutineFiles";
      key: string;
      text: string;
      files?: string[];
      routineId?: string;
      stamp: GatewayStamp;
    }
  /** The files a person's message carried, as a new routine is given them. */
  | { type: "readMessageFiles"; key: string; messageId: string; stamp: GatewayStamp }
  /** A file the host holds, sent up for a routine: the save that names it keeps it. */
  | { type: "addRoutineFile"; key: string; attachmentId: string; stamp: GatewayStamp }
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
  | { type: "readRoutine"; id: string; stamp?: GatewayStamp; review?: never }
  /** Ask this engine for the exact instructions and their guard for Run now. */
  | { type: "readRoutine"; id: string; stamp: GatewayStamp; review: true }
  /** `original` is what the editor opened with; only what differs from it is written. */
  | {
      type: "updateRoutine";
      id: string;
      original: RoutineFields;
      edit: RoutineFields;
      expected: RoutineRevision;
      /** Only an edit whose preview warned about this specific skip may clear it. */
      clearSkipAt?: number;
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
  | {
      type: "setRoutineSkip";
      id: string;
      slot: number;
      skip: boolean;
      ifChange: string | null;
      listedOn: number;
      stamp: GatewayStamp;
    }
  /** On the engine: keep a routine on as it is, so its unread runs are counted anew. */
  | { type: "keepRoutine"; id: string; listedOn: number; stamp: GatewayStamp }
  | { type: "confirmRoutineTeam"; id: string; proof: string; listedOn: number; stamp: GatewayStamp }
  | {
      type: "runRoutineNow";
      id: string;
      /** A reviewed start must use the engine's separate guarded command. */
      runGuard?: string;
      listedOn: number;
      stamp: GatewayStamp;
      pastWeekLimit?: true;
    }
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
  | { type: "refreshAccounts"; named?: true; fresh?: true; subscription?: never; stamp?: never }
  /** Check just the named subscription on the engine where the person saw it. */
  | {
      type: "refreshAccounts";
      fresh: true;
      subscription: string;
      stamp: GatewayStamp;
      named?: never;
    }
  /** Ask the gateway's finder for model accounts on its computer: admin, once a connection. */
  | { type: "findAccounts" }
  /**
   * On the engine, an agent's program on its computer: install it with its maker's own installer,
   * or start or stop the program's own sign-in there. Only the phone's direct session installs or updates
   * without a stamp. The window parser always requires one.
   */
  | { type: "installAgent"; agent: EngineAgentKind; stamp?: HelloStamp }
  /** Its program there, too old for a bot, is updated where it is (`EngineAgent.canUpdate`). */
  | { type: "updateAgent"; agent: EngineAgentKind; stamp?: HelloStamp }
  /** Its bots may use OpenCode's free models: the person's choice, once told what that means. */
  | { type: "useFreeModels"; stamp?: GatewayStamp }
  /** Ask again for new bots on the computer this page showed. Existing bots stay as they were. */
  | { type: "resetFreeModels"; stamp: GatewayStamp }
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
   * and the device way's code, come in the answer alone, for the screen that asked. `profileId`:
   * the named subscription of `agent` to sign in, as its account; absent, the agent's own.
   * `account`: the kind of account chosen, for an agent whose row has `signInAccounts`.
   * `ref`: the screen's own reference, so leaving it can stop only its own start.
   * `attempt`: for one on the engine's own computer, a fresh UUID that becomes the sign-in's mark,
   * where the agent's row has `signingInId`, or a named one's account `ownSigningInId`. A stop with
   * one ends that sign-in or none.
   */
  | {
      type: "signInAgent";
      agent: EngineAgentKind;
      away?: true;
      profileId?: string;
      account?: SignInAccount;
      ref?: string;
      attempt?: string;
    }
  | {
      type: "stopAgentSignIn";
      agent: EngineAgentKind;
      away?: true;
      profileId?: string;
      ref?: string;
      attempt?: string;
    }
  /**
   * The code a sign-in's page showed, for that sign-in alone: kept nowhere. One on the engine's own
   * computer is named by its mark, `attempt`: without it, or once another runs, the engine refuses.
   */
  | {
      type: "sendAgentSignInCode";
      agent: EngineAgentKind;
      code: string;
      attempt?: string;
      profileId?: string;
    }
  /**
   * On the engine, one question asked of a subscription's own agent outside any bot or task, on
   * the model named, with the shape its answer must have when one is given; no task is made and
   * nothing is kept. One at a time on a connection: `stopAskingAgent` stops it. Which
   * subscriptions can answer one: `listAskableSubscriptions`.
   */
  | {
      type: "askAgent";
      /** A skill sample, with the id its page uses to cancel just this try. */
      sampleId?: string;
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
  | { type: "stopAskingAgent"; sampleId?: string }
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
      /** Sources shown as already here at the time of selection, to update only. */
      existing?: string[];
      /** One agent for all bots, or one per source, with what the person saw each would run on. */
      agent: EngineAgentKind | Record<string, EngineAgentKind | ReviewedStart>;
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
   * kept nowhere; the rows go into the accounts' `models`. On the engine, `account` is the
   * subscription the menu is for, whose own program is asked; with `machine`, the one the bot works
   * on (`WorkMachine.id`), that machine's programs are asked instead.
   */
  | {
      type: "refreshModels";
      provider: string;
      account?: string;
      machine?: string;
      stamp: GatewayStamp;
    }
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
  | { type: "setNewBotsStart"; profileId: string; stamp: HelloStamp }
  /** On the engine, the owner's own app: the account's moved or changed folder is still theirs. */
  | { type: "confirmAccountHome"; profileId: string; stamp: HelloStamp }
  /**
   * On the engine, from Settings › Providers: a named subscription of `agent`, in a new, empty
   * folder the engine makes for it. `stamp` is where the page was read.
   */
  | { type: "addSubscription"; agent: "claude" | "codex"; name: string; stamp: GatewayStamp }
  | { type: "previewBotFolder"; path: string; stamp: HelloStamp }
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
      instructions?: string;
      /** Whether it asks before changes; none is the engine's default, which asks. */
      permissions?: "full" | "ask";
      /** Where New bot was read (`GatewayStamp`); nothing is created anywhere else. */
      stamp: GatewayStamp;
      /**
       * On the engine, the Create's own id, the same for every try of it (#3734): a try after a
       * lost answer is answered with the bot the first one made, never a second bot.
       */
      commandId?: string;
      /** The card of a bot's suggestion New bot was opened from: the engine keeps a receipt on it. */
      proposal?: BotTeamPress;
      /** On the engine: what the person saw it would run on, which the engine holds it to. */
      reviewed?: ReviewedStart;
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
      /** As a message's (`sendMessage`): the page keeps its words on the disk until this is answered. */
      kept?: true;
      /**
       * Pressed again under the `id` it had, as nobody could say whether it arrived: the engine takes
       * it once. How this press ends says nothing of the one before.
       */
      again?: true;
      /** It asks the bot to set itself up, and is no first request: its run is told apart by it. */
      setup?: true;
      retryOn?: RetryTarget;
      pastWeekLimit?: true;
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
      /** The person's yes that the bot isn't held to asking first on this agent (`canAskFirst`). */
      withoutAsking?: string;
      /** As `createBot`'s. */
      reviewed?: ReviewedStart;
      stamp: GatewayStamp;
    }
  | {
      type: "setBotModel";
      botId: string;
      model: string;
      effort: string | null;
      shownEffort?: string | null;
      stamp: GatewayStamp;
    }
  /**
   * On the engine: the bot works on the machine `worksOn` (null: the engine's own computer), on the
   * account `account` signed in there, from its next message on. The engine refuses it when that machine
   * or sign-in is no longer there, and nothing changes.
   */
  | {
      type: "moveBot";
      botId: string;
      worksOn: string | null;
      account: string;
      /** As `changeBotAccount`'s. */
      withoutAsking?: string;
      stamp: GatewayStamp;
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
   * The Effort menu (#799): the bot's effort alone. `provider` and `model` name the model the menu
   * was drawn for; the host doesn't check it is still the bot's. `shownEffort` is the bot's own
   * effort the menu was drawn from (null for none): the engine refuses the choice when the bot's
   * effort is now neither that one nor the one chosen (#1707).
   */
  | {
      type: "setBotEffort";
      botId: string;
      provider: string;
      model: string;
      effort: string;
      shownEffort: string | null;
      stamp: GatewayStamp;
    }
  | { type: "setBotComputer"; botId: string; on: boolean; stamp: GatewayStamp }
  /** Ends the yes one task has to the engine's Mac; its bot's own switch stays as it is. */
  | { type: "endTaskMac"; key: string; stamp: GatewayStamp }
  /** What the bot may do on the engine's Mac (`Bot.macLevel`); refused by an engine without it. */
  | { type: "setBotMacLevel"; botId: string; level: MacLevel; stamp: GatewayStamp }
  /** On the engine: whether the person's profile goes into the bot's turns. */
  | { type: "setBotUsesProfile"; botId: string; on: boolean; stamp: GatewayStamp }
  /** The bot's fast mode switch: `agents.entries.<bot>.fastModeDefault` alone (`fast-mode.ts`). */
  | { type: "setBotFastMode"; botId: string; on: boolean; stamp: GatewayStamp }
  /**
   * On the engine: what it stops the bot from doing (tools denied by pattern, the only files it may
   * change), as a whole; null clears them. `seen` is what the screen showed when they were changed:
   * the change is worked out from it, so a rule another device changed since stays. Without it, from
   * the host's newest. `unask` goes off the tools it asks about first, in the same change: a tool
   * that is turned off isn't asked about.
   */
  | {
      type: "setBotRules";
      botId: string;
      rules: BotRulesChange | null;
      seen?: BotRulesChange | null;
      unask?: string[];
      stamp: GatewayStamp;
    }
  /** On the engine: adds to and takes off the tools the bot asks about before each use. */
  | {
      type: "setBotAskFirst";
      botId: string;
      add: string[];
      remove: string[];
      stamp: GatewayStamp;
    }
  /** Takes one action off the bot's list: it asks again next time. */
  | { type: "removeAllowedAction"; botId: string; action: AllowedAction; stamp: GatewayStamp }
  /**
   * On the engine: what the bot's program kept of "Always allow" in the bot's folder, from before
   * the bot's own list. Null where that can't be told; an engine from before refuses it.
   */
  | { type: "listKeptRules"; botId: string }
  /** On the engine: takes the `index`th of them out, held to the `hash` they were listed with. */
  | { type: "removeKeptRule"; botId: string; index: number; hash: string; stamp: GatewayStamp }
  /** On the engine: whether the bot asks before it changes anything, held to the screen's stamp. */
  /** `createdAt`: when the bot shown was made. Another made under its id since is left alone. */
  | {
      type: "setBotPermissions";
      botId: string;
      permissions: "full" | "ask";
      createdAt?: number;
      stamp: GatewayStamp;
    }
  /** On the engine: how many runs the bot may have in a day; null for no limit. */
  | { type: "setBotRunLimit"; botId: string; runsADay: number | null; stamp: GatewayStamp }
  /** On the engine: the bot's runs today, counted now. */
  | { type: "readBotRuns"; botId: string; stamp: GatewayStamp }
  /**
   * On the engine: how many tokens the bot may use in a week; null for no limit. `until`, to put back
   * a limit for one week only: the end it had. The engine refuses it once that has passed.
   */
  | {
      type: "setBotWeekLimit";
      botId: string;
      createdAt?: number;
      limit: WeekLimitAsked | null;
      until?: number;
      stamp: GatewayStamp;
    }
  /** On the engine: the bot's tokens this week, counted now. */
  | { type: "readBotWeek"; botId: string; stamp: GatewayStamp }
  /**
   * On the engine: which other bots may not message the bot; null opens it to every bot. `seen` is
   * what the screen showed, as `setBotRules` has it.
   */
  | {
      type: "setBotClosedTo";
      botId: string;
      closedTo: BotClosedTo | null;
      seen?: BotClosedTo | null;
      stamp: GatewayStamp;
    }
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
   * text archived. Refused once the skill changed again; `refusedUndoUnfinished` when it failed and
   * pressing it again may work.
   */
  | { type: "undoLearnedSkill"; botId: string; changeId: string; stamp: GatewayStamp }
  /**
   * On the engine: put back what a bot ran on before another bot's Clawtrate tool moved it, its
   * `runs-on-changed` line's `changeId`. Refused once the bot runs on something else
   * again, or any of it was chosen again.
   */
  | {
      type: "undoRunsOn";
      botId: string;
      changeId: string;
      /** As `changeBotAccount`'s. */
      withoutAsking?: string;
      stamp: GatewayStamp;
    }
  /**
   * On the engine: remove a named subscription a bot added with its Clawtrate tool, its
   * `subscription-added` line's `addId`, with its folder while still empty. Refused once it is
   * signed in, a bot is on it or one has run on it.
   */
  | { type: "undoSubscriptionAdd"; addId: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a change the bot made to its own job, instructions or Ask before changes,
   * its `bot-setting-changed` line's `changeId`: what was there before is put back. Refused once
   * the setting changed again; `refusedUndoUnfinished` when it failed and pressing it again may work.
   */
  | { type: "undoBotSetting"; botId: string; changeId: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a bot's own change to View only, its `mac-view-only` line's `changeId`: it
   * may control the Mac again, with the access it had then. Refused once the level changed again;
   * `refusedUndoUnfinished` when it failed and pressing it again may work.
   */
  | { type: "undoMacLevel"; botId: string; changeId: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a change the bot made to how hard it thinks, its fast mode or one of its
   * limits, its line's `changeId` (`run-setting-changed`, or an item's `limitLowered`): what was
   * there before is put back. Refused once the
   * setting changed again, even back to what this change set, or for an effort its model no
   * longer offers.
   */
  | { type: "undoRunSetting"; botId: string; changeId: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a bot's change to one of the person's settings, its line's
   * `settingChange.changeId`: what was there before is put back. Refused once the setting changed
   * again, whoever changed it.
   */
  | { type: "undoSetting"; changeId: string; stamp: GatewayStamp }
  /**
   * On the engine: undo a bot's own change to its routine, its `routine-changed` line's message
   * `messageId`. Refused once the routine changed again, or a removed one is no longer kept.
   */
  | { type: "undoRoutineChange"; messageId: string; stamp: GatewayStamp }
  /**
   * On the engine, to its owner: who last changed each part of what the bot goes by. Empty to
   * anyone else and with no team; an engine from before refuses it.
   */
  | { type: "readBotChanges"; botId: string }
  /** On the engine, to its owner: who else may change a bot. Empty or refused as that is. */
  | { type: "listBotChangers" }
  /** On the engine, to its owner: the bots others deleted. None to anyone else, or from before. */
  | { type: "listDeletedBots" }
  /** On the engine, to whoever may delete a bot: the deleted ones that can be put back. */
  | { type: "listRemovedBots" }
  /** The owner was told of these deleted bots, by their ids. */
  | { type: "deletedBotsSaid"; ids: number[] }
  /** On the engine: the bot's own skills, from its folder, and its agent's, as last reported. */
  | { type: "listBotSkills"; botId: string }
  /** On the engine: the names of the bot's skills it works without while it asks first. */
  | { type: "listUnusedSkills"; botId: string }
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
      /** The identity of the skill folder, when the engine supplied it. */
      made?: string;
      stamp: GatewayStamp;
    }
  /** On the engine: one of the bot's own skills archived; `restoreBotSkill` puts it back. */
  | {
      type: "removeBotSkill";
      botId: string;
      name: string;
      hash?: string;
      made?: string;
      stamp: GatewayStamp;
    }
  | { type: "restoreBotSkill"; botId: string; archived: string; stamp: GatewayStamp }
  /** On an engine with shared skills (`connection.library`): those, and each bot's own. */
  | { type: "listSharedSkills" }
  /** One shared skill's text, as its current version has it. */
  | { type: "readSharedSkill"; skillId: string }
  /** Every file of a skill, to show what differs (`connection.libraryOwn`). */
  | { type: "readSkillFiles"; of: SkillPlace }
  /**
   * Shares a skill and turns it on for `botIds`: one written here, or the bot `from`'s own, which
   * stays on for it. Refused (`own-skill`) when one of them has its own skill of that name, unless
   * `archiveOwn` says that goes to its bot's archive (`connection.libraryOwn`).
   */
  | {
      type: "shareSkill";
      name: string;
      from: { botId: string } | { description: string; text: string };
      botIds: string[];
      archiveOwn?: true;
      stamp: GatewayStamp;
    }
  /** A shared skill's description and instructions; refused once it changed since `versionId`. */
  | {
      type: "saveSharedSkill";
      skillId: string;
      versionId: string;
      description: string;
      text: string;
      stamp: GatewayStamp;
    }
  /**
   * Turns a shared skill on or off for one bot, refused as `shareSkill` is. On with `archiveOwn`
   * for a bot that changed its copy, it follows the shared one again.
   */
  | {
      type: "switchSharedSkill";
      skillId: string;
      botId: string;
      on: boolean;
      archiveOwn?: true;
      stamp: GatewayStamp;
    }
  /**
   * Makes the copy a bot changed for itself the shared skill, every file of it: refused once that
   * copy is no longer the one with `hash`, or the skill changed since `versionId`.
   */
  | {
      type: "shareBotsChange";
      skillId: string;
      versionId: string;
      botId: string;
      hash: string;
      stamp: GatewayStamp;
    }
  /**
   * Undoes a switch on with `archiveOwn` (`botId`), a `shareBotsChange` by the version it made
   * (`versionId`), or with neither a whole share of a bot's own skill.
   */
  | {
      type: "undoSharedSkill";
      skillId: string;
      what: { botId: string } | { versionId: string } | "share";
      stamp: GatewayStamp;
    }
  /** Takes a shared skill off every bot; `restoreSharedSkill` brings it back on for them. */
  | { type: "deleteSharedSkill"; skillId: string; versionId?: string; stamp: GatewayStamp }
  | { type: "restoreSharedSkill"; skillId: string; stamp: GatewayStamp }
  | { type: "dismissBotName"; botId: string; run: string; stamp: GatewayStamp }
  /**
   * On the engine: put back an item the bot forgot in its turn `turnId`, from its archive, where it
   * was and as whoever saved it. `itemId` is the call's work item. Older apps send only its title.
   * Refused once the item is back, or its entry is gone from the archive.
   */
  | {
      type: "undoForgottenMemory";
      botId: string;
      turnId: string;
      itemId?: string;
      text: string;
      stamp: GatewayStamp;
    }
  /**
   * On the engine: the item a bot replaced in its turn `turnId` (`replace_memory`) in the call of
   * work item `itemId`, `text` being what it replaced it with, or its start, as its row has it.
   */
  | { type: "readMemoryChange"; botId: string; turnId: string; itemId: string; text: string }
  /**
   * On the engine: the item a bot saved in its turn `turnId` (`remember`) in the call of work item
   * `itemId`, as it is now (#6687). Refused by an engine from before.
   */
  | { type: "readRememberedEntry"; botId: string; turnId: string; itemId: string }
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
  /**
   * The rail's task actions (`task-actions.ts`). They act on any task the rail
   * lists, open in this view or not, and each stays at `operator.write`.
   * `newTask` answers the new task's key; the viewer opens it as it opens any task.
   */
  | { type: "branchTask"; key: string; messageId: string }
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
  | { type: "renameTask"; key: string; label: string; seen?: string; stamp: GatewayStamp }
  /** "Regenerate name" (`task-names.ts`): what it did, as `TaskNameOutcome`. `stamp` as for archiving. */
  | { type: "regenerateTaskName"; key: string; sessionId: string; stamp: GatewayStamp }
  | { type: "dismissSuggestions"; key: string; messageId: string; stamp: GatewayStamp }
  | { type: "pinTask"; key: string; pinned: boolean; stamp: GatewayStamp }
  /**
   * Mark unread or read; `opened` is the read of opening a task, made only while the connection
   * writes. It carries the unread marker the viewer saw, omitted for an unmarked reply.
   * The person's mark has `stamp` as for archiving.
   */
  | {
      type: "markTask";
      key: string;
      unread: boolean;
      opened: true;
      unreadMarker?: number;
      readThrough?: number;
    }
  | { type: "markTask"; key: string; unread: boolean; opened: false; stamp: GatewayStamp }
  /**
   * Archive; `stop` stops an active run first ("Stop and archive"). `stamp` is where the rail
   * listed the task: a restored copy has the same keys, so nothing goes anywhere else.
   */
  | { type: "archiveTask"; key: string; stop: boolean; stamp: GatewayStamp }
  /** What the question before a settle or a delete says of the task. */
  | { type: "waitingToSettle"; key: string; stamp: GatewayStamp }
  /** Restore an archived task; with `stamp` (where the list was read), as for archiving. */
  | { type: "restoreTask"; key: string; stamp?: GatewayStamp }
  /**
   * On the engine: archive many tasks at once, but for those in which anything was said in the last
   * 30 days or is unread, open or waiting by then. `restoreTasks` with those it `archived` brings
   * back exactly them, but for any restored since, archived again or not.
   */
  | { type: "archiveTasks"; keys: string[]; stamp: GatewayStamp }
  | { type: "restoreTasks"; archived: ArchivedTogether[]; stamp: GatewayStamp }
  /** On an engine, as the question before a delete opens: how far in its record the person has seen. */
  | { type: "readTaskDelete"; key: string; stamp: GatewayStamp }
  /**
   * Delete a task and its transcript, stopping an active run first. `stamp` as for archiving.
   * `seen`: what `readTaskDelete` said. A message after it refuses the delete (`refusedNewMessages`).
   */
  | {
      type: "deleteTask";
      key: string;
      stamp: GatewayStamp;
      seen?: number;
      reviewedApps?: number;
      reviewedAppIds?: string[];
    }
  /** Of these drafts' chats, which no longer have a row on this engine? */
  | { type: "missingTasks"; keys: string[]; stamp: HelloStamp }
  /** A bot's archived tasks, read now, the newest first; with `after`, those archived before it. */
  | { type: "listArchived"; botId: string; after?: ArchivedPlace; stamp?: HelloStamp }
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
  /**
   * Stop computer use, as the menu bar of the engine's Mac does it, for the bot of this task. It
   * stops nothing once another bot has the Mac.
   */
  | { type: "stopMac"; key: string; stamp: GatewayStamp }
  /** `runId` for the chat's own picture: there is none once that run ends. */
  | {
      type: "viewMac";
      key: string;
      full: boolean;
      view?: string;
      runId?: string;
      stamp: HelloStamp;
    }
  | {
      type: "controlMac";
      take: boolean;
      remote?: MacTarget;
      chat?: { key: string; runId: string };
      stamp: HelloStamp;
    }
  | { type: "inputMac"; remote: MacTarget; frameId: string; input: MacInput; stamp: HelloStamp }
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
  /** On the engine, what runs used in each hour or day of `range` in `timeZone`; read now. */
  | { type: "readUsageHistory"; stamp: GatewayStamp; range: UsageRange; timeZone: string }
  /**
   * The owner sets a bot's abilities on a Google account to Allow (one) or Off (any), on the
   * engine's state at `reviewed`.
   */
  | {
      type: "setGoogleAccess";
      connectionId: string;
      botId: string;
      abilities: GoogleAbility[];
      mode: "off" | "allow";
      reviewed: number;
      stamp: HelloStamp;
    }
  /**
   * The owner sets whether one bot may ask to send email from one Google account: Off or Ask, on
   * the engine's state at `reviewed`. There is no Allow, and it names nothing else.
   */
  | {
      type: "setGoogleSend";
      connectionId: string;
      botId: string;
      mode: "off" | "ask";
      reviewed: number;
      stamp: HelloStamp;
    }
  /**
   * The owner takes away everything one bot has on one Google account, Ask included, on the
   * engine's state at `reviewed`. It names no ability: the engine takes what it holds, and answers
   * with the access that went. It closes the bot's waiting emails too, which the answer leaves out.
   */
  | {
      type: "removeGoogleAccess";
      connectionId: string;
      botId: string;
      reviewed: number;
      stamp: HelloStamp;
    }
  /**
   * A Google sign-in, answered by the desktop host alone, only for the app's own page and only on
   * this computer's own engine, the one `stamp` names: the browser opens on this computer, and its
   * return never reaches the window. One at a time: a press while one is under way is refused.
   */
  | { type: "googleSignIn"; stamp: HelloStamp; ask: GoogleSignInAsk }
  /** Ends the sign-in under way on the connection `stamp` names. */
  | { type: "googleSignInCancel"; stamp: HelloStamp }
  /**
   * Asks the engine the question to show before taking an account away, on its state at
   * `reviewed`, answered by the desktop host alone as the sign-in is. Asking again, another
   * connection or the page closing forgets the question before.
   */
  | {
      type: "googleRemovalAsk";
      stamp: HelloStamp;
      connectionId: string;
      action: "disconnect" | "forget";
      reviewed: number;
    }
  /** The person's answer to that question, once, from the page that asked it. */
  | { type: "googleRemovalAnswer"; id: string; yes: boolean }
  /**
   * An account's attempts since `since`, newest first, without its attempts to send email. With
   * null for the account, those on one that isn't connected.
   */
  | { type: "readGoogleActivity"; connectionId: string | null; since: number; stamp: HelloStamp }
  /** Each attempt to send email since `since`, with its outcome, newest first; the account as above. */
  | {
      type: "readGoogleSendActivity";
      connectionId: string | null;
      since: number;
      stamp: HelloStamp;
    }
  /**
   * An Owner starts linking a bot to Slack or Discord: the service opens in the browser. One at a
   * time: what comes back is read from `serviceLinks.linking`.
   */
  | { type: "startServiceLink"; service: ChatServiceName; stamp: HelloStamp }
  /**
   * Starts linking a channel, for the person's own conversation in Slack or Discord (`linkId`): the
   * engine waits for them to mention the app in it, or to use its command there. Where the channel
   * service can't do that yet, the service opens in the browser, as `startServiceLink` opens it.
   */
  | { type: "linkServiceChannel"; linkId: string; stamp: HelloStamp }
  /**
   * Ends the linking under way that the person sees, by its `linkingId`. Nothing is linked and
   * nothing else changes. One that is being made goes on.
   */
  | { type: "cancelServiceLink"; linkingId: string; stamp: HelloStamp }
  /**
   * Links the bot to the place the service verified for `request`, as the person saw it at
   * `reviewed`. `replaces`: the person's own link that still stands in that place, which this one
   * takes over from; null where none does, also after one that ended. `instead`: their yes that the
   * bot on another of their computers stops answering there (`elsewhere`).
   */
  | {
      type: "confirmServiceLink";
      request: string;
      placeId: string;
      botId: string;
      replaces: string | null;
      instead?: true;
      reviewed: number;
      stamp: HelloStamp;
    }
  /** The person who made a link moves it to another bot, after confirming the move. */
  | {
      type: "changeServiceLinkBot";
      linkId: string;
      botId: string;
      reviewed: number;
      stamp: HelloStamp;
    }
  /** The person who made a link lets its bot use there what it can use in Clawtrate, or stops it. */
  | {
      type: "setServiceLinkUse";
      linkId: string;
      on: boolean;
      reviewed: number;
      stamp: HelloStamp;
    }
  /**
   * The person who linked a public Slack channel lets the bot read it, or stops it at once. Slack
   * asks for its permission in the browser first; `on: false` gives that up too.
   */
  | {
      type: "setServiceLinkRead";
      linkId: string;
      on: boolean;
      reviewed: number;
      stamp: HelloStamp;
    }
  /** The public channels Clawtrate was added to there, while the link's Read channel is on. */
  | { type: "readServiceChannels"; linkId: string; stamp: HelloStamp }
  /** The person who linked a channel moves the link to another; Read channel starts off there. */
  | {
      type: "changeServiceLinkPlace";
      linkId: string;
      placeId: string;
      reviewed: number;
      stamp: HelloStamp;
    }
  /** Has the engine and the channel service try to reach each other again now. */
  | { type: "retryServiceLinks"; stamp: HelloStamp }
  /** The person who made a link ends it: new messages and replies that wait stop. */
  | { type: "unlinkService"; linkId: string; reviewed: number; stamp: HelloStamp }
  /** What waits for the person from Slack and Discord in a task, and what became of it. */
  | { type: "readServiceWaits"; key: string; stamp: HelloStamp }
  /**
   * What the person chose on one of them. `digest` names the exact reply a Post was pressed under;
   * null for every other choice, which names only the one it is about.
   */
  | {
      type: "decideServiceWait";
      seq: number;
      decision: ServiceWaitDecision;
      digest: string | null;
      stamp: HelloStamp;
    }
  // The bot teams of an engine that keeps them (`ConnectionState.botTeams`), read from the state.
  /**
   * Makes a bot team, and answers with its id. `proposal`: the card it was reviewed on, which keeps
   * its receipt and is saved once; so for `updateBotTeam`.
   */
  | {
      type: "createBotTeam";
      team: BotTeamSettings;
      proposal?: BotTeamPress;
      stamp: GatewayStamp;
    }
  /** Changes one as it was read at `revision`: refused after any other change to it. */
  | {
      type: "updateBotTeam";
      teamId: string;
      revision: number;
      team: BotTeamSettings;
      proposal?: BotTeamPress;
      stamp: GatewayStamp;
    }
  | {
      type: "pauseBotTeamHelper";
      teamId: string;
      botId: string;
      revision: number;
      paused: boolean;
      stamp: GatewayStamp;
    }
  /** Removes one, kept for an hour for `restoreBotTeam`. Its bots and chats stay. */
  | { type: "removeBotTeam"; teamId: string; stamp: GatewayStamp }
  | { type: "restoreBotTeam"; teamId: string; stamp: GatewayStamp }
  /** The chat to go on with, a task of its lead's: made when the team has none. */
  | { type: "openBotTeamChat"; teamId: string; stamp: GatewayStamp }
  /** Stops every bot at work in the team's chat `key` (`Task.teamChat`), its lead's run too. */
  | { type: "stopBotTeam"; key: string }
  | { type: "removeWidget"; widgetId: string; stamp: GatewayStamp }
  // The apps of an engine that keeps them (`ConnectionState.apps`), listed in the state (`apps.ts`).
  /** Keeps an app a bot made, past the task it was made in. */
  | { type: "saveApp"; appId: string; stamp: GatewayStamp }
  /**
   * Makes a saved app of an interactive page a bot published in the task `key`, and answers with
   * its id: the page as it is, under its file's name, with what is set on it kept in the engine
   * (`AppDetail.values`), `values` first. Its file names the app from then on (`ChatFile.app`).
   */
  | {
      type: "savePageAsApp";
      key: string;
      artifactId: string;
      values: PageValues;
      stamp: GatewayStamp;
    }
  | {
      type: "renameApp";
      appId: string;
      name?: string;
      icon?: AppIcon;
      tint?: AppTint;
      stamp: GatewayStamp;
    }
  | { type: "pinApp"; appId: string; pinned: boolean; stamp: GatewayStamp }
  /** A person opened it: the order of recent apps follows. */
  | { type: "openedApp"; appId: string; stamp: GatewayStamp }
  /** Removes one with its records, kept 30 days for `restoreApp`; `purgeApp` deletes it for good. */
  | { type: "removeApp"; appId: string; stamp: GatewayStamp }
  | { type: "restoreApp"; appId: string; removedAt?: number; stamp: GatewayStamp }
  | { type: "purgeApp"; appId: string; removedAt: number; stamp: GatewayStamp }
  | { type: "listRemovedApps"; stamp: GatewayStamp }
  /**
   * Changes its records, all of `ops` or none. `writeId` is the command's own: sent again under the
   * same one, with the same `ops`, it lands once.
   */
  | {
      type: "writeApp";
      appId: string;
      writeId: string;
      pairingId?: string | null;
      ops: AppOp[];
      stamp: GatewayStamp;
    }
  | ({
      type: "setAppValues";
      appId: string;
      writeId: string;
      pairingId?: string | null;
      stamp: GatewayStamp;
    } & PageWrite)
  /** Takes back one change of its records (`AppChange.change`). */
  | { type: "undoAppChange"; appId: string; change: number; stamp: GatewayStamp }
  /** Runs version `n` from now on: an earlier one, or the one proposed. Its records stay. */
  | { type: "useAppVersion"; appId: string; n: number; proposalOnly?: true; stamp: GatewayStamp }
  /** Turns down the version proposed. */
  | { type: "setAsideAppVersion"; appId: string; n: number; stamp: GatewayStamp }
  | {
      type: "setAppAccess";
      appId: string;
      botId: string;
      level: AppAccess["level"] | "none";
      stamp: GatewayStamp;
    }
  | { type: "readApp"; appId: string; stamp: GatewayStamp }
  /** The version it runs, or version `n`. */
  | { type: "readAppSource"; appId: string; n?: number; stamp: GatewayStamp }
  /** A part of its records, after the last part's `next`. */
  | { type: "exportApp"; appId: string; after?: string; stamp: GatewayStamp }
  | { type: "readAppRecords"; appId: string; after?: string; stamp: GatewayStamp }
  /** What changed in them after the change `after`. */
  | { type: "readAppChanges"; appId: string; after: number; stamp: GatewayStamp }
  | { type: "readAppActivity"; appId: string; before?: number; stamp: GatewayStamp }
  /** Set or remove a warning budget, kept with the gateway. */
  | { type: "changeBudget"; change: BudgetChange }
  /** Count the budgets and read the providers' limits again now. */
  | { type: "refreshUsage" }
  /** The routines a budget can be set for, read now. */
  | { type: "listRoutines" }
  | ({ type: "saveAnswer"; messageId: string; stamp: HelloStamp } & (
      | { saved: true }
      | { saved: false; saveId: string }
    ))
  | {
      type: "readSavedAnswers";
      messageId?: string;
      after?: SearchedTo;
      offset?: number;
      stamp: HelloStamp;
    }
  // Search (search.md). Read now, never kept; the query is never logged.
  /**
   * `sessions.search` across bots, or one bot's with `botId`. On the engine, `stamp` is the
   * connection the palette asked on: refused on any other, and each page goes once. With
   * `readsOn`, from an app that reads on, the reply says how far it read (`searchedTo`), and
   * `after` reads on from there. With `settled`, the engine's settled chats are searched too
   * (#5364): their messages, and in the first part their names.
   */
  | {
      type: "searchMessages";
      query: string;
      botId: string | null;
      readsOn?: true;
      settled?: true;
      after?: SearchedTo;
      /** Read only the next page of settled titles. */
      settledAfter?: SearchedTo;
      stamp?: HelloStamp;
    }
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
  // Deleting a bot (`bot-delete.ts`). The read is `operator.read`; the delete needs admin.
  /** What the delete dialog lists for a bot, read now. */
  | { type: "readBotDelete"; botId: string }
  /**
   * `stamp` is where the dialog read, `reviewed` what it showed of the bot, and `typed` what the
   * person typed to confirm. `seen` is the read's own: a message after it sends nothing away.
   */
  | {
      type: "deleteBot";
      botId: string;
      stamp: GatewayStamp;
      deleteFiles: boolean;
      reviewed: BotDeleteReview;
      typed: string;
      seen?: number;
    }
  /** Finish removing a bot whose cleanup the gateway left unfinished, on the gateway of `stamp`. */
  | { type: "finishBotDelete"; botId: string; stamp: GatewayStamp }
  /**
   * Undo of a delete that kept the bot's folder (`BotDeleteRead.restorable`): the bot is back. With
   * `later`, Put back in Settings: its routines stay paused, and another bot's name is never shared.
   */
  | { type: "restoreBot"; botId: string; stamp: GatewayStamp; later?: true }
  // Duplicating a bot (`bot-copy.ts`). The read is `operator.read`; the writes need admin.
  /** What Duplicate lists of a bot, read now. */
  | { type: "readBotCopy"; botId: string; source?: CopyOrigin }
  /**
   * Make the copy: `stamp` is where the dialog read, `copy` what the person ticked, and `account`
   * the account chosen for a model whose own account the source keeps alone (null: none).
   */
  | {
      type: "duplicateBot";
      worksOn?: string;
      botId: string;
      source?: CopyOrigin;
      /** With the connection it was read on: a press after a reconnect sends nothing. */
      stamp: ReadStamp;
      name: string;
      copy: CopyItem[];
      account?: string | null;
      /** What the copy is for: written as New bot writes a job, and read back. */
      job: string;
      /** The copy's own id on the engine: tried again under it, there is never a second one. */
      commandId?: string;
    }
  /** Check again: the copy's rows read again, nothing written. */
  | { type: "checkBotCopy"; plan: CopyPlan }
  /** Try again: the rows still at their starting values written once more. */
  | { type: "retryBotCopy"; plan: CopyPlan }
  /**
   * What became of an `importBot` or a `duplicateBot` whose answer didn't come, by its `commandId`.
   * It only reads. `copyOf`: the bot a copy was of, for the words of one that failed.
   */
  | { type: "readBotMade"; commandId: string; stamp: GatewayStamp; copyOf?: string }
  /** Gives a bot found that way the files of its Clawtrate file it doesn't have yet. */
  | {
      type: "giveBotFiles";
      botId: string;
      commandId: string;
      stamp: GatewayStamp;
      attachmentId: string;
    }
  // Export and import (`bot-copy.ts`, `bot-file.ts`). Reading needs `operator.read`; Add Bot, admin.
  /** What a Clawtrate file of this bot would hold, read now. */
  | { type: "readBotExport"; botId: string; source?: CopyOrigin }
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
      /** As for `duplicateBot`. */
      commandId?: string;
      /** An earlier try under that id went without an answer: the bot may be there, with files. */
      again?: true;
      /** What the review showed the bot would run on; without it, the file's is looked up again. */
      runsOn?: ImportRunsOn;
      /** What the new bot is for, as the review's field has it. */
      job: string;
      /** Full access, where the person chose it; without it the bot asks before changes. */
      permissions?: "full";
      /** The review showed the files the file holds for the bot; without it, such a file is refused. */
      references?: true;
    };

/** What each command answers with, looked up by its `type`. */
export type BridgeResultByType = {
  connect: void;
  disconnect: void;
  nameGateway: void;
  otherComputerRead: OtherComputerRead;
  otherComputerConnect: OtherComputerAnswer;
  otherComputerCancel: boolean;
  otherComputerUse: void;
  otherComputerForget: MachineResult;
  otherComputerSave: boolean;
  otherComputerRename: MachineResult;
  useBotHome: boolean;
  retryBotHome: void;
  otherComputerPhoneCode: OtherComputerPhoneCode;
  otherComputerLocalNetwork: void;
  backgroundEngineCheck: void;
  backgroundEngineCancel: boolean;
  backgroundEngineLook: BackgroundEngineAnswer;
  backgroundEngineConnect: BackgroundEngineAnswer;
  backgroundEngineWithout: BackgroundEngineAnswer;
  backgroundEngineRemove: BackgroundEngineAnswer;
  backgroundEngineStart: BackgroundEngineAnswer;
  backgroundEngineUpdate: BackgroundEngineAnswer;
  backgroundEngineLoginItems: void;
  backgroundEngineLetIn: BackgroundEngineAnswer;
  backgroundEngineNewKey: BackgroundEngineAnswer;
  backgroundEngineBack: BackgroundEngineAnswer;
  backgroundEngineSharingOff: BackgroundEngineAnswer;
  phoneWifiCode: PhoneWifiCode;
  phoneWifiOn: WifiOn;
  phoneAddressCode: PhoneAddressCode;
  engineKeyRenew: EngineKeyRenewal;
  phoneRemove: PhoneRemoval;
  sharingOff: SharingOff;
  phoneTailscaleCode: PhoneTailscaleCode;
  phoneTailscaleOff: TailscaleOff;
  phoneTailscaleLook: TailscaleLook;
  machinesFound: FoundMachine[];
  machineAdd: MachineResult;
  machineConnectAgain: MachineResult;
  machineRemove: MachineResult;
  machineForget: MachineResult;
  machineUse: void;
  machinePhoneRemove: PhoneRemoval;
  machineVerify: void;
  machineUpdateEngine: void;
  pairedDevices: PairedDevicesRead;
  pairedDeviceRename: PairedDeviceChange;
  pairedDeviceRemove: PairedDeviceChange;
  pairedDeviceMark: PairedDeviceChange;
  ownMark: OwnMark;
  ownMarkCode: OwnMarkCode;
  ownMarkEnd: OwnMarkEnd;
  /** Whether Terminal opened with it. */
  ownMarkTerminal: boolean;
  ownMarkDrop: PairedDeviceChange;
  dismissDeviceMarked: void;
  dismissNewEngine: void;
  dismissDeviceJoined: void;
  removeDeviceJoined: PairedDeviceChange;
  workCode: WorkCode;
  workMachineRemove: WorkMachineRemoval;
  moveBots: MoveStart;
  moveAllow: MoveAllow;
  answerJoin: JoinAnswer;
  listPeople: PeopleRead;
  personCode: PersonCode;
  cancelPersonCode: PersonChange;
  setPersonRole: PersonChange;
  removePerson: PersonChange;
  setOwnerName: PersonChange;
  listUnclaimedRoutines: UnclaimedRoutines;
  claimRoutine: PersonChange;
  answerComputerAsk: ComputerAskAnswer;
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
  sendMessage: { messageId: string };
  answerLateQuestion: { messageId: string };
  setReaction: void;
  setTurnLimit: void;
  answerCopied: void;
  lookT3Code: T3CodeLook;
  setT3Code: void;
  undoSkillChange: { undone: boolean };
  setShowChannelChats: void;
  setShowGatewayBot: void;
  readComposerMenu: MenuAnswer;
  linkTasks: LinkedThread[];
  attachLibrarySkill: { command: string | null };
  detachLibrarySkill: { detached: boolean };
  retryMessage: void;
  deleteMessage: void;
  cancelQueued: void;
  sendQueuedNow: void;
  sendQueuedWith: void;
  /**
   * `links`: on the engine, the threads the message linked, by key, to put back as chips. `at`: with
   * `settling`, when it was written, where the engine says so. Of one with files, `sendId`: the id
   * its command went under, null for none, and absent where the engine doesn't say.
   */
  takeBackMessage: {
    text: string;
    app?: string;
    attachments: AttachmentInfo[];
    links?: string[];
    quotes?: ReplyQuote[];
    at?: number;
    sendId?: string | null;
  };
  /**
   * "unsure" when the engine can't say, or can't keep it from arriving still. `reason`: why it came
   * back, when the host that sent it is still there: its page alone was loaded again. `repeats`: the
   * engine is known to go by a command's id, so the same message sent again under its own is there once.
   */
  findSent:
    | { found: "sent" }
    | { found: "unsure"; repeats?: true }
    | { found: "not-sent"; reason?: string }
    | { found: "taken-back"; reason: string };
  unlinkThread: void;
  startCall: { callId: string };
  endCall: void;
  sendSpoken: { messageId: string };
  heard: void;
  callFeedback: void;
  sendAgain: { messageId: string };
  sendAtReset: void;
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
  keepAttachments: string[];
  storeAttachments: StoredAttachments;
  sweepAttachments: void;
  retryCreation: { key: string };
  dismissCreation: void;
  listTaskFiles: TaskFileList;
  listHandedFiles: HandedFileList;
  readExchange: ExchangeRead;
  readTeamEntries: TeamEntriesRead;
  readTeamAsked: TeamAskedRead;
  readTaskFile: FileRead;
  listMemory: MemoryList;
  listMemoryItems: MemoryItems;
  importMemoryNotes: { undo: string; count: number };
  undoMemoryImport: { removed: number };
  shareMemoryItem: void;
  unshareMemoryItem: void;
  readTurnContext: TurnContext;
  changeMemoryItem: void;
  readMemoryItemSource: MemoryItemSource;
  editMemoryItemSource: void;
  removeMemoryItem: MemoryCut;
  putMemoryItemBack: void;
  addMemoryItem: void;
  listProfileItems: MemoryItems;
  changeProfileItem: void;
  addProfileItem: void;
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
  readOldRuns: string[];
  readRoutineTeam: RoutineTeamCheck;
  readUnreadRoutines: UnreadRoutine[];
  readRoutineHistory: RoutineHistory;
  readCalendarRuns: CalendarRuns;
  readRunConversation: RunConversation;
  readTeamRoutine: { guard: string } | null;
  createTeamRoutine: RoutineWrite;
  createRoutine: RoutineWrite;
  createBriefRoutine: RoutineWrite;
  readRoutineCreate: string | null;
  updateBriefRoutine: RoutineWrite;
  checkRoutineCreate: RoutineSaveCheck;
  readRoutineFiles: RoutineFilesNamed;
  readMessageFiles: RoutineFile[];
  addRoutineFile: RoutineFile;
  checkRoutineUpdate: RoutineSaveCheck;
  readRoutine: RoutineDetail | null;
  updateRoutine: RoutineWrite;
  setRoutineEnabled: RoutineWrite;
  setRoutineSkip: RoutineWrite;
  keepRoutine: RoutineKeep;
  confirmRoutineTeam: RoutineWrite;
  runRoutineNow: RoutineRunNow;
  removeRoutine: RoutineRemove;
  restoreRoutine: RoutineRestore;
  /** Only a check of one named subscription returns its answer. */
  refreshAccounts: { subscription: string; agent: string; state: string } | void;
  checkClaudeCode: ClaudeCodeCheck;
  useClaudeCode: ClaudeCodeMove;
  undoClaudeCode: ClaudeCodeUndo;
  switchToClaudeCode: ClaudeCodeSwitch;
  claudeCodeMoves: ClaudeCodeMove[];
  signInClaudeCode: ClaudeCodeSignInEnd;
  cancelClaudeCodeSignIn: void;
  setUpClaudeCode: { started: boolean };
  claudeCodeSetUp: ClaudeCodeSetUpState;
  findAccounts: void;
  installAgent: AgentInstallEnd;
  updateAgent: AgentInstallEnd;
  useFreeModels: void;
  resetFreeModels: void;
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
  /** The account the new subscription is. */
  addSubscription: { profileId: string };
  previewBotFolder: ProjectFolder;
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
  moveBot: void;
  putBackModel: void;
  setBotEffort: void;
  setBotComputer: void;
  endTaskMac: void;
  setBotMacLevel: void;
  setBotUsesProfile: void;
  setBotRules: void;
  setBotAskFirst: void;
  removeAllowedAction: void;
  listKeptRules: KeptRules | null;
  removeKeptRule: KeptRules | null;
  setBotFastMode: void;
  setBotPermissions: void;
  setBotRunLimit: void;
  readBotRuns: BotRuns;
  setBotWeekLimit: void;
  readBotWeek: BotWeek;
  setBotClosedTo: void;
  allowBotModel: void;
  undoModelAllowed: void;
  undoBotName: void;
  undoForgottenMemory: void;
  readMemoryChange: MemoryChange;
  readRememberedEntry: RememberedEntry;
  undoMemoryChange: void;
  undoLearnedSkill: void;
  undoRunsOn: void;
  undoSubscriptionAdd: void;
  undoBotSetting: void;
  undoMacLevel: void;
  undoRunSetting: void;
  undoSetting: void;
  undoRoutineChange: void;
  readBotChanges: BotChange[];
  listBotChangers: BotChanger[];
  listDeletedBots: DeletedBots;
  listRemovedBots: RemovedBots;
  deletedBotsSaid: void;
  listBotSkills: BotSkills;
  listUnusedSkills: { names: string[] };
  readBotSkill: BotSkillRead;
  addBotSkill: void;
  listBotReferences: BotReferences;
  checkBotReferences: { files: ReferenceNow[] };
  readBotReference: { name: string; text: string };
  addBotReference: void;
  removeBotReference: void;
  saveBotSkill: { hash: string } | void;
  removeBotSkill: { archived: string; keptOther?: true };
  restoreBotSkill: void;
  listSharedSkills: SkillLibrary;
  readSharedSkill: SharedSkillRead;
  readSkillFiles: SkillFiles;
  shareSkill: { skillId: string; versionId: string };
  saveSharedSkill: { versionId: string };
  switchSharedSkill: void;
  shareBotsChange: { versionId: string };
  undoSharedSkill: void;
  deleteSharedSkill: void;
  restoreSharedSkill: void;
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
  branchTask: { key: string };
  newTask: { key: string };
  newMainTask: { key: string };
  listTaskModels: TaskModels;
  setTaskModel: TaskModelReceipt;
  renameTask: void;
  regenerateTaskName: TaskNameOutcome;
  dismissSuggestions: void;
  pinTask: void;
  markTask: void;
  archiveTask: ArchiveResult;
  waitingToSettle: {
    count: number;
    last: string | null;
    older?: true;
    /** The apps made in it that nobody saved, which a delete takes. Absent for none, or not known. */
    unsavedApps?: number;
    /** Which ones, from an engine that says so. */
    unsavedAppIds?: string[];
  };
  restoreTask: void;
  archiveTasks: ArchivedMany;
  restoreTasks: string[];
  readTaskDelete: { seen: number };
  deleteTask: void;
  missingTasks: string[];
  listArchived: ArchivedList;
  changeSidebar: void;
  /** False when that bot no longer had the Mac, so nothing was stopped. */
  stopMac: boolean;
  viewMac: MacView;
  controlMac: boolean;
  /** `own-window`: it would have landed in Clawtrate, so it wasn't sent. Control stays. */
  inputMac: boolean | "own-window";
  readUsage: UsageReport | UsageBusy;
  setGoogleAccess: void;
  setGoogleSend: void;
  removeGoogleAccess: GoogleCapability[];
  googleSignIn: GoogleSignIn;
  googleSignInCancel: GoogleSignInCancel;
  googleRemovalAsk: GoogleRemovalQuestion;
  googleRemovalAnswer: GoogleRemoval;
  readGoogleActivity: GoogleActivity[];
  readGoogleSendActivity: GoogleSendActivity[];
  startServiceLink: void;
  linkServiceChannel: void;
  cancelServiceLink: void;
  confirmServiceLink: void;
  changeServiceLinkBot: void;
  setServiceLinkUse: void;
  setServiceLinkRead: void;
  readServiceChannels: ServiceLinkChannel[];
  changeServiceLinkPlace: void;
  retryServiceLinks: void;
  unlinkService: void;
  readServiceWaits: ServiceWaitCard[];
  decideServiceWait: void;
  createBotTeam: { teamId: string; unavailable?: true };
  updateBotTeam: void;
  pauseBotTeamHelper: void;
  removeBotTeam: void;
  restoreBotTeam: void;
  /** `botId`: whose task it is, who leads the team now, whoever the window showed. */
  openBotTeamChat: { key: string; botId: string };
  stopBotTeam: void;
  removeWidget: void;
  saveApp: void;
  savePageAsApp: { appId: string };
  renameApp: void;
  pinApp: void;
  openedApp: void;
  removeApp: void;
  restoreApp: void;
  purgeApp: void;
  listRemovedApps: RemovedApp[];
  writeApp: AppWriteOutcome;
  setAppValues: AppWriteOutcome;
  undoAppChange: void;
  useAppVersion: void;
  setAsideAppVersion: void;
  setAppAccess: void;
  readApp: AppDetail;
  readAppSource: AppSource;
  exportApp: AppExport;
  readAppRecords: AppRecordsPage;
  readAppChanges: AppChangesRead;
  readAppActivity: AppActivity;
  readUsageLimits: ProviderLimits;
  readWorkCounts: WorkCounts;
  /** Null from an engine that doesn't keep it. */
  readUsageHistory: UsageHistory | null;
  changeBudget: void;
  refreshUsage: void;
  listRoutines: BudgetRoutine[];
  saveAnswer: void;
  readSavedAnswers: {
    answers: {
      messageId: string;
      taskId: string;
      botId: string;
      savedAt: number;
      saveId: string;
      /** Its chat's title. An older engine sends only `archivedTitle`. */
      title?: string;
      /** The title again, of a settled chat alone. */
      archivedTitle?: string;
      /** With a team, in a settled chat this person can't restore. */
      cantChange?: true;
      text: string;
      nextOffset?: number;
    }[];
    next: SearchedTo | null;
  };
  searchMessages: MessageSearch;
  searchRoutines: RoutineSearch;
  searchFiles: FileSearch;
  endFileSearches: void;
  readBotDelete: BotDeleteRead;
  deleteBot: BotDeleteOutcome;
  finishBotDelete: BotDeleteOutcome;
  restoreBot: BotRestoreOutcome;
  readBotCopy: BotCopySource;
  duplicateBot: BotCopyOutcome;
  checkBotCopy: CopyPlan;
  retryBotCopy: CopyPlan;
  readBotMade: BotMade;
  giveBotFiles: GivenToBot;
  readBotExport: BotExportRead;
  checkBotImport: ImportModelCheck;
  importBot: BotCopyOutcome;
};

export type BridgeResultFor<C extends BridgeCommand> = BridgeResultByType[C["type"]];

export type HostInfo = {
  kind: "desktop" | "web";
  version: string;
  /** The app's system, or the web host's kernel, for Get help. */
  system?: { name: string; version: string };
  /** The name this device gives the gateway when it pairs, for example "Clawtrate Desktop". */
  deviceName?: string;
  /** Set by a host that runs on the person's own computer, for This Mac in Machines and updates. */
  setup?: SetupOffer;
  /**
   * Set on the first launch on the engine of an install that connected to an OpenClaw gateway,
   * until its first run is skipped or its bots are brought over: where that gateway ran, this
   * computer or the host of its saved address.
   */
  gatewayBefore?: GatewayBefore;
  /** The host runs on Clawtrate's engine, from its start: no gateway, address or token is asked. */
  engine?: true;
  /** Only after the desktop host has installed the one-use draft place handlers. */
  draftReturn?: true;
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
   * gateway's per-image and per-file ceilings before it is kept. A host that has a new connection
   * before the window does may take it only when asked again: `wanted` is read right before that,
   * and a file taken off its draft meanwhile isn't handed over.
   */
  attach(
    file: { name: string; type: string; data: ArrayBuffer },
    wanted?: () => boolean,
  ): Promise<AttachmentInfo>;
  /**
   * Save bytes the viewer holds to a file the person chooses (the desktop app's
   * save dialog). Absent where the host has none: a browser downloads instead.
   */
  save?(file: { name: string; data: ArrayBuffer }): Promise<SaveResult>;
  saveAppExport?(file: AppExportFile): Promise<HandedSaveResult>;
  /**
   * Paste in Connect to another computer: a work invitation or the setup link the clipboard holds, as the desktop host
   * writes it again, the start alone of one for a newer Clawtrate, or null for anything else.
   * Absent where the host has none.
   */
  pasteSetupLink?(): Promise<string | null>;
  /** A local confirmation, never a command on the selected computer. */
  joinWork?(text: string): Promise<WorkJoinResult>;
  localWork?(request: LocalWorkRequest): Promise<LocalWorkResult>;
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
   * Save a file a bot handed over on the engine, or a picture a person sent, to a file the person
   * chooses: named by the task's and the file's ids and the stamp of the engine its row was drawn from, never by its bytes,
   * which the host reads from the engine itself. Absent where the host has none.
   */
  saveHanded?(file: {
    taskId: string;
    fileId: string;
    name: string;
    stamp: GatewayStamp;
  }): Promise<HandedSaveResult>;
  /**
   * Save a file of a bot's folder on the engine, as it is there now, to a file the person chooses:
   * named by where it is and the stamp of the engine it was opened from, never by its bytes, which
   * the host reads from the engine itself. Absent where the host has none.
   */
  saveWorkFile?(file: {
    file: WorkFilePlace;
    name: string;
    stamp: GatewayStamp;
  }): Promise<HandedSaveResult>;
  /**
   * Save several files a bot handed over in one task on the engine into one folder the person
   * chooses, each under the name the engine gives it, never over a file that is there. Named by
   * the task's and the files' ids and the stamp of the engine their rows were drawn from, never by
   * a name or a path. The answer gives each file's result, never where the folder is. Absent where
   * the host has none.
   */
  saveHandedFiles?(files: {
    taskId: string;
    fileIds: string[];
    stamp: GatewayStamp;
  }): Promise<HandedFilesSaveResult>;
  /**
   * Open a picture the viewer holds in the system's default app for its type (#1385): the
   * desktop host saves a checked PNG to Downloads or a chosen folder and asks
   * the system to open it. Only the picture types a conversation draws, checked from the bytes.
   * Absent where the host has no system to ask: the web preview.
   */
  openPicture?(file: { name: string; data: ArrayBuffer }): Promise<OpenPictureResult>;
  /** Reveal a recent picture by the host's receipt. The page never supplies a path. */
  showPicture?(id: string): Promise<boolean>;
  /**
   * After the bridge reconnects, a task is held again only once the host accepts its open.
   * A refusal includes the host's reason, a successful open has no error.
   * Absent where a bridge never reopens tasks itself (the desktop's IPC).
   */
  onReopen?(listener: (key: string, error: string | null) => void): () => void;
  /**
   * Each Clawtrate link the host receives from the system, as validated values or
   * as invalid, never the raw link (`chat-link.ts`). Absent where the host
   * receives none: the web preview. The fixture mode's come from its `openLink`.
   */
  onChatLink?(listener: (link: ChatLinkDelivery) => void): () => void;
  /** The person chose Connect a device in this computer's native menu. */
  onConnectDevice?(listener: () => void): () => void;
  /**
   * The host's system notifications (docs/design/notifications.md): each bot's switch, the
   * system's answer, and the task a chosen notification opens. Absent where the host shows none:
   * the web preview and the iPhone app.
   */
  notifications?: DesktopNotifications;
  /** Opens Tailscale's HTTPS certificate controls in the browser. Only the host knows the URL. */
  openTailscaleCertificates?(): Promise<boolean>;
  /** Open the installed app on this computer. The host alone chooses its path. */
  openTailscaleApp?(): Promise<boolean>;
  /**
   * Opens an https page in the browser and says whether the system could. The address is in no
   * error and no log: a sign-in's page is its person's alone. Absent where the host has no way to
   * tell: the web preview.
   */
  openPage?(url: string): Promise<boolean>;
  /**
   * Trackpad feedback for a moment, by its kind alone: the desktop host on a Mac, which gives it
   * only to the window in front and never in quick succession. Absent everywhere else.
   */
  haptic?(kind: HapticKind): void;
  /**
   * Which task's chat is on screen, null for none, for the host to know whether somebody is at it
   * (#5276). The desktop host on a Mac or on Windows; absent everywhere else.
   */
  chatOnScreen?(key: string | null): void;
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
   * The two Mac permissions a bot needs to use this Mac (#4657): whether macOS has given each,
   * read without asking it for anything, and that one's page in System Settings at a press.
   * Absent where the host is no Mac app.
   */
  macPermissions?: {
    read(): Promise<MacPermissions>;
    open(permission: MacPermission): void;
  };
  /**
   * Hears what a bot the person asked from this device asks of the settings the page keeps itself
   * (`app-settings.ts`), and answers each once. Absent where the host carries none.
   */
  onAppSetting?(answer: (ask: AppSettingAsk<PageSetting>) => Promise<AppSettingAnswer>): () => void;
  /**
   * Speech turned into text for the composer's Dictate (`speech.ts`), on this device or by the
   * speech service the person added a key for. Absent where
   * the host has no on-device recognition: the composer then shows no microphone.
   */
  speech?: SpeechSource;
  /**
   * A call's listening on this device, apart from Dictate's: a call is offered only where both this
   * and `voice` are here.
   */
  callSpeech?: CallSpeechSource;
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

export type MacPermission = "recording" | "accessibility";
/** A timed-out check is null. Older hosts omit an answer they couldn't get. */
export type MacPermissions = { [permission in MacPermission]?: boolean | null };

/** Only a boolean is a decision. An empty reply is also used where the Mac host is unavailable. */
export function macPermissionsOf(raw: unknown): MacPermissions {
  const { recording, accessibility } = (raw ?? {}) as Record<string, unknown>;
  return {
    ...((typeof recording === "boolean" || recording === null) && { recording }),
    ...((typeof accessibility === "boolean" || accessibility === null) && { accessibility }),
  };
}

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

/** A file of a bot's folder: by a task that changed it, or by its path in that folder. */
export type WorkFilePlace =
  | { kind: "task"; key: string; path: string }
  | { kind: "workspace"; botId: string; path: string };

/**
 * How a save of a file a bot handed over ended: as any save, or `busy` when that file is still being
 * saved from an earlier press. Nothing failed then, and that save says how it ended.
 */
export type HandedSaveResult = SaveResult | { status: "busy"; message: string };

/**
 * How a save of several handed files into one folder ended: the folder picker closed, nothing
 * written; `busy` when one of them is still being saved from an earlier press, nothing written;
 * or each file's own end, in the order asked, saved under the name it took in the folder. A failed
 * one says why and what to do, never in a file system's own words, which name the folder.
 */
export type HandedFilesSaveResult =
  | { status: "cancelled" }
  | { status: "busy"; message: string }
  | {
      status: "done";
      files: Array<{ status: "saved"; name: string } | { status: "failed"; message: string }>;
    };

export type SavedPicture = { id: string; downloads: boolean; showLabel: string };
export type OpenPictureResult =
  | { status: "opened"; saved: SavedPicture }
  | { status: "cancelled" }
  | { status: "failed"; message: string; saved?: SavedPicture };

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
      /**
       * An archive refused because its task is working (`refusedActiveRun`), a delete refused for
       * messages that came since (`refusedNewMessages`), an Undo on a bot's
       * routine line that something made since is in the way of (`refusedUndoBlocked`), or an Undo
       * of a bot's own setting or skill that failed and may work next time (`refusedUndoUnfinished`).
       */
      kind?: RefusedKind;
      /** New work refused at its bot's weekly limit (`refusedWeekLimit`). */
      weekLimit?: WeekLimitRefused;
      /** A send that went, whose answer never came (`unansweredSend`). */
      unanswered?: true;
      /** With `unanswered`: a new task's first message, sent after its task was made (`newTaskMade`). */
      taskMade?: true;
      /** What became of a refused message's files (`refusedFiles`). */
      files?: RefusedFiles;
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
 * A delete refused because someone wrote there after its question was opened (`seen`): nothing was
 * deleted, and the question comes again. Said by the error's own field, never by its words.
 */
export function refusedNewMessages(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "new-messages"
  );
}

/**
 * An Undo on a bot's routine line refused while something made since is in the way of it: deleting
 * that lets Undo work, so the line keeps its Undo. Said by the error's own field (an engine's
 * refusal kind, carried across a host), never by its words.
 */
export function refusedUndoBlocked(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "undo-blocked"
  );
}

/** Undo of Ask again was refused because the bot's Always allow list is full. */
export function refusedRulesFull(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "undo-rules-full"
  );
}

/**
 * An Undo of a bot's own setting or skill that failed in a way that may pass, or that may have gone
 * through (`refusedUndoUnknown`): pressing it again may work, so the line keeps its Undo. Said by
 * the error's own field, never by its words.
 */
export function refusedUndoUnfinished(error: unknown): boolean {
  return (
    refusedUndoUnknown(error) ||
    (typeof error === "object" &&
      error !== null &&
      (error as { kind?: unknown }).kind === "undo-unfinished")
  );
}

/**
 * An Undo whose answer never came, so it may have gone through: its words stand by themselves, never
 * after "Undo didn't go through:". Said by the error's own field, never by its words.
 */
export function refusedUndoUnknown(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "undo-unknown"
  );
}

/**
 * A shared skill not turned on for a bot because the bot has its own of that name. Said by the
 * error's own field, never by its words.
 */
export function refusedOwnSkill(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { kind?: unknown }).kind === "own-skill"
  );
}

/**
 * A message given back to the composer whose answer never came, so the task may hold it. Said by
 * the error's own field, never by its words.
 */
export function unsureSend(error: unknown): boolean {
  return (error as { kind?: unknown } | null | undefined)?.kind === "send-unsure";
}

/**
 * A message whose engine hasn't said what became of it (`findSent`) after this long with a
 * connection isn't waited for any more: it comes back as one that may have arrived.
 */
export const UNSURE_MS = 120_000;
/** That time is counted by ticks, as the clock on the wall runs on while the device sleeps. */
export const TICK_MS = 1_000;

/** A message the person took back while its answer was out. Said by the error's own field. */
export function takenBackSend(error: unknown): boolean {
  return (error as { kind?: unknown } | null | undefined)?.kind === "send-taken-back";
}

/**
 * New work refused because its bot has used its tokens for the week: whose limit, how many, until
 * when, and whether this person may change it. Said by the error's own field, never by its words;
 * null for any other error, and for one whose fields don't say all of it.
 */
export function refusedWeekLimit(error: unknown): WeekLimitRefused | null {
  if (typeof error !== "object" || error === null) return null;
  const said = (error as { weekLimit?: unknown }).weekLimit;
  if (typeof said !== "object" || said === null) return null;
  const { botId, botName, tokens, resetsAt, mayChange } = said as Record<string, unknown>;
  return typeof botId === "string" &&
    BOT_ID_PATTERN.test(botId) &&
    typeof botName === "string" &&
    typeof tokens === "number" &&
    typeof resetsAt === "number" &&
    typeof mayChange === "boolean"
    ? { botId, botName, tokens, resetsAt, mayChange }
    : null;
}

/** What a refusal is about, as a field that crosses a host with it. */
export type RefusedKind =
  | "active-run"
  | "new-messages"
  | "undo-blocked"
  | "undo-rules-full"
  | "undo-unfinished"
  | "undo-unknown"
  | "own-skill"
  | "send-unsure"
  | "send-taken-back";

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

/** What became of a refused message's files, for the draft they go back to. */
export type RefusedFiles = {
  /** The files the engine keeps with the draft now: the id the send named, and the file there. */
  kept: { id: string; file: AttachmentInfo }[];
  /** The files nothing is left of: `sent` when another message of the task took it. */
  missing: { id: string; why: "gone" | "sent" }[];
};

/**
 * What became of the files of a message that was refused, when the host says so (on an engine, for
 * a composer that keeps files with its draft); null for any other error.
 */
export function refusedFiles(error: unknown): RefusedFiles | null {
  const files =
    typeof error === "object" && error !== null ? (error as { files?: unknown }).files : null;
  if (typeof files !== "object" || files === null) return null;
  const { kept, missing } = files as Partial<RefusedFiles>;
  try {
    return {
      kept: attachmentList(kept, ({ id: named, file }) => ({
        id: id(named, "attachment id"),
        file: attachmentInfoOf(file),
      })),
      missing: attachmentList(missing, ({ id: named, why }) => ({
        id: id(named, "attachment id"),
        why: why === "sent" ? "sent" : "gone",
      })),
    };
  } catch {
    return null;
  }
}

/**
 * A refusal's task and, with it, its link state, whether it is an archive refused for a working
 * task, an Undo something is in the way of or one that may work next time, whether it is an
 * unanswered send (and of a task made) or new work refused at a weekly limit, and what became of a
 * refused message's files, as fields to copy onto what crosses a host.
 */
export function refusalFields(error: unknown): {
  taskId?: string;
  linkState?: RefusedLinkState;
  kind?: RefusedKind;
  weekLimit?: WeekLimitRefused;
  unanswered?: true;
  taskMade?: true;
  files?: RefusedFiles;
} {
  const unanswered = !unansweredSend(error)
    ? {}
    : newTaskMade(error)
      ? { unanswered: true as const, taskMade: true as const }
      : { unanswered: true as const };
  const kind: RefusedKind | null = refusedActiveRun(error)
    ? "active-run"
    : refusedNewMessages(error)
      ? "new-messages"
      : refusedUndoBlocked(error)
        ? "undo-blocked"
        : refusedRulesFull(error)
          ? "undo-rules-full"
          : refusedUndoUnknown(error)
            ? "undo-unknown"
            : refusedUndoUnfinished(error)
              ? "undo-unfinished"
              : refusedOwnSkill(error)
                ? "own-skill"
                : unsureSend(error)
                  ? "send-unsure"
                  : takenBackSend(error)
                    ? "send-taken-back"
                    : null;
  const files = refusedFiles(error);
  const weekLimit = refusedWeekLimit(error);
  const others = {
    ...(kind !== null && { kind }),
    ...(weekLimit !== null && { weekLimit }),
    ...unanswered,
    ...(files !== null && { files }),
  };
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
    kind?: RefusedKind;
    weekLimit?: WeekLimitRefused;
    unanswered?: true;
    taskMade?: true;
    files?: RefusedFiles;
  };
};

/**
 * On such a host: a refusal that names its task, an archive refused for a working task, new work
 * refused at a weekly limit, an unanswered send, or one that says what became of its files, as a
 * value; any other error thrown as it is.
 */
export function crossedRefusal(error: unknown): CrossedRefusal {
  const fields = refusalFields(error);
  if (Object.keys(fields).length === 0) throw error;
  return { refusedFor: { error: (error as Error).message, ...fields } };
}

/**
 * A bridge error as it arrives: its words, the task it is for (and why) when one is named, whether
 * it is an unanswered send (and of a task made), what its refusal is about (`RefusedKind`), what
 * became of a message's files (`refusedFiles`), and the weekly limit it was refused at.
 */
export function bridgeError(
  error: string,
  taskId?: unknown,
  linkState?: unknown,
  unanswered?: unknown,
  taskMade?: unknown,
  kind?: unknown,
  files?: unknown,
  weekLimit?: unknown,
): Error {
  const fields = refusalFields({
    taskId,
    linkState,
    unanswered,
    taskMade,
    kind,
    files,
    weekLimit,
  });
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
/** The most tasks one command archives or restores, as on the engine. */
const MAX_TASKS_AT_ONCE = 5000;

function manyKeysOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TASKS_AT_ONCE)
    throw new Error("invalid task list");
  return value.map(sessionKey);
}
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
export const SKILL_NEEDS_CHECK =
  "Update Clawtrate on your bots' machine to check this skill before removing it.";

/** The engine's own bounds on a skill: its name, description and file (`skill-edits.ts`). */
export const MAX_SKILL_DESCRIPTION_CHARS = 1024;
export const MAX_SKILL_FILE_BYTES = 1024 * 1024;
/** Bots one share may name at once. */
const MAX_BOTS_SHARED_WITH = 200;

export const REFERENCE_NEEDS_CHECK = "Update Clawtrate on your bots' machine before adding a file.";

/** The longest file a person gives a bot to use (#3857), as the engine takes it. */
export const MAX_REFERENCE_BYTES = 1024 * 1024;

/** A file's name in a bot's `references/`; the engine says which it takes for a new one. */
const referenceName = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    value.length > 255 ||
    (!PLAIN_GIVEN_NAME.test(value) && !isGivenName(value))
  )
    throw new Error("invalid file name");
  return value;
};
/** A file as a bot's Knowledge page listed it: when it was given, and whether it is missing. */
const listedReference = (value: unknown): { addedAt: number; missing: boolean } => {
  const { addedAt, missing } = record(value, "listed file");
  return {
    addedAt: count(addedAt, Number.MAX_SAFE_INTEGER, "listed file"),
    missing: flag(missing),
  };
};

/** A command's `from`, when it has one: a file of the person's by its name, or a passage. */
const originOf = (value: unknown): { from?: ReferenceOrigin } => {
  if (value === undefined) return {};
  const { kind, name } = asRecord(value) ?? {};
  if (kind === "passage") return { from: { kind } };
  if (kind === "file") return { from: { kind, name: referenceName(name) } };
  throw new Error("invalid reference origin");
};

/** Whether a new skill can have this name. */
export const isSkillName = (value: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);

const skillName = (value: unknown): string => {
  if (typeof value !== "string" || !isSkillName(value)) throw new Error("invalid skill name");
  return value;
};

/** The name of a skill already there, in any language: its folder's, which no path or hidden one is. */
const ownSkillName = (value: unknown): string => {
  if (typeof value !== "string" || !/^[^./\\\p{Cc}][^/\\\p{Cc}]{0,254}$/u.test(value))
    throw new Error("invalid skill name");
  return value;
};

/** Whose skill is shared: a bot's own, or one written here. */
const sharedFrom = (value: unknown): { botId: string } | { description: string; text: string } => {
  const from = record(value, "skill to share");
  return from.botId === undefined
    ? { description: skillDescription(from.description), text: skillFileText(from.text) }
    : { botId: botId(from.botId) };
};

const skillPlace = (value: unknown): SkillPlace => {
  const of = record(value, "skill");
  if (of.skillId === undefined) return { botId: botId(of.botId), name: ownSkillName(of.name) };
  const skillId = id(of.skillId, "skill");
  return of.botId === undefined
    ? { skillId, versionId: id(of.versionId, "version") }
    : { skillId, botId: botId(of.botId) };
};

const undoneChange = (value: unknown): { botId: string } | { versionId: string } | "share" => {
  if (value === "share") return value;
  const what = record(value, "undo");
  return what.botId === undefined
    ? { versionId: id(what.versionId, "version") }
    : { botId: botId(what.botId) };
};

const archiveOwn = (value: unknown): { archiveOwn?: true } => {
  if (value === undefined) return {};
  if (value !== true) throw new Error("invalid archiveOwn");
  return { archiveOwn: value };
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
 * A bot's skills on the engine. `own`: those in its folder; `editable` for one in its `skills/`,
 * which Settings can save and remove, and `shared` for its copy of a shared one. `agent`: its agent program's skills, as the agent
 * last reported them, or null before it has reported any.
 */
export type BotSkills = {
  own: { name: string; editable: boolean; shared?: true; description?: string }[];
  agent: { name: string; description: string | null }[] | null;
  /** How shared skills stand with this bot after its last run, when available. */
  standings?: (SkillStanding & { skillId: string })[];
  /** The shared skills the bot's last run didn't bring it, each with why. */
  left?: { name: string; why: string }[];
  /** Its own skills that wait in its archive, missing when none does. */
  waiting?: WaitingSkill[];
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
  /** Which skill of that name it is: another one made later says another. An older engine says none. */
  made?: string;
};

/** How a shared skill stands with one bot. */
export type SkillStanding = {
  botId: string;
  on: boolean;
  /** Its folder has the current version; until then it follows it from its next run. */
  current: boolean;
  /** It changed the skill for itself; null when the engine doesn't know. */
  changed: boolean | null;
  /** Why the bot's last run couldn't bring it or remove it. */
  left?: string;
  /** The name on the copy we couldn't remove, if the shared skill has since been renamed. */
  copyName?: string;
};

/** A skill several bots follow. `hash` is alike for skills alike in every file. */
export type SharedSkill = {
  id: string;
  name: string;
  description: string;
  versionId: string;
  hash: string;
  files: { path: string; executable: boolean }[];
  /** The bots it is on for, or whose folder still has it. */
  bots: SkillStanding[];
};

/**
 * A bot's own skill, no copy of a shared one. `editable` for one in its `skills/`, which can be
 * shared and changed here. `description` and `hash` are null when the engine couldn't read them.
 */
export type OwnSkill = {
  botId: string;
  name: string;
  editable: boolean;
  description: string | null;
  hash: string | null;
};

/**
 * One of a bot's own skills that is still in its archive though the shared one it stood aside for
 * (`skillId`) no longer keeps it there, and why, as it is right now. `unseenBy`: the bot's agent
 * program, when it can't see a newer skill of the bot's with this name now. `skillId` and `name` are
 * missing for a deleted skill when the person may not bring it back.
 */
export type WaitingSkill = {
  botId: string;
  skillId?: string;
  name?: string;
  why: string;
  unseenBy?: string;
};

/** A deleted skill with files to restore or a copy still to remove. */
export type DeletedSkill = {
  id: string;
  name: string;
  wasOn: string[];
  /** False once the files to restore are gone. */
  canRestore?: boolean;
  /** Only bots whose last run could not remove the copy. */
  bots?: SkillStanding[];
};

/** `waiting` is missing when no skill waits, and from an older engine. */
export type SkillLibrary = {
  shared: SharedSkill[];
  own: OwnSkill[];
  deleted: DeletedSkill[];
  waiting?: WaitingSkill[];
};

/** A shared skill's description and instructions apart, and the version a save names. */
export type SharedSkillRead = { versionId: string; description: string; text: string };

/** A skill's files: a shared one's version, a bot's copy of it, or a bot's own by its name. */
export type SkillPlace =
  | { skillId: string; versionId: string }
  | { skillId: string; botId: string }
  | { botId: string; name: string };

/** A skill whole, `SKILL.md` in the parts a person reads. `hash` is alike for skills alike in all. */
export type SkillFiles = {
  hash: string | null;
  /**
   * Null for a `SKILL.md` that can't be shown. `rest` is its front matter's lines beside the
   * description, `head` all that stands before the instructions, as it is written.
   */
  main: {
    description: string;
    text: string;
    rest: string;
    head: string;
    executable: boolean;
  } | null;
  /** The other files; `text` is null for one that can't be shown. */
  files: { path: string; hash: string; executable: boolean; text: string | null }[];
};

export type BotRulesChange = { deny: string[]; writeOnly?: string[] };

/**
 * Tools or paths a rule names: as many as the engine keeps (`RULES_MAX`), each as long as it takes
 * (`RULE_MAX_CHARS`).
 */
function ruleNames(list: unknown): string[] {
  if (!Array.isArray(list) || list.length > 64) throw new Error("invalid rules");
  return list.map((each) => shortText(each, 512, "rule"));
}

function botRules(value: unknown): BotRulesChange {
  const { deny, writeOnly, ...rest } = record(value, "rules");
  if (Object.keys(rest).length > 0) throw new Error("invalid rules");
  return {
    deny: ruleNames(deny),
    ...(writeOnly === undefined ? {} : { writeOnly: ruleNames(writeOnly) }),
  };
}

/** One allowed action, as long as the engine keeps one (`ALLOWED_MAX_CHARS`). */
function allowedAction(value: unknown): AllowedAction {
  const { kind, on, ...rest } = record(value, "action");
  const [key, ...more] = Object.keys(rest);
  const fits =
    more.length === 0 &&
    ((kind === "command" && key === "command") ||
      ((kind === "file_change" || kind === "read_file" || kind === "read_folder") &&
        key === "path") ||
      (kind === "tool" && key === "tool"));
  if (!fits) throw new Error("invalid action");
  return {
    kind,
    [key!]: shortText(rest[key!], 4096, "action"),
    ...(on !== undefined && { on: shortText(on, MAX_ID_CHARS, "action") }),
  } as AllowedAction;
}

function botId(value: unknown): string {
  if (typeof value !== "string" || !BOT_ID_PATTERN.test(value)) throw new Error("invalid bot id");
  return value;
}

/** A bot team as New team and Edit team send it. What each part may be is the engine's to refuse. */
function botTeamSettings(value: unknown): BotTeamSettings {
  const { name, goal, example, leadBotId, route, members } = record(value, "team");
  if (!Array.isArray(members) || members.length > BOT_TEAM_MAX_BOTS)
    throw new Error("invalid team");
  return {
    name: shortText(name, BOT_TEAM_NAME_MAX_CHARS * 2, "team name"),
    goal: shortText(goal, BOT_TEAM_GOAL_MAX_CHARS * 2, "goal"),
    example: shortText(example, BOT_TEAM_GOAL_MAX_CHARS * 2, "example task"),
    leadBotId: botId(leadBotId),
    route: oneOf(route, ["lead", "open"] as const, "route"),
    members: members.map((each) => {
      const member = record(each, "team");
      return {
        botId: botId(member.botId),
        role: shortText(member.role, BOT_TEAM_ROLE_MAX_CHARS * 2, "role"),
      };
    }),
  };
}

/** An app's name and look. What a name may be is the engine's to refuse. */
function givenValues(value: unknown): PageValues {
  const values = pageValuesOf(value);
  if (values === null) throw new Error("invalid app values");
  return values;
}

const appLook = ({ name, icon, tint }: Record<string, unknown>) => ({
  ...(name !== undefined && { name: shortText(name, APP_NAME_MAX_CHARS * 2, "app name") }),
  ...(icon !== undefined && { icon: oneOf(icon, APP_ICONS, "app icon") }),
  ...(tint !== undefined && { tint: oneOf(tint, APP_TINTS, "app colour") }),
});

/** The card a bot team was reviewed on, for a command that names one. */
function botTeamPress(value: unknown): { proposal?: BotTeamPress } {
  if (value === undefined) return {};
  const { messageId, proposalId, ...rest } = record(value, "proposal");
  if (Object.keys(rest).length > 0) throw new Error("invalid proposal");
  return {
    proposal: {
      messageId: id(messageId, "proposal message"),
      proposalId: id(proposalId, "proposal"),
    },
  };
}

/** The most runs a day a bot's limit can be, as the engine holds it. */
export const MAX_RUNS_A_DAY = 1000;
export const isRunsADay = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_RUNS_A_DAY;

/** A number of tokens a bot's weekly limit can be, as the engine takes it. */
export const isWeekTokens = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= WEEK_TOKENS_MIN &&
  (value as number) <= WEEK_TOKENS_MAX;

const pastWeekLimitOf = (value: unknown): { pastWeekLimit?: true } =>
  value === true ? { pastWeekLimit: true } : {};

const asRunOf = (value: unknown): { asRun?: string } =>
  value === undefined ? {} : { asRun: id(value, "run id") };

function retryOnOf(value: unknown): { retryOn?: RetryTarget } {
  if (value === undefined) return {};
  const { subscription, worksOn } = record(value, "retry destination");
  return {
    retryOn: {
      subscription: id(subscription, "subscription"),
      worksOn: worksOn === null ? null : id(worksOn, "computer"),
    },
  };
}

function weekLimitOf(value: unknown): WeekLimitAsked {
  const { tokens, pause, once } = (value ?? {}) as Partial<WeekLimitAsked>;
  if (!isWeekTokens(tokens) || typeof pause !== "boolean" || typeof once !== "boolean")
    throw new Error("invalid weekly limit");
  return { tokens, pause, once };
}

function weekLimitEnd(value: unknown): { until?: number } {
  if (value === undefined) return {};
  if (!Number.isSafeInteger(value)) throw new Error("invalid weekly limit");
  return { until: value as number };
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
  const path = shortText(value, MAX_FILE_PATH_CHARS, "folder");
  // Two leading separators in any mix can name a Windows share or device.
  if (/^\/(?![\\/])/.test(path)) return { path };
  if (!/^[A-Za-z]:[\\/]/.test(path)) throw new Error("invalid folder");

  // The engine requires a resolved path. Only convert separators on drive paths.
  const native = path.replaceAll("/", "\\");
  if (native.length === 3) return { path: native };
  const drivePath = native.replace(/\\$/, "");
  const deviceName =
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;
  const invalidChar = /[<>:"|?*\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;
  for (const name of drivePath.slice(3).split("\\")) {
    if (!name || /[. ]$/.test(name) || deviceName.test(name) || invalidChar.test(name))
      throw new Error("invalid folder");
  }
  return { path: drivePath };
}

/** The most bots one import may name, as the engine takes them. */
export const MAX_IMPORT_BOTS = 500;

/** Editable suggestions from one project. Only the words accepted at Create become the bot's. */
export interface ProjectFolder {
  path: string;
  name: string;
  job: string;
  instructions: string;
  sources: string[];
  left: string[];
}

/** An agent kind the engine knows. Whether a bot can start on it is the engine's to say. */
const isEngineAgent = (value: unknown): value is EngineAgentKind =>
  value === "claude" ||
  value === "codex" ||
  value === "opencode" ||
  value === "kiro" ||
  value === "copilot";

/** Bots of a home by their sources: at least one, each a short line. */
function importSources(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IMPORT_BOTS)
    throw new Error("invalid bots");
  return value.map((each) => shortText(each, 512, "bot"));
}

/** What the person saw a bot would run on, whole or not at all. */
function reviewedStart(value: unknown): ReviewedStart {
  const { engine, agent, subscription, model, effort, permissions, note, unlisted } = record(
    value,
    "agent",
  );
  if (!isEngineAgent(agent) || model === "") throw new Error("invalid agent");
  return {
    engine: id(engine, "agent"),
    agent,
    subscription: id(subscription, "agent"),
    model: model === null ? null : shortText(model, 1024, "agent"),
    effort: effort === null ? null : id(effort, "agent"),
    permissions: oneOf(permissions, ["full", "ask"], "agent"),
    ...(note === undefined ? {} : { note: shortText(note, 512, "agent") }),
    ...(unlisted === true && { unlisted }),
  };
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

/** How far in the engine's record the question before a delete went; absent when none was read. */
const seenOf = (value: unknown): { seen?: number } =>
  value === undefined ? {} : { seen: count(value, Number.MAX_SAFE_INTEGER, "place") };

/** The apps a question before a delete named: how many, and which. */
function reviewedAppsIn(value: Record<string, unknown>) {
  const { reviewedApps, reviewedAppIds: ids } = value;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > MAX_APPS))
    throw new Error("invalid apps");
  return {
    ...(reviewedApps !== undefined && {
      reviewedApps: count(reviewedApps, Number.MAX_SAFE_INTEGER, "apps"),
    }),
    ...(ids !== undefined && { reviewedAppIds: ids.map((each: unknown) => id(each, "app")) }),
  };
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
    ...reviewedAppsIn(review),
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

/** What an import's review showed the bot would run on. */
function runsOnOf(value: unknown): ImportRunsOn {
  const runsOn = record(value, "agent");
  const setting = (v: unknown) => shortText(v, MAX_SHOWN_NAME_CHARS, "setting");
  return {
    agent: setting(runsOn.agent),
    model: nullable(runsOn.model, setting),
    effort: nullable(runsOn.effort, setting),
  };
}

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

/** What a file is, as a window or a kept draft names it. Throws on anything else. */
export function attachmentInfoOf(value: unknown): AttachmentInfo {
  const file = record(value, "attachment");
  return {
    id: id(file.id, "attachment id"),
    ...validateAttachmentMeta(file.fileName, file.mimeType),
    sizeBytes: count(file.sizeBytes, Number.MAX_SAFE_INTEGER, "file size"),
  };
}

/** Each of a message's files, as many as it may carry. */
function attachmentList<T>(value: unknown, each: (file: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS_PER_MESSAGE)
    throw new Error("invalid attachments");
  return value.map((file: unknown) => each(record(file, "attachment")));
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
      ...(quote.tags === true && { tags: true as const }),
    };
  });
}

function messageText(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid text");
  // The box shows this under the words it puts back.
  if (value.length > MAX_MESSAGE_CHARS)
    throw new Error(
      `A message can have up to ${MAX_MESSAGE_CHARS.toLocaleString("en-US")} characters. Shorten it, or add the text as a file.`,
    );
  return value;
}

/** The most options a question can have (the protocol's `maxItems`). */
const MAX_PROTOCOL_OPTIONS = 64;

function answer(item: unknown): QuestionAnswer {
  if (typeof item === "string") {
    if (item.length > MAX_ANSWER_CHARS)
      throw new Error(
        `An answer can have up to ${MAX_ANSWER_CHARS.toLocaleString("en-US")} characters. Shorten it.`,
      );
    return item;
  }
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

function searchedTo(value: unknown): SearchedTo {
  const { at, id: message, words } = record(value, "search");
  return {
    at: count(at, Number.MAX_SAFE_INTEGER, "search"),
    id: id(message, "search"),
    ...(words === true && { words: true }),
  };
}

/** Refused, never dropped: a command that names anything else is not the one it says it is. */
function only(command: Record<string, unknown>, fields: readonly string[]): void {
  if (!Object.keys(command).every((field) => fields.includes(field)))
    throw new Error(`invalid ${String(command.type)}`);
}

/** The groups of a sign-in: one or both, each once. */
function googleGroups(value: unknown): GoogleGroup[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    new Set(value).size !== value.length ||
    !value.every((group) => GOOGLE_GROUPS.includes(group))
  )
    throw new Error("invalid groups");
  return [...(value as GoogleGroup[])];
}

/** What a sign-in asks for: a new account, signing in again, or one group added. */
function signInAsk(value: unknown): GoogleSignInAsk {
  const ask = record(value, "sign-in");
  switch (ask.kind) {
    case "connect":
      only(ask, ["kind", "groups"]);
      return { kind: ask.kind, groups: googleGroups(ask.groups) };
    case "reconnect":
      only(ask, ["kind", "connectionId", "groups"]);
      return {
        kind: ask.kind,
        connectionId: id(ask.connectionId, "account"),
        groups: googleGroups(ask.groups),
      };
    case "add":
      only(ask, ["kind", "connectionId", "group"]);
      return {
        kind: ask.kind,
        connectionId: id(ask.connectionId, "account"),
        group: oneOf(ask.group, GOOGLE_GROUPS, "group"),
      };
    default:
      throw new Error("invalid sign-in");
  }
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
  // A copy carries its original timing. A new interval keeps the first press as its anchor.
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

/** Every state and offer a screen can draw: one added to the type and not here is a type error. */
const DRAWN_STATES: Record<BackgroundEngine["state"], true> = {
  open: true,
  starting: true,
  held: true,
  stopped: true,
  gone: true,
  "too-old": true,
  "too-new": true,
  "no-answer": true,
};
const DRAWN_OFFERS: Record<NonNullable<BackgroundEngine["offer"]>, true> = {
  "device-removed": true,
  "computer-removed": true,
  "session-unreadable": true,
  "no-secure-storage": true,
  unfinished: true,
  "sharing-off": true,
  "opened-without": true,
  "let-in": true,
};
const keysOf = <T extends string>(all: Record<T, true>) => Object.keys(all) as T[];

/** What a screen drew of the background engine, as a press sends it: nothing more. */
function drawnOf(value: unknown): BackgroundEngineDrawn {
  if (typeof value !== "object" || value === null) throw new Error("Invalid drawn.");
  const { state, offer, app } = value as Record<string, unknown>;
  return {
    state: oneOf(state, keysOf(DRAWN_STATES), "state"),
    ...(offer !== undefined && { offer: oneOf(offer, keysOf(DRAWN_OFFERS), "offer") }),
    app: oneOf(app, ["on", "beside"] as const, "app"),
  };
}

const SERVICE_WAIT_DECISIONS = ["answer", "post", "again", "dismiss"] as const;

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

function appPairing(value: unknown) {
  return value === undefined ? {} : { pairingId: value === null ? null : deviceIdOf(value) };
}

function copyOriginOf(value: unknown): { source?: CopyOrigin } {
  if (value === undefined) return {};
  const seen = record(value, "copy source");
  return {
    source: {
      gatewayId: seen.gatewayId === null ? null : id(seen.gatewayId, "gateway"),
      createdAt: count(seen.createdAt, Number.MAX_SAFE_INTEGER, "creation time"),
      botSequence: count(seen.botSequence, Number.MAX_SAFE_INTEGER, "bot sequence"),
    },
  };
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

/** A press on a proposal's card as a command gives it: its message, its id, and what it showed. */
function proposalPress(value: unknown): ProposalPress {
  const { messageId, proposalId, days, time, timeZone, ...rest } = record(value, "proposal");
  if (
    Object.keys(rest).length > 0 ||
    !Array.isArray(days) ||
    days.length === 0 ||
    days.length > 7 ||
    !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) ||
    typeof time !== "string" ||
    !/^\d\d:\d\d$/.test(time) ||
    !validTimeZone(timeZone)
  )
    throw new Error("invalid proposal");
  return {
    messageId: id(messageId, "proposal message"),
    proposalId: id(proposalId, "proposal"),
    days: days as number[],
    time,
    timeZone: timeZone as string,
  };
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
    ...(value.files === undefined ? {} : { files: routineFiles(value.files) }),
    ...(value.fileIds === undefined ? {} : { fileIds: routineFileIds(value.fileIds) }),
  };
}

function routineFileIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_ROUTINE_FILES)
    throw new Error("invalid routine files");
  return value.map((each) => id(each, "file id"));
}

function routineFiles(value: unknown): RoutineFile[] {
  if (!Array.isArray(value) || value.length > MAX_ROUTINE_FILES)
    throw new Error("invalid routine files");
  return value.map((each) => {
    const file = record(each, "routine file");
    if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size < 0)
      throw new Error("invalid file size");
    return {
      id: id(file.id, "file id"),
      name: shortText(file.name, MAX_FILE_NAME_CHARS, "file name"),
      type: shortText(file.type, MAX_FILE_NAME_CHARS, "file type"),
      size: file.size,
      ...(file.lost === true ? { lost: true as const } : {}),
      ...(file.from === undefined ? {} : { from: id(file.from, "file id") }),
    };
  });
}

function shortText(value: unknown, max: number, what: string): string {
  if (typeof value !== "string" || value.length > max) throw new Error(`invalid ${what}`);
  return value;
}

/** The key a person said yes to: its fingerprint alone, as the host gave it. */
const trustOf = (trust: unknown) =>
  trust === undefined ? {} : { trust: shortText(trust, MAX_KEY_PRINT_CHARS, "key") };

/** The window a setup's press came from, when it said: `{ by }`, or nothing. */
function byOf(value: unknown): { by?: string } {
  return value === undefined ? {} : { by: shortText(value, MAX_ID_CHARS, "window") };
}

function macTarget(value: unknown): MacTarget {
  const { key, view, runId } = record(value, "Mac view");
  return {
    key: sessionKey(key),
    view: shortText(view, 64, "view"),
    ...(runId === undefined ? {} : { runId: id(runId, "run id") }),
  };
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

/** A place in an exchange, as an answer gave it. */
function exchangePlace(value: unknown): ExchangePlace {
  const { at, n } = (typeof value === "object" && value !== null ? value : {}) as ExchangePlace;
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(n)) throw new Error("invalid place");
  return { at, n };
}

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
    case "refreshRoutines":
      return { type: command.type };
    case "readCalendarRuns":
      return {
        type: "readCalendarRuns",
        from: count(command.from, Number.MAX_SAFE_INTEGER, "time"),
        to: count(command.to, Number.MAX_SAFE_INTEGER, "time"),
        ...(command.botId === undefined ? {} : { botId: botId(command.botId) }),
      };
    case "readBotRoutines":
      return { type: "readBotRoutines", botId: botId(command.botId) };
    case "readRoutineRuns":
      return {
        type: "readRoutineRuns",
        id: id(command.id, "routine id"),
        offset: count(command.offset, Number.MAX_SAFE_INTEGER, "offset"),
      };
    case "readOldRuns":
      return { type: "readOldRuns", id: id(command.id, "routine id") };
    case "readRoutineTeam":
      return {
        type: "readRoutineTeam",
        id: id(command.id, "routine id"),
        ...(command.next === true && { next: true }),
      };
    case "readUnreadRoutines":
      return { type: "readUnreadRoutines" };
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
    case "readTeamRoutine":
    case "createTeamRoutine": {
      const { type, taskId, teamId, teamRevision, stamp, ...rest } = command;
      const place = {
        taskId: id(taskId, "team chat"),
        teamId: id(teamId, "team"),
        teamRevision: count(teamRevision, Number.MAX_SAFE_INTEGER, "team revision"),
        stamp: gatewayStampOf(stamp),
      };
      if (!place.stamp.gatewayId || !place.teamRevision) throw new Error("invalid team chat");
      if (type === "readTeamRoutine") {
        if (Object.keys(rest).length !== 1) throw new Error("invalid team review");
        return { type, ...place, botId: botId(rest.botId) };
      }
      const { input: raw, guard, commandId, again, ...extra } = rest;
      const input = record(raw, "team routine");
      const fields = routineFields(input);
      const schedule = fields.schedule;
      if (
        Object.keys(extra).length ||
        (again !== undefined && again !== true) ||
        Object.keys(input).some(
          (key) => !["botId", "name", "text", "schedule", "target", "delivery"].includes(key),
        ) ||
        typeof guard !== "string" ||
        !/^[0-9a-f]{64}$/u.test(guard) ||
        typeof commandId !== "string" ||
        commandId.length > 256 ||
        !commandId.isWellFormed() ||
        fields.target !== "other" ||
        fields.delivery !== "none" ||
        schedule.kind === "other" ||
        (schedule.kind === "cron" && (!schedule.tz || !schedule.expr)) ||
        // Sent again after a lost answer, it has to be the same: its first time can't be the engine's.
        (schedule.kind === "every" && schedule.anchorMs === undefined) ||
        schedule.staggerMs !== undefined ||
        !fields.text.trim() ||
        fields.text.includes("\0") ||
        !fields.text.isWellFormed() ||
        utf8Length(fields.text) > MAX_ENGINE_ROUTINE_TEXT_BYTES
      )
        throw new Error("invalid team routine");
      return {
        type,
        ...place,
        guard,
        commandId: id(commandId, "create command"),
        input: { ...fields, botId: botId(input.botId) },
        ...(again === true && { again }),
      };
    }
    case "createRoutine": {
      const input = record(command.input, "routine");
      return {
        type: "createRoutine",
        input: { ...routineFields(input), botId: botId(input.botId) },
        key: shortText(command.key, MAX_DRAFT_KEY_CHARS, "draft key"),
        ...(command.reuseKey === true && { reuseKey: true as const }),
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
        ...(command.proposal === undefined ? {} : { proposal: proposalPress(command.proposal) }),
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
        ...(command.proposal === undefined ? {} : { proposal: proposalPress(command.proposal) }),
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
        ...(command.reuseKey === true && { reuseKey: true as const }),
        input: routineFields(record(command.input, "routine")),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readRoutineFiles":
      return {
        type: "readRoutineFiles",
        key: sessionKey(command.key),
        text: shortText(command.text, MAX_ENGINE_ROUTINE_TEXT_BYTES, "instruction"),
        ...(command.files === undefined ? {} : { files: routineFileIds(command.files) }),
        ...(command.routineId === undefined
          ? {}
          : { routineId: id(command.routineId, "routine id") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readMessageFiles":
      return {
        type: "readMessageFiles",
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "addRoutineFile":
      return {
        type: "addRoutineFile",
        key: sessionKey(command.key),
        attachmentId: id(command.attachmentId, "attachment id"),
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
        ...(command.clearSkipAt === undefined
          ? {}
          : { clearSkipAt: count(command.clearSkipAt, Number.MAX_SAFE_INTEGER, "skipped time") }),
        expected: {
          ...routineFields(expected),
          updatedAt,
          ...(expected.change === undefined
            ? {}
            : { change: id(expected.change, "routine change") }),
        },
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
    case "setRoutineSkip":
      return {
        type: "setRoutineSkip",
        id: id(command.id, "routine id"),
        slot: count(command.slot, Number.MAX_SAFE_INTEGER, "run time"),
        skip: flag(command.skip),
        ifChange: command.ifChange === null ? null : id(command.ifChange, "routine change"),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "confirmRoutineTeam":
      return {
        type: "confirmRoutineTeam",
        id: id(command.id, "routine id"),
        proof: id(command.proof, "team review"),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "keepRoutine":
      return {
        type: "keepRoutine",
        id: id(command.id, "routine id"),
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
    case "runRoutineNow": {
      const { runGuard } = command;
      if ("runGuard" in command && !isRoutineRunGuard(runGuard))
        throw new Error("invalid routine run guard");
      return {
        type: command.type,
        id: id(command.id, "routine id"),
        ...(typeof runGuard === "string" && { runGuard }),
        listedOn: count(command.listedOn, Number.MAX_SAFE_INTEGER, "routines list"),
        stamp: gatewayStampOf(command.stamp),
        ...pastWeekLimitOf(command.pastWeekLimit),
      };
    }
    case "readRoutine":
      if (command.review !== undefined) {
        const stamp = gatewayStampOf(command.stamp);
        if (command.review !== true || !stamp.gatewayId) throw new Error("invalid routine review");
        return { type: command.type, id: id(command.id, "routine id"), stamp, review: true };
      }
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
    case "resetFreeModels":
    case "signInClaudeCode":
    case "cancelClaudeCodeSignIn":
    case "setUpClaudeCode":
      return { type: command.type, stamp: gatewayStampOf(command.stamp) };
    case "claudeCodeSetUp":
      return { type: "claudeCodeSetUp" };
    case "refreshAccounts":
      if ("subscription" in command || "stamp" in command) {
        only(command, ["type", "fresh", "subscription", "stamp"]);
        const subscription = id(command.subscription, "subscription");
        const stamp = gatewayStampOf(command.stamp);
        if (
          command.fresh !== true ||
          subscription.trim() !== subscription ||
          !stamp.gatewayId?.trim()
        )
          throw new Error("invalid subscription check");
        return { type: command.type, fresh: true, subscription, stamp };
      }
      return {
        type: command.type,
        ...(command.named === true ? { named: true as const } : {}),
        ...(command.fresh === true ? { fresh: true as const } : {}),
      };
    case "findAccounts":
    case "recheckSignIn":
      return { type: command.type };
    case "useFreeModels":
      return {
        type: command.type,
        ...(command.stamp !== undefined && { stamp: gatewayStampOf(command.stamp) }),
      };
    case "installAgent":
    case "updateAgent": {
      const { agent } = command;
      if (
        agent !== "claude" &&
        agent !== "codex" &&
        agent !== "opencode" &&
        agent !== "kiro" &&
        agent !== "copilot"
      )
        throw new Error("invalid agent");
      return { type: command.type, agent, stamp: phoneStampOf(command.stamp) };
    }
    case "signInAgent":
    case "stopAgentSignIn":
    case "sendAgentSignInCode": {
      const { agent } = command;
      if (agent !== "claude" && agent !== "codex" && agent !== "kiro" && agent !== "copilot")
        throw new Error("invalid agent");
      // A named subscription of that agent only.
      const account = command.profileId === undefined ? undefined : profileId(command.profileId);
      if (account !== undefined && !account.startsWith(`${agent}:`))
        throw new Error("invalid account");
      const named = account === undefined ? {} : { profileId: account };
      const attempt = command.attempt !== undefined && {
        attempt: id(command.attempt, "sign-in attempt"),
      };
      if (command.type === "sendAgentSignInCode")
        return { type: command.type, agent, code: secretText(command.code), ...named, ...attempt };
      if (command.away !== true) return { type: command.type, agent, ...named, ...attempt };
      const ref = command.ref === undefined ? {} : { ref: id(command.ref, "sign-in reference") };
      if (command.type === "signInAgent" && command.account !== undefined) {
        const kind = command.account;
        if (kind !== "google" && kind !== "github" && kind !== "builder-id")
          throw new Error("invalid sign-in account");
        return { type: command.type, agent, away: true, ...named, ...ref, account: kind };
      }
      return { type: command.type, agent, away: true, ...named, ...ref };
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
        ...(command.sampleId === undefined ? {} : { sampleId: id(command.sampleId, "sample") }),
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
      return {
        type: command.type,
        ...(command.sampleId === undefined ? {} : { sampleId: id(command.sampleId, "sample") }),
      };
    case "listAskableSubscriptions":
      return { type: command.type };
    case "importHomes":
      return { type: "importHomes", ...importPath(command.path) };
    case "importPreview":
      return { type: "importPreview", home: importHome(command.home), ...importPath(command.path) };
    case "importStart": {
      const bots = importSources(command.bots);
      const existing = command.existing === undefined ? undefined : importSources(command.existing);
      const chosen = new Set(bots);
      if (existing?.some((source) => !chosen.has(source))) throw new Error("invalid bots");
      let agent: Extract<BridgeCommand, { type: "importStart" }>["agent"];
      if (isEngineAgent(command.agent)) agent = command.agent;
      else {
        const choices = record(command.agent, "agent");
        if (Object.keys(choices).length !== chosen.size) throw new Error("invalid agent");
        agent = Object.fromEntries(
          bots.map((source) => {
            const choice = choices[source];
            if (!Object.hasOwn(choices, source)) throw new Error("invalid agent");
            return [source, isEngineAgent(choice) ? choice : reviewedStart(choice)];
          }),
        );
      }
      return {
        type: "importStart",
        ...(command.ref === undefined ? {} : { ref: startRefOf(command.ref) }),
        home: importHome(command.home),
        ...importPath(command.path),
        bots,
        ...(existing && { existing }),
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
        ...(command.account === undefined ? {} : { account: profileId(command.account) }),
        ...(command.machine === undefined ? {} : { machine: id(command.machine, "machine id") }),
        stamp: gatewayStampOf(command.stamp),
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
        shownEffort: command.shownEffort === null ? null : id(command.shownEffort, "effort"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "endTaskMac":
      return {
        type: "endTaskMac",
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotMacLevel":
      if (command.level !== "control" && command.level !== "view")
        throw new Error("invalid Mac level");
      return {
        type: "setBotMacLevel",
        botId: botId(command.botId),
        level: command.level,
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
    case "listKeptRules":
      return { type: command.type, botId: botId(command.botId) };
    case "removeKeptRule":
      if (!Number.isSafeInteger(command.index) || (command.index as number) < 0)
        throw new Error("invalid entry");
      if (typeof command.hash !== "string" || !/^[a-f0-9]{64}$/u.test(command.hash))
        throw new Error("invalid file revision");
      return {
        type: command.type,
        botId: botId(command.botId),
        index: command.index as number,
        hash: command.hash,
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotRules":
      return {
        type: "setBotRules",
        botId: botId(command.botId),
        rules: command.rules === null ? null : botRules(command.rules),
        ...(command.seen !== undefined && {
          seen: command.seen === null ? null : botRules(command.seen),
        }),
        ...(command.unask !== undefined && { unask: ruleNames(command.unask) }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotAskFirst":
      return {
        type: "setBotAskFirst",
        botId: botId(command.botId),
        add: ruleNames(command.add),
        remove: ruleNames(command.remove),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotPermissions":
      if (command.permissions !== "full" && command.permissions !== "ask")
        throw new Error("invalid permissions");
      if (command.createdAt !== undefined && !Number.isFinite(command.createdAt))
        throw new Error("invalid creation time");
      return {
        type: "setBotPermissions",
        botId: botId(command.botId),
        permissions: command.permissions,
        ...(command.createdAt !== undefined && { createdAt: command.createdAt as number }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotRunLimit":
      if (command.runsADay !== null && !isRunsADay(command.runsADay))
        throw new Error("invalid runs a day");
      return {
        type: "setBotRunLimit",
        botId: botId(command.botId),
        runsADay: command.runsADay,
        stamp: gatewayStampOf(command.stamp),
      };
    case "readBotRuns":
      return {
        type: "readBotRuns",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotWeekLimit":
      return {
        type: "setBotWeekLimit",
        botId: botId(command.botId),
        limit: command.limit === null ? null : weekLimitOf(command.limit),
        ...(command.createdAt !== undefined && {
          createdAt: count(command.createdAt, Number.MAX_SAFE_INTEGER, "creation time"),
        }),
        ...weekLimitEnd(command.until),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readBotWeek":
      return {
        type: "readBotWeek",
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotClosedTo":
      return {
        type: "setBotClosedTo",
        botId: botId(command.botId),
        closedTo: closedTo(command.closedTo),
        ...(command.seen !== undefined && { seen: closedTo(command.seen) }),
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
        ...(command.itemId === undefined ? {} : { itemId: id(command.itemId, "item id") }),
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
    case "readRememberedEntry":
      return {
        type: "readRememberedEntry",
        botId: botId(command.botId),
        turnId: id(command.turnId, "turn"),
        itemId: id(command.itemId, "item id"),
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
    case "undoBotSetting":
    case "undoMacLevel":
    case "undoRunSetting":
      return {
        type: command.type,
        botId: botId(command.botId),
        changeId: id(command.changeId, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoSetting":
      return {
        type: "undoSetting",
        changeId: id(command.changeId, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoRunsOn":
      return {
        type: "undoRunsOn",
        botId: botId(command.botId),
        changeId: id(command.changeId, "change"),
        ...(command.withoutAsking === undefined
          ? {}
          : { withoutAsking: providerId(command.withoutAsking) }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoSubscriptionAdd":
      return {
        type: "undoSubscriptionAdd",
        addId: id(command.addId, "add"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoRoutineChange":
      return {
        type: "undoRoutineChange",
        messageId: id(command.messageId, "message"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readBotChanges":
      return { type: command.type, botId: botId(command.botId) };
    case "listBotChangers":
    case "listDeletedBots":
    case "listRemovedBots":
      return { type: command.type };
    case "deletedBotsSaid":
      if (!Array.isArray(command.ids) || !command.ids.every(Number.isSafeInteger))
        throw new Error("Deleted bots go by their ids.");
      return { type: command.type, ids: command.ids };
    case "listBotSkills":
    case "listUnusedSkills":
      return { type: command.type, botId: botId(command.botId) };
    case "readBotSkill":
      return { type: command.type, botId: botId(command.botId), name: ownSkillName(command.name) };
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
    case "checkBotReferences":
      if (!Array.isArray(command.names) || command.names.length > MAX_FILES_READ_PER_RUN)
        throw new Error("invalid file names");
      return {
        type: command.type,
        botId: botId(command.botId),
        names: command.names.map(referenceName),
        ...copyOriginOf(command.source),
      };
    case "readBotReference":
      return {
        type: command.type,
        botId: botId(command.botId),
        name: referenceName(command.name),
        ...copyOriginOf(command.source),
      };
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
        ...(command.listed === undefined ? {} : { listed: listedReference(command.listed) }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "saveBotSkill":
      if (typeof command.hash !== "string" || !/^[a-f0-9]{64}$/i.test(command.hash))
        throw new Error("invalid skill revision");
      return {
        type: command.type,
        botId: botId(command.botId),
        name: ownSkillName(command.name),
        description: skillDescription(command.description),
        text: skillFileText(command.text),
        hash: command.hash,
        ...(command.made !== undefined && {
          made: shortText(command.made, MAX_ID_CHARS, "skill folder"),
        }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeBotSkill":
      if (command.made !== undefined && command.hash === undefined)
        throw new Error("missing skill revision");
      if (
        command.hash !== undefined &&
        (typeof command.hash !== "string" || !/^[a-f0-9]{64}$/i.test(command.hash))
      )
        throw new Error("invalid skill revision");
      return {
        type: command.type,
        botId: botId(command.botId),
        name: ownSkillName(command.name),
        ...(command.hash !== undefined && { hash: command.hash }),
        ...(command.made !== undefined && { made: id(command.made, "skill folder") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreBotSkill":
      return {
        type: command.type,
        botId: botId(command.botId),
        archived: ownSkillName(command.archived),
        stamp: gatewayStampOf(command.stamp),
      };
    case "listSharedSkills":
      return { type: command.type };
    case "readSharedSkill":
      return { type: command.type, skillId: id(command.skillId, "skill") };
    case "readSkillFiles":
      return { type: command.type, of: skillPlace(command.of) };
    case "shareSkill":
      if (!Array.isArray(command.botIds) || command.botIds.length > MAX_BOTS_SHARED_WITH)
        throw new Error("invalid bots");
      return {
        type: command.type,
        // The engine says which names can be shared.
        name: ownSkillName(command.name),
        from: sharedFrom(command.from),
        botIds: command.botIds.map(botId),
        ...archiveOwn(command.archiveOwn),
        stamp: gatewayStampOf(command.stamp),
      };
    case "saveSharedSkill":
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        versionId: id(command.versionId, "version"),
        description: skillDescription(command.description),
        text: skillFileText(command.text),
        stamp: gatewayStampOf(command.stamp),
      };
    case "switchSharedSkill":
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        botId: botId(command.botId),
        on: flag(command.on),
        ...archiveOwn(command.archiveOwn),
        stamp: gatewayStampOf(command.stamp),
      };
    case "shareBotsChange":
      if (typeof command.hash !== "string" || !/^[a-f0-9]{64}$/i.test(command.hash))
        throw new Error("invalid skill revision");
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        versionId: id(command.versionId, "version"),
        botId: botId(command.botId),
        hash: command.hash,
        stamp: gatewayStampOf(command.stamp),
      };
    case "deleteSharedSkill":
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        ...(command.versionId !== undefined && { versionId: id(command.versionId, "version") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreSharedSkill":
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoSharedSkill":
      return {
        type: command.type,
        skillId: id(command.skillId, "skill"),
        what: undoneChange(command.what),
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
    case "confirmAccountHome":
      return {
        type: command.type,
        profileId: profileId(command.profileId),
        stamp: phoneStampOf(command.stamp),
      };
    case "addSubscription":
      if (command.agent !== "claude" && command.agent !== "codex") throw new Error("invalid agent");
      return {
        type: "addSubscription",
        agent: command.agent,
        name: shortText(command.name, 128, "name"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "previewBotFolder":
      return {
        type: "previewBotFolder",
        path: shortText(command.path, 4096, "folder"),
        stamp: phoneStampOf(command.stamp),
      };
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
        ...(command.instructions === undefined
          ? {}
          : { instructions: shortText(command.instructions, 1024 * 1024, "instructions") }),
        ...(command.permissions === undefined
          ? {}
          : { permissions: oneOf(command.permissions, ["full", "ask"], "permissions") }),
        stamp: gatewayStampOf(command.stamp),
        ...(command.commandId === undefined
          ? {}
          : { commandId: id(command.commandId, "create command") }),
        ...botTeamPress(command.proposal),
        ...(command.reviewed === undefined ? {} : { reviewed: reviewedStart(command.reviewed) }),
      };
    case "sendSetupMessage":
      return {
        type: "sendSetupMessage",
        key: sessionKey(command.key),
        text: messageText(command.text),
        stamp: gatewayStampOf(command.stamp),
        ...(command.id === undefined ? {} : { id: id(command.id, "message id") }),
        ...(command.kept === true && { kept: true as const }),
        ...(command.again === true && { again: true as const }),
        ...(command.setup === true && { setup: true as const }),
        ...retryOnOf(command.retryOn),
        ...pastWeekLimitOf(command.pastWeekLimit),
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
        ...(command.withoutAsking === undefined
          ? {}
          : { withoutAsking: providerId(command.withoutAsking) }),
        ...(command.reviewed === undefined ? {} : { reviewed: reviewedStart(command.reviewed) }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "moveBot":
      return {
        type: "moveBot",
        botId: botId(command.botId),
        worksOn: command.worksOn === null ? null : id(command.worksOn, "machine"),
        account: profileId(command.account),
        ...(command.withoutAsking === undefined
          ? {}
          : { withoutAsking: providerId(command.withoutAsking) }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setBotModel":
      return {
        type: "setBotModel",
        botId: botId(command.botId),
        model: modelId(command.model),
        ...(command.shownEffort === undefined
          ? {}
          : {
              shownEffort: command.shownEffort === null ? null : id(command.shownEffort, "effort"),
            }),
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
    case "helpRepair":
    case "helpClose":
      return { type: command.type };
    case "otherComputerRead":
    case "otherComputerConnect":
      if (typeof command.text !== "string" || command.text.length > MAX_OTHER_COMPUTER_LINK_CHARS)
        throw new Error("That isn't a setup code Clawtrate can use.");
      if (command.type === "otherComputerRead")
        return { type: command.type, text: command.text, ...byOf(command.by) };
      return {
        type: command.type,
        text: command.text,
        ...byOf(command.by),
        ...(command.homeId === undefined
          ? {}
          : { homeId: shortText(command.homeId, MAX_ID_CHARS, "home") }),
      };
    case "otherComputerUse":
      return {
        type: "otherComputerUse",
        computer: oneOf(command.computer, ["this", "other"] as const, "computer"),
      };
    case "otherComputerForget":
      if (command.homeId === undefined) return { type: command.type };
      return { type: command.type, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "otherComputerRename":
      if (
        command.name !== null &&
        (typeof command.name !== "string" || !isDeviceName(command.name))
      )
        throw new Error("That name can't be used.");
      return {
        type: "otherComputerRename",
        homeId: shortText(command.homeId, MAX_ID_CHARS, "home"),
        name: command.name,
      };
    case "otherComputerSave":
    case "useBotHome":
    case "retryBotHome":
      return { type: command.type, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "phoneWifiCode":
    case "phoneWifiOn":
    case "sharingOff":
    case "engineKeyRenew":
    case "otherComputerCancel":
    case "otherComputerLocalNetwork":
      return { type: command.type };
    case "backgroundEngineCheck":
    case "backgroundEngineCancel":
    case "backgroundEngineLook":
    case "backgroundEngineLoginItems":
      return { type: command.type };
    case "backgroundEngineConnect":
      if (typeof command.sharing !== "boolean") throw new Error("Invalid sharing.");
      return { type: command.type, drawn: drawnOf(command.drawn), sharing: command.sharing };
    case "backgroundEngineWithout":
    case "backgroundEngineRemove":
    case "backgroundEngineStart":
    case "backgroundEngineUpdate":
    case "backgroundEngineNewKey":
    case "backgroundEngineSharingOff":
      return { type: command.type, drawn: drawnOf(command.drawn) };
    case "backgroundEngineBack":
      return {
        type: command.type,
        drawn: drawnOf(command.drawn),
        to: command.to === null ? null : shortText(command.to, MAX_ID_CHARS, "version"),
      };
    case "backgroundEngineLetIn":
      return {
        type: command.type,
        drawn: drawnOf(command.drawn),
        way: oneOf(command.way, ["tailscale", "wifi"] as const, "way"),
      };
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
    case "phoneTailscaleCode":
    case "phoneTailscaleOff":
    case "phoneTailscaleLook":
      if (typeof command.engineId !== "string" || command.engineId.length > MAX_ID_CHARS)
        throw new Error("Invalid engine.");
      return { type: command.type, engineId: command.engineId };
    case "machineAdd":
      if (typeof command.name !== "string" || command.name.length > MAX_SSH_NAME_CHARS)
        throw new Error("That isn't a machine's name.");
      return {
        type: "machineAdd",
        name: command.name,
        ...byOf(command.by),
        ...trustOf(command.trust),
      };
    case "machineUse":
      return {
        type: "machineUse",
        computer: oneOf(command.computer, ["this", "machine"] as const, "computer"),
        ...(command.homeId === undefined
          ? {}
          : { homeId: shortText(command.homeId, MAX_ID_CHARS, "home") }),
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
    case "pairedDeviceMark":
      if (typeof command.mine !== "boolean") throw new Error("Invalid choice.");
      if (command.code !== undefined && (!command.mine || !isMarkCode(command.code)))
        throw new Error("Invalid code.");
      return {
        type: "pairedDeviceMark",
        stamp: devicesStampOf(command.stamp),
        deviceId: deviceIdOf(command.deviceId),
        mine: command.mine,
        ...(command.code !== undefined && { code: command.code }),
      };
    case "ownMark":
    case "ownMarkCode":
    case "ownMarkDrop":
      return { type: command.type };
    case "ownMarkEnd":
    case "dismissDeviceMarked":
      return { type: command.type, id: id(command.id, "mark") };
    case "dismissNewEngine":
      return { type: command.type, id: id(command.id, "engine") };
    case "dismissDeviceJoined":
    case "removeDeviceJoined":
      return { type: command.type, id: id(command.id, "device") };
    case "ownMarkTerminal":
      return { type: "ownMarkTerminal", homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "moveBots": {
      const { botIds } = command;
      if (
        !Array.isArray(botIds) ||
        botIds.length === 0 ||
        botIds.length > MOVE_BOTS_MAX ||
        new Set(botIds).size !== botIds.length
      )
        throw new Error("invalid bots");
      return { type: "moveBots", botIds: botIds.map((each) => id(each, "bot id")) };
    }
    case "moveAllow": {
      const bots = command.bots as number;
      if (!Number.isSafeInteger(bots) || bots < 1 || bots > MOVE_BOTS_MAX)
        throw new Error("invalid bots");
      return {
        type: "moveAllow",
        machineId: id(command.machineId, "machine id"),
        bots,
        ...(command.linkId !== undefined && { linkId: id(command.linkId, "link id") }),
      };
    }
    case "answerJoin":
      if (typeof command.yes !== "boolean") throw new Error("invalid answer");
      return {
        type: "answerJoin",
        requestId: id(command.requestId, "request id"),
        yes: command.yes,
      };
    case "listPeople":
    case "listUnclaimedRoutines":
      return { type: command.type };
    case "personCode": {
      const person = record(command.person, "person");
      return {
        type: "personCode",
        person:
          person.personId === undefined
            ? {
                name: shortText(person.name, MAX_NAME_CHARS, "name"),
                role: oneOf(person.role, PERSON_ROLES, "role"),
              }
            : { personId: id(person.personId, "person") },
        ...(command.instead !== undefined && { instead: id(command.instead, "code") }),
      };
    }
    case "setPersonRole":
      return {
        type: "setPersonRole",
        personId: id(command.personId, "person"),
        role: oneOf(command.role, PERSON_ROLES, "role"),
      };
    case "cancelPersonCode":
      return { type: "cancelPersonCode", codeId: id(command.codeId, "code") };
    case "removePerson":
      return { type: "removePerson", personId: id(command.personId, "person") };
    case "setOwnerName":
      return { type: "setOwnerName", name: shortText(command.name, MAX_NAME_CHARS, "name") };
    case "claimRoutine":
      return {
        type: "claimRoutine",
        routineId: id(command.routineId, "routine"),
        mark: id(command.mark, "routine's mark"),
      };
    case "answerComputerAsk":
      if (typeof command.yes !== "boolean") throw new Error("invalid answer");
      return {
        type: "answerComputerAsk",
        askId: id(command.askId, "question id"),
        yes: command.yes,
      };
    case "machineConnectAgain":
      return {
        type: command.type,
        ...byOf(command.by),
        ...trustOf(command.trust),
        ...(command.cancel === true ? { cancel: true as const } : {}),
        ...(command.newKey === true ? { newKey: true as const } : {}),
        ...(command.homeId === undefined
          ? {}
          : { homeId: shortText(command.homeId, MAX_ID_CHARS, "home") }),
      };
    case "machineVerify": {
      const key = count(command.key, Number.MAX_SAFE_INTEGER, "check key");
      if (command.homeId === undefined)
        return {
          type: command.type,
          key,
          target: shortText(command.target, MAX_SSH_NAME_CHARS, "machine"),
        };
      return { type: command.type, key, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    }
    case "machineRemove":
    case "machineForget":
      if (command.homeId === undefined) return { type: command.type };
      return { type: command.type, homeId: shortText(command.homeId, MAX_ID_CHARS, "home") };
    case "machineUpdateEngine":
      return {
        type: command.type,
        homeId: shortText(command.homeId, MAX_ID_CHARS, "home"),
        ...(command.stops === true ? { stops: true as const } : {}),
      };
    case "machinesFound":
    case "workCode":
      return { type: command.type };
    case "workMachineRemove":
      return { type: command.type, machineId: id(command.machineId, "machine id") };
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
        ...(command.engineFiles !== undefined && {
          engineFiles: attachmentList(command.engineFiles, attachmentInfoOf),
        }),
        ...(command.replyToId !== undefined
          ? { replyToId: id(command.replyToId, "message id") }
          : {}),
        ...(command.app !== undefined && { app: id(command.app, "app id") }),
        ...(command.quotes !== undefined && { quotes: replyQuotes(command.quotes) }),
        ...(command.sendId !== undefined && { sendId: id(command.sendId, "send id") }),
        ...(command.kept === true && { kept: true as const }),
        ...linkKeysOf(command.linkKeys),
        ...(command.handTo !== undefined && { handTo: id(command.handTo, "bot id") }),
        ...pastWeekLimitOf(command.pastWeekLimit),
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
      if (
        command.seen !== undefined &&
        (typeof command.seen !== "number" || !Number.isSafeInteger(command.seen))
      )
        throw new Error("invalid previous turn limit");
      return {
        type: "setTurnLimit",
        minutes: command.minutes,
        stamp: phoneStampOf(command.stamp),
        ...(command.seen !== undefined && { seen: command.seen }),
      };
    case "answerCopied":
      only(command, ["type", "here", "stamp"]);
      if (typeof command.here !== "boolean") throw new Error("invalid answer");
      return { type: command.type, here: command.here, stamp: phoneStampOf(command.stamp) };
    case "lookT3Code":
      only(command, ["type", "stamp"]);
      return { type: command.type, stamp: phoneStampOf(command.stamp) };
    case "setT3Code":
      only(command, ["type", "on", "stamp"]);
      return { type: command.type, on: flag(command.on), stamp: phoneStampOf(command.stamp) };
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
        ...(command.withoutApp !== undefined && { withoutApp: id(command.withoutApp, "app id") }),
        key: sessionKey(command.key),
        runId: id(command.runId, "run id"),
        ...(command.stamp !== undefined ? { stamp: gatewayStampOf(command.stamp) } : {}),
        ...pastWeekLimitOf(command.pastWeekLimit),
        ...asRunOf(command.asRun),
        ...retryOnOf(command.retryOn),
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
        ...(command.type === "takeBackMessage" && command.look === true && { look: true as const }),
        ...(command.type === "takeBackMessage" &&
          command.editId !== undefined && { editId: id(command.editId, "edit id") }),
        ...(command.type === "takeBackMessage" &&
          command.settling !== undefined && { settling: gatewayStampOf(command.settling) }),
        ...(command.type === "sendAgain" && {
          ...(command.withoutApp !== undefined && { withoutApp: id(command.withoutApp, "app id") }),
          ...pastWeekLimitOf(command.pastWeekLimit),
          ...asRunOf(command.asRun),
          ...retryOnOf(command.retryOn),
        }),
      };
    case "sendQueuedWith":
      return {
        type: command.type,
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
        account: id(command.account, "account"),
        ...(command.worksOn !== undefined && {
          worksOn: command.worksOn === null ? null : id(command.worksOn, "machine"),
        }),
      };
    case "findSent":
      return {
        type: "findSent",
        key: sessionKey(command.key),
        sendId: id(command.sendId, "send id"),
        ...(command.edit !== undefined && { edit: id(command.edit, "message id") }),
      };
    case "sendAtReset":
      return {
        type: "sendAtReset",
        key: sessionKey(command.key),
        runId: id(command.runId, "run id"),
        ...(command.cancel === true && { cancel: true as const }),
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
        ...pastWeekLimitOf(command.pastWeekLimit),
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
        ...(command.aside === true && { aside: true as const }),
        ...(command.kept === true && { kept: true as const }),
        ...linkKeysOf(command.linkKeys),
        ...pastWeekLimitOf(command.pastWeekLimit),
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
        ...(command.liveOnly === true && { liveOnly: true as const }),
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
      const read = command.readScope === undefined ? undefined : allowedAction(command.readScope);
      if (
        read &&
        (decision !== "allow-always" ||
          read.on !== undefined ||
          (read.kind !== "read_file" && read.kind !== "read_folder"))
      )
        throw new Error("invalid read scope");
      if (
        decision !== "allow-run" &&
        decision !== "allow-once" &&
        decision !== "allow-always" &&
        decision !== "deny"
      ) {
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
        ...(read && { readScope: read }),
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
        ...(command.runId === undefined ? {} : { runId: id(command.runId, "run id") }),
      };
    case "releaseAttachments":
    case "keepAttachments":
    case "storeAttachments":
    case "sweepAttachments": {
      const ids = command.attachmentIds;
      const most =
        command.type === "sweepAttachments" ? MAX_SWEPT_ATTACHMENTS : MAX_PENDING_ATTACHMENTS;
      if (!Array.isArray(ids) || ids.length > most) throw new Error("invalid attachments");
      return {
        type: command.type,
        attachmentIds: ids.map((each) => id(each, "attachment id")),
      };
    }
    case "readTeamEntries": {
      const { before, startedKey } = command;
      return {
        type: command.type,
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
        ...(before === undefined ? {} : { before: exchangePlace(before) }),
        ...(startedKey === undefined ? {} : { startedKey: sessionKey(startedKey) }),
      };
    }
    case "readTeamAsked":
      return {
        type: command.type,
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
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
        ...(command.spare === true ? { spare: true as const } : {}),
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
      if (
        command.way !== undefined &&
        command.way !== "up" &&
        command.way !== "down" &&
        command.way !== "newest"
      )
        throw new Error("invalid way");
      return {
        type: "loadEarlier",
        key: sessionKey(command.key),
        ...(command.way && { way: command.way }),
      };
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
    case "listHandedFiles": {
      const { after } = command;
      if (after != null && (typeof after !== "number" || !Number.isSafeInteger(after) || after < 1))
        throw new Error("invalid place");
      const named = command.named as Record<string, unknown> | null | undefined;
      return {
        type: "listHandedFiles",
        ...(after !== undefined && { after }),
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
        ...(named != null && {
          named: {
            title: id(named.title, "file name"),
            before: id(named.before, "message id"),
            ...(named.until !== undefined && { until: id(named.until, "message id") }),
          },
        }),
      };
    }
    case "readExchange": {
      const { before, startedKey } = command;
      return {
        type: "readExchange",
        key: sessionKey(command.key),
        botId: id(command.botId, "bot id"),
        stamp: gatewayStampOf(command.stamp),
        ...(before === undefined ? {} : { before: exchangePlace(before) }),
        ...(startedKey === undefined ? {} : { startedKey: sessionKey(startedKey) }),
      };
    }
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
    case "listProfileItems":
      return { type: command.type };
    case "changeMemoryItem":
    case "changeProfileItem": {
      const { text } = command;
      if (text !== null && (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES))
        throw new Error("The memory exceeds the edit limit.");
      const change = {
        id: id(command.id, "memory id"),
        text,
        stamp: gatewayStampOf(command.stamp),
      };
      return command.type === "changeProfileItem"
        ? { type: command.type, ...change }
        : { type: command.type, botId: botId(command.botId), ...change };
    }
    case "importMemoryNotes": {
      const value = command.notes;
      if (!Array.isArray(value) || !value.length || value.length > 200)
        throw new Error("Choose up to 200 notes.");
      const notes = value.map((entry: unknown) => {
        const note = record(entry, "note");
        return {
          name: shortText(note.name, 255, "file name"),
          text: shortText(note.text, 2000, "note"),
        };
      });
      if (utf8Length(JSON.stringify(notes)) > 48 * 1024)
        throw new Error("Choose fewer notes. The selection is over 48 KB.");
      return {
        type: command.type,
        botId: botId(command.botId),
        notes,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "undoMemoryImport":
      return {
        type: command.type,
        botId: botId(command.botId),
        undo: id(command.undo, "import"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "putMemoryItemBack": {
      const { text } = command;
      if (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES)
        throw new Error("The memory exceeds the edit limit.");
      return {
        type: command.type,
        botId: command.botId === null ? null : botId(command.botId),
        undo: id(command.undo, "removal"),
        text,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "shareMemoryItem":
    case "unshareMemoryItem": {
      const target = {
        teamId: id(command.teamId, "team"),
        entryId: id(command.entryId, "memory entry"),
        stamp: gatewayStampOf(command.stamp),
      };
      return command.type === "unshareMemoryItem"
        ? { type: command.type, ...target }
        : {
            type: command.type,
            ...target,
            botId: botId(command.botId),
            id: id(command.id, "memory id"),
            revision: id(command.revision, "memory revision"),
          };
    }
    case "removeMemoryItem":
    case "readMemoryItemSource":
    case "editMemoryItemSource": {
      const about = {
        botId: command.botId === null ? null : botId(command.botId),
        id: id(command.id, "memory id"),
        revision: id(command.revision, "memory revision"),
        ...(command.entryId === undefined ? {} : { entryId: id(command.entryId, "memory entry") }),
        stamp: gatewayStampOf(command.stamp),
      };
      if (command.type !== "editMemoryItemSource") return { type: command.type, ...about };
      const { text } = command;
      if (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES)
        throw new Error("The memory exceeds the edit limit.");
      return { type: command.type, ...about, text };
    }
    case "addProfileItem": {
      const { text } = command;
      if (typeof text !== "string" || utf8Length(text) > MAX_MEMORY_BYTES)
        throw new Error("The memory exceeds the edit limit.");
      return {
        type: command.type,
        text,
        ...(command.typed === true && { typed: true }),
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
        ...(command.typed === true && { typed: true }),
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
    case "branchTask":
      return {
        type: "branchTask",
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message id"),
      };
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
      return { type: command.type, botId: botId(command.botId) };
    case "missingTasks": {
      const { keys } = command;
      if (!Array.isArray(keys) || !keys.length || keys.length > 100)
        throw new Error("invalid tasks");
      return { type: command.type, keys: keys.map(sessionKey), stamp: phoneStampOf(command.stamp) };
    }
    case "listArchived": {
      const list = {
        type: command.type,
        botId: botId(command.botId),
        ...(command.stamp === undefined ? {} : { stamp: phoneStampOf(command.stamp) }),
      };
      if (command.after === undefined) return list;
      const after = asRecord(command.after);
      if (!after || !Number.isSafeInteger(after.archivedAt)) throw new Error("invalid place");
      const key = shortText(after.key, MAX_ID_CHARS, "task");
      return { ...list, after: { archivedAt: after.archivedAt as number, key } };
    }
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
      if (
        command.seen !== undefined &&
        (typeof command.seen !== "string" || command.seen.length > MAX_TASK_LABEL_CHARS)
      )
        throw new Error("invalid previous label");
      if (typeof command.label !== "string" || command.label.length > MAX_TASK_LABEL_CHARS)
        throw new Error("invalid label");
      return {
        type: "renameTask",
        key: sessionKey(command.key),
        ...(command.seen !== undefined && { seen: command.seen }),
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
    case "dismissSuggestions":
      return {
        type: command.type,
        key: sessionKey(command.key),
        messageId: id(command.messageId, "message"),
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
      if (command.opened !== undefined && flag(command.opened)) {
        const { unreadMarker, readThrough } = command;
        return {
          type: "markTask",
          key,
          unread,
          opened: true,
          ...(unreadMarker !== undefined && {
            unreadMarker: count(unreadMarker, Number.MAX_SAFE_INTEGER, "unread marker"),
          }),
          ...(readThrough !== undefined && {
            readThrough: count(readThrough, Number.MAX_SAFE_INTEGER, "read sequence"),
          }),
        };
      }
      return { type: "markTask", key, unread, opened: false, stamp: gatewayStampOf(command.stamp) };
    }
    case "archiveTask":
      return {
        type: "archiveTask",
        key: sessionKey(command.key),
        stop: flag(command.stop),
        stamp: gatewayStampOf(command.stamp),
      };
    case "waitingToSettle":
    case "readTaskDelete":
      return {
        type: command.type,
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
    case "deleteTask":
      return {
        type: "deleteTask",
        ...reviewedAppsIn(command),
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
        ...seenOf(command.seen),
      };
    case "archiveTasks":
      return {
        type: "archiveTasks",
        keys: manyKeysOf(command.keys),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreTasks":
      if (!Array.isArray(command.archived) || command.archived.length > MAX_TASKS_AT_ONCE)
        throw new Error("invalid task list");
      return {
        type: "restoreTasks",
        archived: command.archived.map((each: unknown) => {
          const { keys, at } = (each ?? {}) as Record<string, unknown>;
          return { keys: manyKeysOf(keys), at: count(at, Number.MAX_SAFE_INTEGER, "time") };
        }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreTask":
      return {
        type: command.type,
        key: sessionKey(command.key),
        ...(command.stamp === undefined ? {} : { stamp: gatewayStampOf(command.stamp) }),
      };
    case "stopMac":
      return {
        type: "stopMac",
        key: sessionKey(command.key),
        stamp: gatewayStampOf(command.stamp),
      };
    case "viewMac":
      if (typeof command.full !== "boolean") throw new Error("invalid view");
      return {
        type: "viewMac",
        key: sessionKey(command.key),
        full: command.full,
        ...(command.view === undefined ? {} : { view: shortText(command.view, 64, "view") }),
        ...(command.runId === undefined ? {} : { runId: id(command.runId, "run id") }),
        stamp: phoneStampOf(command.stamp),
      };
    case "controlMac": {
      if (typeof command.take !== "boolean") throw new Error("invalid control");
      const chat = command.chat === undefined ? undefined : record(command.chat, "local Mac chat");
      if (chat && (command.remote !== undefined || !command.take))
        throw new Error("invalid control");
      return {
        type: "controlMac",
        take: command.take,
        stamp: phoneStampOf(command.stamp),
        ...(command.remote === undefined ? {} : { remote: macTarget(command.remote) }),
        ...(chat && { chat: { key: sessionKey(chat.key), runId: id(chat.runId, "run id") } }),
      };
    }
    case "inputMac":
      return {
        type: "inputMac",
        remote: macTarget(command.remote),
        frameId: shortText(command.frameId, 64, "frame"),
        input: macInput(command.input),
        stamp: phoneStampOf(command.stamp),
      };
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
    case "readUsageHistory": {
      const range = USAGE_RANGES.find((each) => each === command.range);
      const timeZone = validTimeZone(command.timeZone);
      if (range === undefined || !timeZone) throw new Error("invalid usage range");
      return {
        type: "readUsageHistory",
        stamp: gatewayStampOf(command.stamp),
        range,
        timeZone,
      };
    }
    case "setGoogleAccess": {
      const { abilities, mode } = command;
      if (
        !Array.isArray(abilities) ||
        abilities.length === 0 ||
        abilities.length > GOOGLE_ABILITIES.length ||
        new Set(abilities).size !== abilities.length ||
        !abilities.every((each) => GOOGLE_ABILITIES.includes(each)) ||
        (mode !== "off" && mode !== "allow") ||
        (mode === "allow" && abilities.length !== 1)
      )
        throw new Error("invalid access");
      return {
        type: command.type,
        connectionId: id(command.connectionId, "account"),
        botId: botId(command.botId),
        abilities: [...abilities],
        mode,
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "setGoogleSend": {
      const { mode } = command;
      // Refused, never dropped: a request that names an ability or anything else is not this one.
      const fields = ["type", "connectionId", "botId", "mode", "reviewed", "stamp"];
      if (
        (mode !== "off" && mode !== "ask") ||
        !Object.keys(command).every((field) => fields.includes(field))
      )
        throw new Error("invalid access");
      return {
        type: command.type,
        connectionId: id(command.connectionId, "account"),
        botId: botId(command.botId),
        mode,
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "createBotTeam":
      return {
        type: command.type,
        team: botTeamSettings(command.team),
        ...botTeamPress(command.proposal),
        stamp: gatewayStampOf(command.stamp),
      };
    case "updateBotTeam":
      return {
        type: command.type,
        teamId: id(command.teamId, "team"),
        revision: count(command.revision, Number.MAX_SAFE_INTEGER, "revision"),
        team: botTeamSettings(command.team),
        ...botTeamPress(command.proposal),
        stamp: gatewayStampOf(command.stamp),
      };
    case "stopBotTeam":
      return { type: command.type, key: sessionKey(command.key) };
    case "pauseBotTeamHelper":
      return {
        type: command.type,
        teamId: id(command.teamId, "team"),
        botId: botId(command.botId),
        revision: count(command.revision, Number.MAX_SAFE_INTEGER, "revision"),
        paused: flag(command.paused),
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeBotTeam":
    case "restoreBotTeam":
    case "openBotTeamChat":
      return {
        type: command.type,
        teamId: id(command.teamId, "team"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeWidget":
      return {
        type: command.type,
        widgetId: id(command.widgetId, "widget"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "saveApp":
    case "openedApp":
    case "removeApp":
    case "readApp":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "restoreApp":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        ...(command.removedAt !== undefined && {
          removedAt: count(command.removedAt, Number.MAX_SAFE_INTEGER, "removal time"),
        }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "purgeApp":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        removedAt: count(command.removedAt, Number.MAX_SAFE_INTEGER, "removal time"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "listRemovedApps":
      return { type: command.type, stamp: gatewayStampOf(command.stamp) };
    case "savePageAsApp":
      return {
        type: command.type,
        key: sessionKey(command.key),
        artifactId: id(command.artifactId, "page"),
        values: givenValues(command.values),
        stamp: gatewayStampOf(command.stamp),
      };
    case "renameApp":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        ...appLook(command),
        stamp: gatewayStampOf(command.stamp),
      };
    case "pinApp":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        pinned: flag(command.pinned),
        stamp: gatewayStampOf(command.stamp),
      };
    case "writeApp": {
      const ops = appOpsOf(command.ops);
      if (ops === null) throw new Error("invalid app write");
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        writeId: id(command.writeId, "write"),
        ...appPairing(command.pairingId),
        ops,
        stamp: gatewayStampOf(command.stamp),
      };
    }
    case "setAppValues":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        writeId: id(command.writeId, "write"),
        ...appPairing(command.pairingId),
        was: givenValues(command.was),
        set: givenValues(command.set),
        stamp: gatewayStampOf(command.stamp),
      };
    case "undoAppChange":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        change: count(command.change, Number.MAX_SAFE_INTEGER, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "useAppVersion":
    case "setAsideAppVersion":
      return {
        type: command.type,
        ...(command.type === "useAppVersion" &&
          command.proposalOnly === true && { proposalOnly: true as const }),
        appId: id(command.appId, "app"),
        n: count(command.n, Number.MAX_SAFE_INTEGER, "version"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "setAppAccess":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        botId: botId(command.botId),
        level: oneOf(command.level, ["none", "read", "change"] as const, "access"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readAppSource":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        ...(command.n === undefined
          ? {}
          : { n: count(command.n, Number.MAX_SAFE_INTEGER, "version") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "exportApp":
    case "readAppRecords":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        ...(command.after === undefined ? {} : { after: id(command.after, "place") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readAppChanges":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        after: count(command.after, Number.MAX_SAFE_INTEGER, "change"),
        stamp: gatewayStampOf(command.stamp),
      };
    case "readAppActivity":
      return {
        type: command.type,
        appId: id(command.appId, "app"),
        ...(command.before === undefined
          ? {}
          : { before: count(command.before, Number.MAX_SAFE_INTEGER, "change") }),
        stamp: gatewayStampOf(command.stamp),
      };
    case "removeGoogleAccess": {
      // Refused, never dropped: one that names an ability, a mode or anything else is not this one.
      const fields = ["type", "connectionId", "botId", "reviewed", "stamp"];
      if (!Object.keys(command).every((field) => fields.includes(field)))
        throw new Error("invalid access");
      return {
        type: command.type,
        connectionId: id(command.connectionId, "account"),
        botId: botId(command.botId),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "googleSignIn":
      only(command, ["type", "stamp", "ask"]);
      return {
        type: command.type,
        stamp: phoneStampOf(command.stamp),
        ask: signInAsk(command.ask),
      };
    case "googleSignInCancel":
      only(command, ["type", "stamp"]);
      return { type: command.type, stamp: phoneStampOf(command.stamp) };
    case "googleRemovalAsk":
      only(command, ["type", "stamp", "connectionId", "action", "reviewed"]);
      return {
        type: command.type,
        stamp: phoneStampOf(command.stamp),
        connectionId: id(command.connectionId, "account"),
        action: oneOf(command.action, ["disconnect", "forget"] as const, "removal"),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
      };
    case "googleRemovalAnswer":
      only(command, ["type", "id", "yes"]);
      return {
        type: command.type,
        id: id(command.id, "question"),
        yes: flag(command.yes),
      };
    case "readGoogleActivity":
    case "readGoogleSendActivity":
      return {
        type: command.type,
        connectionId: command.connectionId === null ? null : id(command.connectionId, "account"),
        since: count(command.since, Number.MAX_SAFE_INTEGER, "since"),
        stamp: phoneStampOf(command.stamp),
      };
    case "startServiceLink":
      only(command, ["type", "service", "stamp"]);
      return {
        type: command.type,
        service: oneOf(command.service, CHAT_SERVICES, "service"),
        stamp: phoneStampOf(command.stamp),
      };
    case "cancelServiceLink":
      only(command, ["type", "linkingId", "stamp"]);
      return {
        type: command.type,
        linkingId: id(command.linkingId, "linking"),
        stamp: phoneStampOf(command.stamp),
      };
    case "confirmServiceLink": {
      only(command, [
        "type",
        "request",
        "placeId",
        "botId",
        "replaces",
        "instead",
        "reviewed",
        "stamp",
      ]);
      return {
        type: command.type,
        request: id(command.request, "request"),
        placeId: id(command.placeId, "place"),
        botId: botId(command.botId),
        replaces: command.replaces === null ? null : id(command.replaces, "link"),
        ...(command.instead === true && { instead: true as const }),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "changeServiceLinkBot":
      only(command, ["type", "linkId", "botId", "reviewed", "stamp"]);
      return {
        type: command.type,
        linkId: id(command.linkId, "link"),
        botId: botId(command.botId),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    case "setServiceLinkUse":
    case "setServiceLinkRead":
      only(command, ["type", "linkId", "on", "reviewed", "stamp"]);
      if (typeof command.on !== "boolean") throw new Error("invalid link");
      return {
        type: command.type,
        linkId: id(command.linkId, "link"),
        on: command.on,
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    case "linkServiceChannel":
    case "readServiceChannels":
      only(command, ["type", "linkId", "stamp"]);
      return {
        type: command.type,
        linkId: id(command.linkId, "link"),
        stamp: phoneStampOf(command.stamp),
      };
    case "changeServiceLinkPlace":
      only(command, ["type", "linkId", "placeId", "reviewed", "stamp"]);
      return {
        type: command.type,
        linkId: id(command.linkId, "link"),
        placeId: id(command.placeId, "place"),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    case "retryServiceLinks":
      only(command, ["type", "stamp"]);
      return { type: command.type, stamp: phoneStampOf(command.stamp) };
    case "unlinkService":
      only(command, ["type", "linkId", "reviewed", "stamp"]);
      return {
        type: command.type,
        linkId: id(command.linkId, "link"),
        reviewed: count(command.reviewed, Number.MAX_SAFE_INTEGER, "reviewed"),
        stamp: phoneStampOf(command.stamp),
      };
    case "readServiceWaits":
      only(command, ["type", "key", "stamp"]);
      return {
        type: command.type,
        key: sessionKey(command.key),
        stamp: phoneStampOf(command.stamp),
      };
    case "decideServiceWait": {
      only(command, ["type", "seq", "decision", "digest", "stamp"]);
      const decision = oneOf(command.decision, SERVICE_WAIT_DECISIONS, "decision");
      // A Post names what it was pressed under, and nothing else does.
      if ((decision === "post") !== (command.digest !== null)) throw new Error("invalid digest");
      return {
        type: command.type,
        seq: count(command.seq, Number.MAX_SAFE_INTEGER, "message"),
        decision,
        digest: command.digest === null ? null : id(command.digest, "digest"),
        stamp: phoneStampOf(command.stamp),
      };
    }
    case "changeBudget":
      return { type: "changeBudget", change: budgetChange(command.change) };
    case "refreshUsage":
    case "listRoutines":
      return { type: command.type };
    case "saveAnswer":
      return {
        type: command.type,
        messageId: id(command.messageId, "message id"),
        ...(flag(command.saved)
          ? { saved: true as const }
          : { saved: false as const, saveId: id(command.saveId, "save id") }),
        stamp: phoneStampOf(command.stamp),
      };
    case "readSavedAnswers":
      return {
        type: command.type,
        ...(command.messageId === undefined
          ? {}
          : { messageId: id(command.messageId, "message id") }),
        ...(command.after === undefined ? {} : { after: searchedTo(command.after) }),
        ...(command.offset === undefined
          ? {}
          : { offset: count(command.offset, 0x7fffffff, "answer offset") }),
        stamp: phoneStampOf(command.stamp),
      };
    case "searchMessages":
      if (
        command.settledAfter !== undefined &&
        (command.settled !== true || command.botId !== null || command.after !== undefined)
      )
        throw new Error("invalid search");
      return {
        type: "searchMessages",
        query: searchQuery(command.query),
        botId: command.botId === null ? null : botId(command.botId),
        ...(command.readsOn === true && { readsOn: true }),
        ...(command.settled === true && { settled: true }),
        ...(command.after === undefined ? {} : { after: searchedTo(command.after) }),
        ...(command.settledAfter === undefined
          ? {}
          : { settledAfter: searchedTo(command.settledAfter) }),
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
    case "readBotCopy":
    case "readBotExport":
      return { type: command.type, botId: botId(command.botId), ...copyOriginOf(command.source) };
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
        ...(command.commandId === undefined
          ? {}
          : { commandId: id(command.commandId, "create command") }),
        ...(command.again === true ? { again: true as const } : {}),
        ...(command.runsOn === undefined ? {} : { runsOn: runsOnOf(command.runsOn) }),
        ...(command.permissions === undefined
          ? {}
          : { permissions: oneOf(command.permissions, ["full"] as const, "permissions") }),
        job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job"),
        ...(command.references === true ? { references: true as const } : {}),
      };
    case "duplicateBot": {
      if (!Array.isArray(command.copy) || command.copy.length > COPY_ITEMS.length)
        throw new Error("invalid copy");
      const copy = command.copy.map((each) => oneOf(each, COPY_ITEMS, "copy"));
      return {
        type: "duplicateBot",
        ...(command.worksOn === undefined ? {} : { worksOn: id(command.worksOn, "machine") }),
        botId: botId(command.botId),
        ...copyOriginOf(command.source),
        stamp: readStampOf(command.stamp),
        name: shortText(command.name, MAX_SHOWN_NAME_CHARS, "name"),
        copy: [...new Set(copy)],
        ...(command.account === undefined
          ? {}
          : { account: nullable(command.account, (v) => id(v, "account")) }),
        job: shortText(command.job, MAX_BOT_JOB_CHARS * 4, "job"),
        ...(command.commandId === undefined
          ? {}
          : { commandId: id(command.commandId, "create command") }),
      };
    }
    case "checkBotCopy":
      return { type: "checkBotCopy", plan: copyPlan(command.plan) };
    case "retryBotCopy":
      return { type: "retryBotCopy", plan: copyPlan(command.plan) };
    case "readBotMade":
      return {
        type: "readBotMade",
        commandId: id(command.commandId, "create command"),
        stamp: gatewayStampOf(command.stamp),
        ...(command.copyOf === undefined ? {} : { copyOf: botId(command.copyOf) }),
      };
    case "giveBotFiles":
      return {
        type: "giveBotFiles",
        commandId: id(command.commandId, "create command"),
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        attachmentId: id(command.attachmentId, "attachment id"),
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
        ...seenOf(command.seen),
      };
    case "finishBotDelete":
    case "restoreBot":
      return {
        type: command.type,
        botId: botId(command.botId),
        stamp: gatewayStampOf(command.stamp),
        ...(command.later === true && { later: true as const }),
      };
    default:
      throw new Error("unknown command");
  }
}

/** The page where Slack or Discord is allowed. The browser comes back with `request` and a code. */
export type ServicePage = {
  url: string;
  request: string;
  service: ChatServiceName;
  /** The id of the engine that began it, where the question that follows stands. */
  engine: string;
  /**
   * Where the engine last said it stands: `waiting` for the browser, also while the engine can't be
   * reached; `on`, past that; `over`, with nothing linked, or another in its place.
   */
  stands(): "waiting" | "on" | "over";
  /** Goes to the engine that began it, from the device that did. */
  finish(code: string): Promise<void>;
};

export type BridgePolicy = {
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
  /**
   * Opens the page in the person's browser, and takes the browser's way back. A host that can't
   * gives none, and starts no linking.
   */
  openService?: (page: ServicePage) => void | Promise<void>;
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
  /**
   * The window is put away (#4760): nobody reads what it holds open, so a reply there is left
   * unread, until it is back. A session that can't say so leaves it as it is.
   */
  away?(on: boolean): void;
  /**
   * Somebody is at the chat of this open task, or, with null, at none (#5276): the same person's
   * phones aren't told of its answer meanwhile. The host says it again while it is so. A session
   * that can't say so leaves the phones as they are.
   */
  present?(key: string | null): void;
  dispose(): void;
};

/** The refusal of a reread from a view that doesn't hold the task, so the view can open it instead. */
export const NOT_OPEN_IN_VIEW = "That task isn't open in this view.";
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
