// Every command is answered by this slice or refused with `NotAvailable`: never a silent nothing.
import type { BridgeCommand } from "@clawtrate/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ANSWERED,
  createEngineClient,
  createEngineSession,
  NotAvailable,
  type HostClient,
  type Kind,
} from "../src/index.ts";

/** Every kind of command: the type refuses this list when one is missing. */
// prettier-ignore
const EVERY: Record<Kind, 0> = {
  connect: 0, disconnect: 0, nameGateway: 0,
  otherComputerRead: 0, otherComputerConnect: 0, otherComputerCancel: 0, otherComputerUse: 0, otherComputerForget: 0, otherComputerSave: 0, otherComputerRename: 0,
  useBotHome: 0, retryBotHome: 0,
  backgroundEngineCheck: 0, backgroundEngineCancel: 0, backgroundEngineLook: 0, backgroundEngineLoginItems: 0, backgroundEngineStart: 0, backgroundEngineUpdate: 0, backgroundEngineLetIn: 0, backgroundEngineNewKey: 0, backgroundEngineBack: 0, backgroundEngineSharingOff: 0, backgroundEngineConnect: 0, backgroundEngineWithout: 0, backgroundEngineRemove: 0,
  otherComputerPhoneCode: 0, otherComputerLocalNetwork: 0, openFolderSettings: 0, phoneWifiCode: 0, phoneWifiOn: 0, phoneAddressCode: 0, phoneRemove: 0, sharingOff: 0, engineKeyRenew: 0, phoneTailscaleCode: 0, phoneTailscaleOff: 0, phoneTailscaleLook: 0, machinesFound: 0, machineAdd: 0,
  machineConnectAgain: 0, machineRemove: 0, machineForget: 0, machineUse: 0, machinePhoneRemove: 0, machineVerify: 0, machineUpdateEngine: 0,
  pairedDevices: 0, pairedDeviceRename: 0, pairedDeviceRemove: 0, pairedDeviceMark: 0,
  ownMark: 0, ownMarkCode: 0, ownMarkEnd: 0, ownMarkTerminal: 0, ownMarkDrop: 0, dismissDeviceMarked: 0, dismissNewEngine: 0, dismissDeviceJoined: 0, removeDeviceJoined: 0,
  workCode: 0, workMachineRemove: 0,
  moveBots: 0, moveAllow: 0, answerJoin: 0, answerComputerAsk: 0,
  listPeople: 0, personCode: 0, cancelPersonCode: 0, setPersonRole: 0, removePerson: 0, setOwnerName: 0, listUnclaimedRoutines: 0, claimRoutine: 0,
  suspend: 0, retry: 0, helpCheck: 0, helpRepair: 0, helpClose: 0, openSession: 0, closeSession: 0,
  reloadSession: 0, loadEarlier: 0, keepPlace: 0,
  sendMessage: 0, answerLateQuestion: 0, setReaction: 0, setTurnLimit: 0, answerCopied: 0, lookT3Code: 0, setT3Code: 0,
  undoSkillChange: 0,
  setShowChannelChats: 0,
  setShowGatewayBot: 0, readComposerMenu: 0, linkTasks: 0, attachLibrarySkill: 0,
  detachLibrarySkill: 0, retryMessage: 0, deleteMessage: 0, cancelQueued: 0, sendQueuedNow: 0, sendQueuedWith: 0,
  takeBackMessage: 0, findSent: 0, unlinkThread: 0, startCall: 0, endCall: 0, sendSpoken: 0, heard: 0,
  callFeedback: 0, sendAgain: 0, sendAtReset: 0, retryNotRun: 0, dismissNotRun: 0, changeNotRunComputerUse: 0,
  createTask: 0, stopRun: 0, answerQuestion: 0, dismissQuestion: 0, resolveApproval: 0,
  readApprovalText: 0, checkApproval: 0, readHistoryItem: 0, readStepRaw: 0, readRunRaw: 0,
  releaseAttachments: 0, keepAttachments: 0, storeAttachments: 0, sweepAttachments: 0, retryCreation: 0, dismissCreation: 0, listTaskFiles: 0,
  importMemoryNotes: 0, undoMemoryImport: 0,
  listHandedFiles: 0, readExchange: 0, readTeamEntries: 0, readTeamAsked: 0, readTaskFile: 0, listMemory: 0, listMemoryItems: 0, shareMemoryItem: 0, unshareMemoryItem: 0, readTurnContext: 0, changeMemoryItem: 0, readMemoryItemSource: 0, editMemoryItemSource: 0, removeMemoryItem: 0, putMemoryItemBack: 0, undoForgottenMemory: 0, readMemoryChange: 0, readRememberedEntry: 0, undoMemoryChange: 0, addMemoryItem: 0, listProfileItems: 0, changeProfileItem: 0, addProfileItem: 0, readMemory: 0, writeMemory: 0,
  listWorkspace: 0, readWorkspaceFile: 0, readCheckoutDiff: 0, readChatPicture: 0, readChatFile: 0,
  readSentPicture: 0, readFileChunk: 0, releaseFile: 0, refreshRoutines: 0, readBotRoutines: 0,
  readRoutineRuns: 0, readRoutineHistory: 0, readOldRuns: 0, readRoutineTeam: 0, confirmRoutineTeam: 0, readUnreadRoutines: 0, keepRoutine: 0, readCalendarRuns: 0, readRunConversation: 0, createRoutine: 0,
  checkRoutineCreate: 0, readRoutineFiles: 0, readMessageFiles: 0, addRoutineFile: 0, checkRoutineUpdate: 0, readRoutine: 0, updateRoutine: 0,
  setRoutineEnabled: 0, setRoutineSkip: 0, runRoutineNow: 0, removeRoutine: 0, restoreRoutine: 0,
  readTeamRoutine: 0, createTeamRoutine: 0,
  createBriefRoutine: 0, readRoutineCreate: 0, updateBriefRoutine: 0,
  refreshAccounts: 0, checkClaudeCode: 0, useClaudeCode: 0, undoClaudeCode: 0, claudeCodeMoves: 0,
  signInClaudeCode: 0, cancelClaudeCodeSignIn: 0, setUpClaudeCode: 0,
  claudeCodeSetUp: 0, findAccounts: 0, installAgent: 0, updateAgent: 0, useFreeModels: 0, resetFreeModels: 0, signInAgent: 0, stopAgentSignIn: 0, sendAgentSignInCode: 0,
  checkEngineUpdate: 0, updateEngine: 0, dismissEngineUpdate: 0,
  setGoogleAccess: 0, setGoogleSend: 0, removeGoogleAccess: 0, readGoogleActivity: 0, readGoogleSendActivity: 0,
  googleSignIn: 0, googleSignInCancel: 0, googleRemovalAsk: 0, googleRemovalAnswer: 0,
  startServiceLink: 0, linkServiceChannel: 0, cancelServiceLink: 0, confirmServiceLink: 0, changeServiceLinkBot: 0, setServiceLinkUse: 0, setServiceLinkRead: 0, readServiceChannels: 0, changeServiceLinkPlace: 0, retryServiceLinks: 0, unlinkService: 0,
  readServiceWaits: 0, decideServiceWait: 0,
  createBotTeam: 0, updateBotTeam: 0, pauseBotTeamHelper: 0, removeBotTeam: 0, restoreBotTeam: 0, openBotTeamChat: 0, stopBotTeam: 0,
  removeWidget: 0,
  saveApp: 0, savePageAsApp: 0, renameApp: 0, pinApp: 0, openedApp: 0, removeApp: 0, restoreApp: 0, purgeApp: 0, listRemovedApps: 0, writeApp: 0, setAppValues: 0, undoAppChange: 0,
  useAppVersion: 0, setAsideAppVersion: 0, setAppAccess: 0, readApp: 0, readAppSource: 0, readAppRecords: 0, exportApp: 0, readAppChanges: 0, readAppActivity: 0,
  askAgent: 0, stopAskingAgent: 0, listAskableSubscriptions: 0,
  importHomes: 0, importPreview: 0, importStart: 0, importStop: 0, importResult: 0, importUndo: 0,
  importStarted: 0, importSettle: 0, importRelease: 0,
  loadModelCatalog: 0, refreshModels: 0,
  startSignIn: 0, answerSignIn: 0, cancelSignIn: 0, dismissSignIn: 0, recheckSignIn: 0,
  chooseSignInAccount: 0, saveApiKey: 0, setAccountLabel: 0, disconnectAccount: 0, setNewBotsStart: 0, confirmAccountHome: 0, addSubscription: 0, previewBotFolder: 0, createBot: 0,
  dismissBotCreation: 0, sendSetupMessage: 0, undoNewBot: 0, dismissNewBot: 0, readBotJob: 0,
  setBotJob: 0, finishBot: 0, changeBotAccount: 0, setBotModel: 0, moveBot: 0, putBackModel: 0,
  setBotEffort: 0, setBotFastMode: 0, setBotPermissions: 0, setBotClosedTo: 0, setBotRunLimit: 0, readBotRuns: 0, setBotWeekLimit: 0, readBotWeek: 0, setBotComputer: 0, endTaskMac: 0, setBotMacLevel: 0, setBotUsesProfile: 0, setBotRules: 0, setBotAskFirst: 0, removeAllowedAction: 0, listKeptRules: 0, removeKeptRule: 0, allowBotModel: 0, undoModelAllowed: 0,
  undoBotName: 0, undoLearnedSkill: 0, undoRunsOn: 0, undoSubscriptionAdd: 0, undoBotSetting: 0, undoMacLevel: 0, undoRunSetting: 0, undoSetting: 0, undoRoutineChange: 0, readBotChanges: 0, listBotChangers: 0, listDeletedBots: 0, listRemovedBots: 0, deletedBotsSaid: 0, listBotSkills: 0, listUnusedSkills: 0, readBotSkill: 0, addBotSkill: 0,
  listBotReferences: 0, checkBotReferences: 0, readBotReference: 0, addBotReference: 0, removeBotReference: 0,
  listSharedSkills: 0, readSharedSkill: 0, shareSkill: 0, saveSharedSkill: 0, switchSharedSkill: 0,
  readSkillFiles: 0, shareBotsChange: 0, undoSharedSkill: 0,
  deleteSharedSkill: 0, restoreSharedSkill: 0,
  saveBotSkill: 0, removeBotSkill: 0, restoreBotSkill: 0, dismissBotName: 0, renameBot: 0, setBotLabel: 0, readBotInstructions: 0,
  writeBotInstruction: 0, startOpenClawUpdate: 0, dismissOpenClawUpdate: 0, checkOpenClawUpdate: 0,
  releaseOpenClawUpdateHold: 0, setBotPicture: 0, readBotPicture: 0,
  branchTask: 0, newTask: 0, newMainTask: 0, listTaskModels: 0,
  setTaskModel: 0, renameTask: 0, regenerateTaskName: 0, pinTask: 0, dismissSuggestions: 0, markTask: 0, archiveTask: 0,
  waitingToSettle: 0, readTaskDelete: 0,
  restoreTask: 0, archiveTasks: 0, restoreTasks: 0, deleteTask: 0, missingTasks: 0, listArchived: 0, changeSidebar: 0, stopMac: 0, viewMac: 0, controlMac: 0, inputMac: 0,
  readUsage: 0, readUsageLimits: 0, readWorkCounts: 0, readUsageHistory: 0, changeBudget: 0, refreshUsage: 0, listRoutines: 0,
  saveAnswer: 0, readSavedAnswers: 0, searchMessages: 0, searchRoutines: 0, searchFiles: 0, endFileSearches: 0,
  readBotDelete: 0, deleteBot: 0, finishBotDelete: 0, restoreBot: 0,
  readBotCopy: 0, duplicateBot: 0, checkBotCopy: 0, retryBotCopy: 0, readBotMade: 0, giveBotFiles: 0,
  readBotExport: 0, checkBotImport: 0, importBot: 0,
  helpReadAgain: 0, switchToClaudeCode: 0,
};

describe("the commands a session answers", () => {
  it("refuses with NotAvailable every command it does not answer", async () => {
    const client = createEngineClient({
      credential: "unused",
      open: () => {
        throw new Error("nothing is opened");
      },
    });
    const session = createEngineSession(client);
    const refused = Object.keys(EVERY).filter((kind) => !Object.hasOwn(ANSWERED, kind));
    expect(Object.keys(ANSWERED).filter((kind) => !Object.hasOwn(EVERY, kind))).toEqual([]);
    for (const kind of refused) {
      const outcome = session.apply({ type: kind } as BridgeCommand);
      await expect(outcome, kind).rejects.toBeInstanceOf(NotAvailable);
    }
    expect(refused.length + Object.keys(ANSWERED).length).toBe(Object.keys(EVERY).length);
  });

  it("takes a reader's place and does nothing with it", async () => {
    const client = createEngineClient({
      credential: "unused",
      open: () => {
        throw new Error("nothing is opened");
      },
    });
    const session = createEngineSession(client);
    const before = client.state;
    await expect(
      session.apply({ type: "keepPlace", key: "task-1", item: "m-1", offset: -12 }),
    ).resolves.toBeUndefined();
    expect(client.state).toBe(before);
    expect([...session.openTasks()]).toEqual([]);
  });

  it("offers a host what it uses of the engine's client", () => {
    expectTypeOf<ReturnType<typeof createEngineClient>>().toExtend<HostClient>();
  });
});
