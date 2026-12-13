// `BridgeResultFor` is a lookup by command type, so its depth does not grow with the number of
// commands. These checks are the type checker's: each `expectTypeOf` line fails to compile when
// its rule is broken.

import { describe, expectTypeOf, it } from "vitest";
import type { FolderRemoval } from "../src/accounts.ts";
import type { BridgeCommand, BridgeResultByType, BridgeResultFor } from "../src/bridge.ts";
import type {
  ApprovalsFile,
  ArchiveResult,
  ArchivedList,
  AttachmentInfo,
  BotCopyOutcome,
  BotCopySource,
  BotDeleteOutcome,
  BotDeleteRead,
  BotExportRead,
  BotGuidesAnswer,
  BotRoutines,
  BotVoiceAnswer,
  BudgetRoutine,
  CalendarRuns,
  ChatFileRead,
  ChatPictureRead,
  CheckInRead,
  CheckoutDiff,
  ComputerFrame,
  ComputerUseChange,
  ConfigSave,
  CopyPlan,
  CreatedBot,
  DeviceDecision,
  DeviceListRead,
  FileRead,
  FileSearch,
  GatewayHooks,
  GatewayStamp,
  HandedFileList,
  ImportModelCheck,
  InstructionRead,
  InstructionWrite,
  MachineFacts,
  MachinesView,
  MemoryDocument,
  MemoryList,
  MenuRow,
  MessageSearch,
  ModelList,
  ModelRefresh,
  PhoneCodeAnswer,
  PhoneCodeRead,
  PhoneCodeRemoval,
  PlacementPart,
  PlacementParts,
  ProviderLimits,
  Routine,
  RoutineRemove,
  RoutineRunNow,
  RoutineRuns,
  RoutineSaveCheck,
  RoutineSearch,
  RoutineWrite,
  RunConversation,
  RunRawRead,
  SentPictureRead,
  SettingChange,
  SettingsSearch,
  SetupCodeAnswer,
  SetupCodeRead,
  StepRead,
  TaskFileList,
  TaskModelReceipt,
  TaskModels,
  TranscriptItem,
  UsageBusy,
  UsageReport,
  WorkspacePage,
} from "../src/index.ts";

/** True only when `A` and `B` are the same type (not merely assignable either way). */
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// The chain of conditional types `BridgeResultFor` was before it became a lookup, kept here as it
// stood, and the command types it answered for. A command added later is not compared with it.

type ChainResultByType = {
  searchGatewaySettings: SettingsSearch;
  changeGatewaySetting: SettingChange;
  listTaskModels: TaskModels;
  setTaskModel: TaskModelReceipt;
  readBotInstructions: InstructionRead[];
  writeBotInstruction: InstructionWrite;
};

type ChainResultFor<C extends BridgeCommand> = C extends {
  type: keyof ChainResultByType;
}
  ? ChainResultByType[C["type"]]
  : ChainDevices<C>;

type ChainDevices<C extends BridgeCommand> = C extends {
  type: "approveDevice" | "approveMoreAccess" | "refuseDevice";
}
  ? DeviceDecision
  : C extends { type: "takeDevicePrompt" }
    ? { taken: boolean }
    : C extends { type: "readDeviceRequests" }
      ? DeviceListRead
      : C extends { type: "makePhoneCode" }
        ? PhoneCodeAnswer
        : C extends { type: "readPhoneCodeUse" }
          ? PhoneCodeRead
          : C extends { type: "removePhoneCodeDevice" }
            ? PhoneCodeRemoval
            : C extends { type: "setupReadCode" }
              ? SetupCodeRead
              : C extends { type: "setupConnectCode" | "setupCancelCode" }
                ? SetupCodeAnswer
                : ChainStart<C>;

type ChainStart<C extends BridgeCommand> = C extends { type: "changeNotRunComputerUse" }
  ? ComputerUseChange
  : C extends { type: "readBotExport" }
    ? BotExportRead
    : C extends { type: "checkBotImport" }
      ? ImportModelCheck
      : C extends { type: "importBot" }
        ? BotCopyOutcome
        : C extends { type: "readBotCopy" }
          ? BotCopySource
          : C extends { type: "duplicateBot" | "findBotCopy" }
            ? BotCopyOutcome
            : C extends { type: "checkBotCopy" | "retryBotCopy" }
              ? CopyPlan
              : C extends { type: "readBotDelete" }
                ? BotDeleteRead
                : C extends { type: "deleteBot" }
                  ? BotDeleteOutcome
                  : C extends { type: "undoSkillChange" }
                    ? { undone: boolean }
                    : C extends { type: "attachLibrarySkill" }
                      ? { command: string | null }
                      : C extends { type: "detachLibrarySkill" }
                        ? { detached: boolean }
                        : ChainRest<C>;

type ChainRest<C extends BridgeCommand> = C extends { type: "sendMessage" }
  ? { messageId: string }
  : C extends { type: "sendSetupMessage" }
    ? { messageId: string; sent?: false }
    : C extends { type: "readBotJob" }
      ? { job: string | null; stamp: GatewayStamp }
      : C extends { type: "setBotJob" }
        ? { job: string }
        : C extends { type: "sendAgain" }
          ? { messageId: string }
          : C extends { type: "takeBackMessage" }
            ? { text: string; attachments: AttachmentInfo[]; links?: string[] }
            : C extends { type: "createTask" }
              ? { key: string }
              : C extends { type: "readStepRaw" }
                ? StepRead | null
                : C extends { type: "readRunRaw" }
                  ? RunRawRead | null
                  : C extends { type: "readApprovalText" }
                    ? { text: Record<string, string | string[] | null>; digest: string }
                    : C extends { type: "readHistoryItem" }
                      ? TranscriptItem | null
                      : C extends { type: "retryCreation" }
                        ? { key: string }
                        : C extends {
                              type: "createRoutine" | "updateRoutine" | "setRoutineEnabled";
                            }
                          ? RoutineWrite
                          : C extends { type: "readRoutine" }
                            ? Routine | null
                            : C extends { type: "runRoutineNow" }
                              ? RoutineRunNow
                              : C extends { type: "removeRoutine" }
                                ? RoutineRemove
                                : C extends { type: "readGatewayHooks" }
                                  ? GatewayHooks | null
                                  : C extends { type: "readBotRoutines" }
                                    ? BotRoutines
                                    : C extends { type: "readRoutineRuns" }
                                      ? RoutineRuns
                                      : C extends { type: "readCalendarRuns" }
                                        ? CalendarRuns
                                        : C extends { type: "readRunConversation" }
                                          ? RunConversation
                                          : C extends { type: "listTaskFiles" }
                                            ? TaskFileList
                                            : C extends { type: "listHandedFiles" }
                                              ? HandedFileList
                                              : C extends {
                                                    type: "readTaskFile" | "readWorkspaceFile";
                                                  }
                                                ? FileRead
                                                : C extends { type: "listWorkspace" }
                                                  ? WorkspacePage
                                                  : C extends { type: "readCheckoutDiff" }
                                                    ? CheckoutDiff
                                                    : C extends { type: "readFileChunk" }
                                                      ? { data: string }
                                                      : C extends { type: "cancelSignIn" }
                                                        ? { cancelled: boolean }
                                                        : C extends { type: "dismissSignIn" }
                                                          ? { dismissed: boolean }
                                                          : C extends { type: "setBotPicture" }
                                                            ? { confirmed: boolean }
                                                            : C extends { type: "setBotLabel" }
                                                              ? {
                                                                  label: string | null;
                                                                  confirmed: boolean;
                                                                }
                                                              : C extends {
                                                                    type: "loadModelCatalog";
                                                                  }
                                                                ? ModelList
                                                                : C extends {
                                                                      type: "refreshModels";
                                                                    }
                                                                  ? ModelRefresh
                                                                  : C extends { type: "saveApiKey" }
                                                                    ? { profileId: string | null }
                                                                    : C extends {
                                                                          type:
                                                                            | "createBot"
                                                                            | "finishBot";
                                                                        }
                                                                      ? CreatedBot
                                                                      : C extends {
                                                                            type:
                                                                              | "newTask"
                                                                              | "newMainTask";
                                                                          }
                                                                        ? { key: string }
                                                                        : C extends {
                                                                              type: "archiveTask";
                                                                            }
                                                                          ? ArchiveResult
                                                                          : C extends {
                                                                                type: "listArchived";
                                                                              }
                                                                            ? ArchivedList
                                                                            : C extends {
                                                                                  type: "readComposerMenu";
                                                                                }
                                                                              ? MenuRow[]
                                                                              : C extends {
                                                                                    type: "readUsage";
                                                                                  }
                                                                                ? | UsageReport
                                                                                  | UsageBusy
                                                                                : C extends {
                                                                                      type: "listRoutines";
                                                                                    }
                                                                                  ? BudgetRoutine[]
                                                                                  : C extends {
                                                                                        type: "searchMessages";
                                                                                      }
                                                                                    ? MessageSearch
                                                                                    : C extends {
                                                                                          type: "searchRoutines";
                                                                                        }
                                                                                      ? RoutineSearch
                                                                                      : C extends {
                                                                                            type: "searchFiles";
                                                                                          }
                                                                                        ? FileSearch
                                                                                        : C extends {
                                                                                              type: "readPlacement";
                                                                                              part: infer P extends
                                                                                                PlacementPart;
                                                                                            }
                                                                                          ? PlacementParts[P]
                                                                                          : C extends {
                                                                                                type: "readMachines";
                                                                                              }
                                                                                            ? MachinesView
                                                                                            : C extends {
                                                                                                  type: "setCommandMachine";
                                                                                                }
                                                                                              ? ConfigSave
                                                                                              : C extends {
                                                                                                    type: "setBotWorkspace";
                                                                                                  }
                                                                                                ? {
                                                                                                    workspace:
                                                                                                      | string
                                                                                                      | null;
                                                                                                    asTyped: boolean;
                                                                                                  }
                                                                                                : C extends {
                                                                                                      type: "setMachineDefaults";
                                                                                                    }
                                                                                                  ? ApprovalsFile
                                                                                                  : C extends {
                                                                                                        type: "computerShow";
                                                                                                      }
                                                                                                    ? {
                                                                                                        viewer: string;
                                                                                                      }
                                                                                                    : C extends {
                                                                                                          type: "computerFrame";
                                                                                                        }
                                                                                                      ? ComputerFrame | null
                                                                                                      : C extends {
                                                                                                            type: "computerInput";
                                                                                                          }
                                                                                                        ? {
                                                                                                            sent: boolean;
                                                                                                          }
                                                                                                        : C extends {
                                                                                                              type: "readMachine";
                                                                                                            }
                                                                                                          ? MachineFacts
                                                                                                          : C extends {
                                                                                                                type: "refreshCheckIns";
                                                                                                                botId: string;
                                                                                                              }
                                                                                                            ? CheckInRead | null
                                                                                                            : C extends {
                                                                                                                  type: "listMemory";
                                                                                                                }
                                                                                                              ? MemoryList
                                                                                                              : C extends {
                                                                                                                    type:
                                                                                                                      | "readBotVoice"
                                                                                                                      | "setBotVoice";
                                                                                                                  }
                                                                                                                ? BotVoiceAnswer
                                                                                                                : C extends {
                                                                                                                      type: "readBotGuides";
                                                                                                                    }
                                                                                                                  ? BotGuidesAnswer
                                                                                                                  : C extends {
                                                                                                                        type: "readMemory";
                                                                                                                      }
                                                                                                                    ? MemoryDocument
                                                                                                                    : C extends {
                                                                                                                          type:
                                                                                                                            | "checkRoutineCreate"
                                                                                                                            | "checkRoutineUpdate";
                                                                                                                        }
                                                                                                                      ? RoutineSaveCheck
                                                                                                                      : C extends {
                                                                                                                            type: "readChatPicture";
                                                                                                                          }
                                                                                                                        ? ChatPictureRead
                                                                                                                        : C extends {
                                                                                                                              type: "readSentPicture";
                                                                                                                            }
                                                                                                                          ? SentPictureRead
                                                                                                                          : C extends {
                                                                                                                                type: "readChatFile";
                                                                                                                              }
                                                                                                                            ? ChatFileRead
                                                                                                                            : C extends {
                                                                                                                                  type: "readUsageLimits";
                                                                                                                                }
                                                                                                                              ? ProviderLimits
                                                                                                                              : void;

type TypeBefore =
  | "connect"
  | "connectDevGateway"
  | "disconnect"
  | "nameGateway"
  | "setupLook"
  | "setupCancel"
  | "setupConnect"
  | "setupStart"
  | "setupReset"
  | "setupReadCode"
  | "setupConnectCode"
  | "setupCancelCode"
  | "setupInstall"
  | "suspend"
  | "retry"
  | "openSession"
  | "closeSession"
  | "reloadSession"
  | "requestAccess"
  | "requestFullControl"
  | "dismissFullControl"
  | "sendMessage"
  | "setReaction"
  | "setTurnLimit"
  | "readBotVoice"
  | "setBotVoice"
  | "readBotGuides"
  | "undoSkillChange"
  | "setShowChannelChats"
  | "setShowOtherToolSessions"
  | "setShowGatewayBot"
  | "readComposerMenu"
  | "attachLibrarySkill"
  | "detachLibrarySkill"
  | "retryMessage"
  | "deleteMessage"
  | "cancelQueued"
  | "sendQueuedNow"
  | "takeBackMessage"
  | "unlinkThread"
  | "sendAgain"
  | "retryNotRun"
  | "dismissNotRun"
  | "changeNotRunComputerUse"
  | "createTask"
  | "stopRun"
  | "answerQuestion"
  | "dismissQuestion"
  | "resolveApproval"
  | "readApprovalText"
  | "checkApproval"
  | "readHistoryItem"
  | "readStepRaw"
  | "readRunRaw"
  | "releaseAttachments"
  | "retryCreation"
  | "dismissCreation"
  | "listTaskFiles"
  | "listHandedFiles"
  | "readTaskFile"
  | "listMemory"
  | "readMemory"
  | "writeMemory"
  | "listWorkspace"
  | "readWorkspaceFile"
  | "readCheckoutDiff"
  | "readChatPicture"
  | "readChatFile"
  | "readSentPicture"
  | "readFileChunk"
  | "releaseFile"
  | "refreshRoutines"
  | "readBotRoutines"
  | "readRoutineRuns"
  | "readCalendarRuns"
  | "readRunConversation"
  | "createRoutine"
  | "checkRoutineCreate"
  | "checkRoutineUpdate"
  | "readRoutine"
  | "updateRoutine"
  | "setRoutineEnabled"
  | "runRoutineNow"
  | "removeRoutine"
  | "readGatewayHooks"
  | "refreshAccounts"
  | "loadModelCatalog"
  | "refreshModels"
  | "checkLock"
  | "startSignIn"
  | "answerSignIn"
  | "cancelSignIn"
  | "dismissSignIn"
  | "recheckSignIn"
  | "chooseSignInAccount"
  | "saveApiKey"
  | "setAccountLabel"
  | "createBot"
  | "dismissBotCreation"
  | "sendSetupMessage"
  | "undoNewBot"
  | "dismissNewBot"
  | "readBotJob"
  | "setBotJob"
  | "finishBot"
  | "changeBotAccount"
  | "setBotModel"
  | "removeBotFallbacks"
  | "setModelDefaults"
  | "putBackModelDefaults"
  | "changeGatewaySetting"
  | "saveGatewaySettings"
  | "searchGatewaySettings"
  | "discardGatewaySettings"
  | "settleGatewaySetting"
  | "putBackModel"
  | "setBotEffort"
  | "allowBotModel"
  | "undoModelAllowed"
  | "clearBotOrder"
  | "undoBotName"
  | "dismissBotName"
  | "renameBot"
  | "setBotLabel"
  | "readBotInstructions"
  | "writeBotInstruction"
  | "startOpenClawUpdate"
  | "dismissOpenClawUpdate"
  | "checkOpenClawUpdate"
  | "releaseOpenClawUpdateHold"
  | "setBotPicture"
  | "refreshCheckIns"
  | "saveCheckIn"
  | "dismissCheckInSave"
  | "newTask"
  | "newMainTask"
  | "listTaskModels"
  | "setTaskModel"
  | "renameTask"
  | "pinTask"
  | "markTask"
  | "archiveTask"
  | "restoreTask"
  | "deleteTask"
  | "listArchived"
  | "changeSidebar"
  | "computerShow"
  | "computerLeave"
  | "computerTabs"
  | "computerChoose"
  | "computerWatch"
  | "computerStopWatching"
  | "computerFrame"
  | "computerTake"
  | "computerCancelTake"
  | "computerInput"
  | "computerRelease"
  | "computerCheck"
  | "computerDismiss"
  | "computerStopTask"
  | "readMachine"
  | "readUsage"
  | "readUsageLimits"
  | "changeBudget"
  | "refreshUsage"
  | "listRoutines"
  | "searchMessages"
  | "searchRoutines"
  | "searchFiles"
  | "readPlacement"
  | "readMachines"
  | "setCommandMachine"
  | "setBotWorkspace"
  | "setMachineDefaults"
  | "renameMachine"
  | "removeMachine"
  | "renameDevice"
  | "removeDevice"
  | "makePhoneCode"
  | "readPhoneCodeUse"
  | "removePhoneCodeDevice"
  | "readDeviceRequests"
  | "takeDevicePrompt"
  | "approveDevice"
  | "approveMoreAccess"
  | "refuseDevice"
  | "readBotDelete"
  | "deleteBot"
  | "readBotCopy"
  | "duplicateBot"
  | "checkBotCopy"
  | "retryBotCopy"
  | "findBotCopy"
  | "readBotExport"
  | "checkBotImport"
  | "importBot";

/** The commands among `C` whose answer is not the chain's. */
type Changed<C> = C extends BridgeCommand
  ? Same<BridgeResultFor<C>, ChainResultFor<C>> extends true
    ? never
    : C
  : never;

/** One `readPlacement` for each part. */
type PlacementCommand<P> = P extends PlacementPart
  ? { type: "readPlacement"; botId: string; part: P }
  : never;

/** The two commands whose answer reads more than `type`, as a caller narrows them. */
type Narrowed = { type: "refreshCheckIns"; botId: string } | PlacementCommand<PlacementPart>;

describe("BridgeResultFor", () => {
  it("answers every command as the chain of conditional types did", () => {
    expectTypeOf<
      Changed<Extract<BridgeCommand, { type: TypeBefore }> | Narrowed>
    >().toEqualTypeOf<never>();
  });

  it("answers a removed account with what became of its folder, on the engine", () => {
    expectTypeOf<
      BridgeResultFor<Extract<BridgeCommand, { type: "disconnectAccount" }>>
    >().toEqualTypeOf<{ folder?: FolderRemoval } | void>();
  });

  it("has an entry for every command's type", () => {
    expectTypeOf<
      Exclude<BridgeCommand["type"], keyof BridgeResultByType<BridgeCommand>>
    >().toEqualTypeOf<never>();
  });
});
