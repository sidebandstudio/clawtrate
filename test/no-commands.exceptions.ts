// One entry per line, sorted by source file and name. Add ×2, ×3, etc. for repeated matches.
// Other ways names the button in front. System names the button that opens the required page.
// Tool description is for the bot alone. Location or status gives the person no task.
// For an instruction still to fix, use its issue number. Remove its line with the last match.
export const exceptions = `
agents/claude/asks.ts SKILL_COMMAND_THERE | Location or status
agents/codex/asking.ts #check | Location or status
agents/codex/asking.ts #hold | Location or status
agents/codex/asking.ts tooSlow | Location or status
agents/engine-tools.ts engineToolPrompt | Tool description
chat-service/words.ts LINES.askNotLinked | #8506
chat-service/words.ts LINES.channelNotLinked | #8506
chat-service/words.ts LINES.notLinked | #8506
chat-service/words.ts LINES.serverNotLinked | #8506
chat-service/words.ts LINES.unlinked | #8506
chat-service/words.ts PAGES.open.text | #8506
core/action-words.ts LABELS.terminal | Location or status
core/bot-picture.ts PICTURE_REFUSED.bot | Location or status
core/fast-mode.ts taskFastWords.from | Location or status
core/fast-mode.ts taskFastWords.words ×3 | Location or status
core/host.ts defaultApprovalInstructions.note ×3 | #8506
core/host.ts defaultApprovalInstructions.where | #8506
core/speech.ts recordingFor | #8506
desktop/main/notification-settings.ts notificationSettings.ask.settings.name | Location or status
desktop/main/speech-request.ts REQUEST_PROBLEMS.key | #8506
engine-client/commands/bot-copy.ts BOT_COPY_COMMANDS.importBot | #8506
engine-client/commands/help.ts elsewhereChecks | #8506
engine-client/commands/help.ts subscriptionCheck ×2 | #8506
engine/agents/install-line.ts INSTALL_WORDS.failed.busy | #8506
engine/agents/install-line.ts INSTALL_WORDS.failed.not-supported | #8506
engine/agents/install-line.ts INSTALL_WORDS.failed.unchecked | #8506
engine/agents/install-line.ts INSTALL_WORDS.failed.unfinished | #8506
engine/agents/installers.ts COPILOT_LINES.posix | Other ways — Install or Sign in
engine/agents/installers.ts COPILOT_LINES.windows | #8506
engine/agents/installers.ts KIRO_LINES.posix | Other ways — Install or Sign in
engine/agents/installers.ts LINES.claude.posix | Other ways — Install or Sign in
engine/agents/installers.ts LINES.claude.windows | #8506
engine/agents/installers.ts LINES.codex.posix | Other ways — Install or Sign in
engine/agents/installers.ts LINES.codex.windows | #8506
engine/agents/installers.ts OPENCODE_LINES.posix | Other ways — Install or Sign in
engine/agents/installers.ts OPENCODE_LINES.windows | #8506
engine/agents/update.ts copyOf.line | #8506
engine/agents/update.ts fromKeg.line | #8506
engine/app-settings.ts APP_SETTING_WORDS.notPaired | #8506
engine/asked-update.ts ASKED_UPDATE_DECIDERS.engine.update.asked.bot.refused | #8506
engine/asked-update.ts why ×2 | #8506
engine/bots/asked.ts ASKED_BOT_DECIDERS.bot.copy.refused | #8506
engine/bots/asked.ts ASKED_BOT_DECIDERS.bot.delete.refused | #8506
engine/bots/stop-asking.ts STOP_ASKING_WORDS.prompt | #8506
engine/computer-adds.ts COMPUTER_ADD_WORDS.already | Location or status
engine/computer-adds.ts COMPUTER_ADD_WORDS.notKnown | #8506
engine/computer-removals.ts COMPUTER_REMOVE_WORDS.notKnown | #8506
engine/computer-renames.ts COMPUTER_NAME_WORDS.notPaired | #8506
engine/computer-stop-words.ts AGAIN | #8506
engine/computer-stop-words.ts STOPPED.half | #8506
engine/computer-stop-words.ts STOPPED.list | #8506
engine/computer-stop-words.ts STOPPED.reach | #8506
engine/computer-stop-words.ts STOPPED.there | #8506
engine/computer-stop-words.ts STOPPED.unknown | #8506
engine/computer-stop-words.ts addNeedsYou | #8506
engine/copied.ts copiedRefusal | #8506
engine/devices/devices.ts NAME_WHOSE | #8506
engine/devices/paired-words.ts PAIRED_LINES.removeLastOther | #8506
engine/devices/people.ts mailRefused ×4 | #8506
engine/devices/people.ts mailRefused.yours ×2 | #8506
engine/devices/writes.ts unmarked ×2 | #8506
engine/lan/key.ts engineKey.renew.byHand ×8 | #8506
engine/setting-changes.ts settingNotTheOwner | #8506
engine/start.ts startEngine.elsewhereRules ×2 | Tool description
engine/start.ts startEngine.rules ×4 | Tool description
engine/subscriptions/record.ts ADD_REFUSALS.notTheOwner | #8506
engine/subscriptions/record.ts ADD_UNDO_REFUSALS.inUse | #8506
engine/subscriptions/record.ts homeChangedLine | #8506
engine/tools/access-settings.ts askAgain.description ×2 | Tool description
engine/tools/access-settings.ts askBeforeEachUse.description ×2 | Tool description
engine/tools/access-settings.ts setMessagesFrom.description | Tool description
engine/tools/access-settings.ts setReadsAboutYou.description | Tool description
engine/tools/add-computer.ts addComputer.description | Tool description
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.cantDownload | Location or status
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.others ×2 | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.othersRead ×2 | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.personOnly | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.phone | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.ready ×2 | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.started ×4 | #8506
engine/tools/app-settings.ts APP_SETTINGS_TOOL_WORDS.updateFailed | Location or status
engine/tools/app-settings.ts NO_KEY_YET | #8506
engine/tools/app-settings.ts SHOW_MICROPHONE.in-use | #8506
engine/tools/app-settings.ts SPEECH_KEY_WORDS.in-use | #8506
engine/tools/app-settings.ts changeAppSetting.description | Tool description
engine/tools/app-settings.ts checkAppUpdate.description | Tool description
engine/tools/app-settings.ts elsewhere ×2 | #8506
engine/tools/app-settings.ts installs | #8506
engine/tools/app-settings.ts openVoiceSettings.description | Tool description
engine/tools/app-settings.ts openVoiceSettings.run.said | #8506
engine/tools/asked-bots.ts copyBot.description | Tool description
engine/tools/asking.ts ACCESS_ENDED | #8506
engine/tools/change-setting.ts removeSubscription.description | Tool description
engine/tools/change-setting.ts renameSubscription.description | Tool description
engine/tools/change-setting.ts setNewBotsStart.description | Tool description
engine/tools/change-setting.ts setRunTimeLimit.description | Tool description
engine/tools/check-bot.ts PERSONS_SIGN_IN | #8506
engine/tools/check-bot.ts cantStart | #8506
engine/tools/check-bot.ts program.say.not-signed-in | #8506
engine/tools/check-bot.ts rest | #8506
engine/tools/computer-words.ts computerWords.background | Location or status
engine/tools/computer-words.ts computerWords.slow | Location or status
engine/tools/computer-words.ts computerWords.slowRest | Location or status
engine/tools/computer-words.ts heldBecause.slow | Location or status
engine/tools/computer-words.ts macInputLine ×14 | Location or status
engine/tools/computer.ts COMPUTER_RULES | Tool description
engine/tools/computer.ts computerTool.tool.description | Tool description
engine/tools/computer.ts computerTool.waitForGrant.request.options.label | System — Open System Settings
engine/tools/computers.ts COMPUTERS_WORDS.addNeedsPerson ×2 | #8506
engine/tools/computers.ts COMPUTERS_WORDS.alike | #8506
engine/tools/computers.ts COMPUTERS_WORDS.needsPerson ×2 | #8506
engine/tools/computers.ts COMPUTERS_WORDS.notAdded | #8506
engine/tools/computers.ts COMPUTERS_WORDS.notTheOwner ×4 | #8506
engine/tools/computers.ts COMPUTERS_WORDS.onlyHereThere | #8506
engine/tools/computers.ts connectComputerAgain.description | Tool description
engine/tools/computers.ts listComputers.description ×2 | Tool description
engine/tools/computers.ts renameComputer.description | Tool description
engine/tools/devices.ts DEVICE_WORDS.moreInSettings | Location or status
engine/tools/devices.ts DEVICE_WORDS.settingsOnly | #8506
engine/tools/devices.ts DEVICE_WORDS.sharingInTerminal | #8506
engine/tools/devices.ts DEVICE_WORDS.sharingSettingsOnly | #8506
engine/tools/devices.ts listDevices.description ×2 | Tool description
engine/tools/devices.ts removeDevice.description | Tool description
engine/tools/devices.ts renameDevice.description | Tool description
engine/tools/devices.ts turnSharingOff.description ×2 | Tool description
engine/tools/google-send.ts askable | #8506
engine/tools/google.ts usable | #8506
engine/tools/index.ts SETTINGS_RULES | Tool description
engine/tools/index.ts settingsRules | Tool description
engine/tools/index.ts toolsRules ×8 | Tool description
engine/tools/install-agent.ts installAgent.description | Tool description
engine/tools/install-agent.ts installAgent.run | #8506
engine/tools/mac-access.ts setMacAccess.description | Tool description
engine/tools/own-settings.ts setAsking.description | Tool description
engine/tools/own-settings.ts setInstructions.description | Tool description
engine/tools/own-settings.ts setJob.description | Tool description
engine/tools/remove-computer.ts removeComputer.description | Tool description
engine/tools/remove-skill.ts removeOwnSkill.description | Tool description
engine/tools/run-settings.ts setEffort.description | Tool description
engine/tools/run-settings.ts setFastMode.description | Tool description
engine/tools/run-settings.ts setRunLimit.description | Tool description
engine/tools/sign-in.ts SIGN_IN_WORDS.endedThisTurn | #8506
engine/tools/sign-in.ts SIGN_IN_WORDS.inTerminal | #8506
engine/tools/sign-in.ts SIGN_IN_WORDS.needsCode | #8506
engine/tools/sign-in.ts SIGN_IN_WORDS.notSetUp | #8506
engine/tools/sign-in.ts SIGN_IN_WORDS.notTheOwner | #8506
engine/tools/sign-in.ts signInAgent.description | Tool description
engine/tools/subscriptions.ts addSubscription.description | Tool description
engine/tools/subscriptions.ts addSubscription.run ×2 | #8506
engine/tools/subscriptions.ts listSubscriptions.description | Tool description
engine/tools/subscriptions.ts setBotModel.run ×20 | #8506
engine/tools/subscriptions.ts setBotModel.run.ready ×22 | #8506
engine/tools/subscriptions.ts signInPlace ×2 | #8506
engine/tools/t3code.ts T3_WORDS.notFound | #8506
engine/tools/t3code.ts T3_WORDS.turnOnCommand | #8506
engine/tools/update-clawtrate.ts cancelUpdate.description | Tool description
engine/tools/update-clawtrate.ts checkForUpdate.description | Tool description
engine/tools/update-clawtrate.ts held | #8506
engine/tools/update-clawtrate.ts updateClawtrate.description | Tool description
engine/tools/widgets.ts allowed | #8506
engine/turns/commands.ts PERSON.message.send.refused | Location or status
engine/turns/commands.ts arrivingAwayLine | #8506
engine/turns/commands.ts arrivingFromTwoLine | #8506
engine/wire/frames.ts toolsShadowedText | #8506
machines/keep.ts lingerCommandFor | #8506
machines/reach.ts forgetLine ×4 | #8506
machines/remove.ts lingerOffCommandFor | #8506
machines/remove.ts tailscaleOffCommandFor | #8506
mobile/components/AgentSetup.tsx AgentSetup.step/outside.AgentCommand | #8506
mobile/components/AgentSetup.tsx AgentSetup.step/outside.Code | Location or status
mobile/components/AgentUpdate.tsx AgentUpdate.body/outside.AgentCommand | #8506
mobile/components/ApprovalCard.tsx ApprovalCard.once ×2 | System — Open Settings on the Mac
mobile/components/VirtualScreen.tsx LivePicture.control | #8506
mobile/components/VirtualScreen.tsx screenStatus ×2 | #8506
mobile/host/share.ts SHARE_WORDS.photosOff | #8506
mobile/presentation/attachments.ts ATTACH_WORDS.cameraOff | #8506
mobile/presentation/connect-words.ts JOIN_WORDS.noOther | #8506
mobile/presentation/connect-words.ts SETUP_CODE_WORDS.hint | #8506
mobile/presentation/engine-update.ts FAILURES.not-available.line | #8506
mobile/presentation/engine-update.ts FAILURES.not-supported.line ×2 | #8506
mobile/presentation/engine-update.ts UPDATE_COMMAND | #8506
mobile/presentation/new-bot.ts NO_ACCOUNTS_POINTER | #8506
mobile/screens/Providers.tsx SIGN_IN_ON_COMPUTER | #8506
mobile/screens/Providers.tsx signInWith | #8506
mobile/screens/Settings.tsx NotificationsGroup | System — Open iPhone Settings
site/docs/index.html ask-a-bot-to-change-title | #8506
site/docs/index.html connection-and-sign-in-errors-title ×2 | #8506
site/docs/index.html install-and-setup-errors-title ×2 | Other ways — Download
site/docs/index.html install-the-mac-beta-title ×3 | Other ways — Download
site/docs/index.html mark-as-yours-title ×3 | #8506
site/docs/index.html page | Other ways — Download
site/docs/index.html t3-code-title | Location or status
site/docs/index.html update-agents-title ×8 | #8506
site/download/mac/index.html page ×4 | Other ways — Download
site/index.html page | Other ways — Download
site/llms.txt page ×3 | Other ways — Download
ui/CopiedCard.tsx COPIED_WORDS.offHold | #8506
ui/Dictation.tsx DictationNote | System — Turn it on in System Settings
ui/EngineKey.tsx KEY_WORDS.byHandThere | #8506
ui/EngineKey.tsx KEY_WORDS.byHandWay | #8506
ui/EngineKey.tsx KEY_WORDS.oldKey | #8506
ui/EngineKey.tsx KEY_WORDS.there.gone | #8506
ui/EngineKey.tsx KEY_WORDS.there.unreadable | #8506
ui/EngineKey.tsx THERE | #8506
ui/GetHelp.tsx CheckRow | #8506
ui/JoinWait.tsx JoinWaiting/outside.CommandLine | #8506
ui/OtherComputer.tsx EndedCard/outside.CommandLine | #8506
ui/OtherComputer.tsx OTHER_WORDS.addedEndedSsh | #8506
ui/OtherComputer.tsx OTHER_WORDS.checkHeldBack | #8506
ui/OtherComputer.tsx OTHER_WORDS.openMachineSettings | Location or status
ui/OtherComputer.tsx OTHER_WORDS.openSettings | System — Open System Settings for Local Network
ui/OtherComputer.tsx OTHER_WORDS.openThereLine | #8506
ui/OtherComputer.tsx OtherPhone/outside.CommandLine | Location or status
ui/OtherComputer.tsx OtherWays/disclosure.CommandLine | Other ways — Check name and user
ui/OtherComputer.tsx SavePairing | #8506
ui/OtherComputer.tsx WaitCard/outside.CommandLine | #8506
ui/SentQuotes.tsx QUOTE_WORDS.command | Location or status
ui/Settings.tsx Settings.toNav | Location or status
ui/SystemNotifications.tsx SystemNotifications ×6 | System — Open notification settings
ui/TaskModel.tsx TaskModel.info | Location or status
ui/ThisMacPhone.tsx TAILSCALE_WORDS.problems.no-https | #8506
ui/Updates.tsx EngineUpdate ×2 | #8506
ui/Updates.tsx EngineUpdate/outside.Code | #8506
ui/VoiceKeyLine.tsx VOICE_KEY_WORDS.open | Location or status
ui/VoiceKeyLine.tsx VOICE_KEY_WORDS.paste | #8506
ui/VoiceKeyLine.tsx VOICE_KEY_WORDS.saved | #8506
ui/WhereCode.tsx WHERE_WORDS.getLine | #8506
ui/WhereCode.tsx WhereCode ×2 | Other ways — Connect over SSH
ui/appearance/designer/ThemeDesigner.tsx DesignerCard ×2 | #8506
ui/appearance/designer/ThemeDesigner.tsx NO_AGENT_LINE | #8506
ui/appearance/designer/illustration.ts imageFailure | #8506
ui/appearance/designer/theme-command.ts useThemeCommand.run.reply | #8506
ui/background-engine.ts BACKGROUND_WORDS.checkLoginItems.failed | System — Open Login Items
ui/background-engine.ts BACKGROUND_WORDS.checkLoginItems.no-answer | System — Open Login Items
ui/background-engine.ts BACKGROUND_WORDS.openLoginItems | System — Open Login Items
ui/bots/AccountChoices.tsx AccountChoices | Location or status
ui/bots/BotKnowledge.tsx KnowledgePage | Location or status
ui/bots/BotRules.tsx BotRules | Location or status
ui/bots/BotSettings.tsx BotSettings.sub | Location or status
ui/bots/BotSkills.tsx SubHead | Location or status
ui/bots/Connect.tsx useConnect | #8506
ui/bots/Connect.tsx useConnect.body ×4 | #8506
ui/bots/UpdateOpenClaw.tsx UpdateOpenClawLink ×2 | Location or status
ui/bots/file-words.ts importAgentLine ×7 | #8506
ui/bots/runs-on-words.ts RUNS_ON_WORDS.viewInProviders | Location or status
ui/bots/update-words.ts CANNOT_WORDS.restart-disabled | Location or status
ui/bots/update-words.ts nextStep | #8506
ui/bots/works-on-words.ts WORKS_ON_WORDS.twoWaits ×2 | #8506
ui/cards/ApprovalCard.tsx ComputerActions ×2 | System — Open System Settings
ui/cards/ApprovalCard.tsx macChoices | Location or status
ui/cards/mail-words.ts whoSends | #8506
ui/cards/model.ts approvalView.sentence ×2 | Location or status
ui/cards/model.ts botMessageNote | #8506
ui/cards/model.ts resolvedView.saved ×2 | Location or status
ui/cards/model.ts whoAllows | #8506
ui/cards/stop-asking-words.ts stopAskingWords.line | #8506
ui/connections/words.ts T3_WORDS.install | #8506
ui/connections/words.ts T3_WORDS.markFirst | #8506
ui/dictation.ts DICTATION_WORDS.openSettings | System — Turn it on in System Settings
ui/engine-lines.ts accountsEndedWords ×3 | #8506
ui/engine-lines.ts accountsEndedWords.next ×3 | #8506
ui/engine-lines.ts engineLineWords ×2 | #8506
ui/help-prompt.ts HELP_WORDS.goneForGood | #8506
ui/help-prompt.ts REPAIR_WORDS.disconnected | #8506
ui/help-prompt.ts failingStage | Location or status
ui/help-prompt.ts helpPrompt | #8506
ui/help-reason.ts withReason.instead | #8506
ui/join-words.ts JOIN_WORDS.noDevice | #8506
ui/join-words.ts JOIN_WORDS.nobody.here.line | #8506
ui/join-words.ts JOIN_WORDS.nobody.there.line | #8506
ui/live.ts turnErrorOf.reason ×2 | #8506
ui/memory/BotMemory.tsx MemoryHead | Location or status
ui/menu-rows.ts CHAT_COMMAND_REFUSED | Location or status
ui/menu-rows.ts TASK_COMMAND_REFUSED | Location or status
ui/others-chat-words.ts markIt | #8506
ui/others-chat-words.ts othersChatWords | #8506
ui/others-chat-words.ts unmarkedAllowWords | #8506
ui/others-chat-words.ts unmarkedChangeWords | #8506
ui/others-chat-words.ts unmarkedListWords | #8506
ui/routines/RoutineSummary.tsx RoutineSummary | Location or status
ui/settings/BotTeams.tsx TEAM_PAGE_WORDS.closed | #8506
ui/settings/ComputerUsePage.tsx computerUseWords.approve | System — Open System Settings
ui/settings/ComputerUsePage.tsx computerUseWords.openSettings | System — Open System Settings
ui/settings/ComputerUsePage.tsx computerUseWords.openSettingsFor | System — Open System Settings
ui/settings/ComputerUsePage.tsx computerUseWords.permissions | System — Open System Settings
ui/settings/ComputersPage.tsx ComputersList/outside.Code ×2 | #8506
ui/settings/notifications-words.ts NOTIFICATIONS_PAGE_WORDS.iphoneLine | Location or status
ui/settings/people-words.ts PEOPLE_WORDS.mark ×2 | Location or status
ui/settings/people-words.ts PEOPLE_WORDS.notTheirs | #8506
ui/settings/people-words.ts PEOPLE_WORDS.notYours | #8506
ui/setup/FirstRun.tsx AwaySignIn/outside.Code | Location or status
ui/setup/FirstRun.tsx FirstRun.byHandRow | #8506
ui/setup/FirstRun.tsx FirstRun.byHandRow/outside.Code | #8506
ui/setup/FirstRun.tsx FirstRun.openSteps ×2 | Other ways — Install, then Show command
ui/setup/FirstRun.tsx FirstRun.openSteps.byCommand/OtherWays.Code | Other ways — Install or Sign in
ui/setup/FirstRun.tsx FirstRun.openSteps/outside.Code | Other ways — Install, then Show command
ui/setup/FirstRun.tsx FirstRun.ownSignIn/OtherWays.Code | #8506
ui/setup/FirstRun.tsx FirstRun/outside.Code | #8506
ui/setup/FirstRun.tsx SignInCommand/OtherWays.Code | Other ways — Install or Sign in
ui/setup/FirstRun.tsx UpdateByHand/OtherWays.Code | #8506
ui/setup/MachinesSection.tsx AwayCard/outside.CommandLine | #8506
ui/setup/OwnMark.tsx CodePanel/outside.CommandLine | #8506
ui/setup/WhereBotsLive.tsx RunStopped/outside.Code | #8506
ui/setup/WorkMachines.tsx AddPage/outside.Code | #8506
ui/setup/WorkMachines.tsx joinCommand ×4 | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.anotherProvider | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.cantInstall | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.noKeyStore | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.notYet | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.runCommand | Other ways — Install or Sign in
ui/setup/first-run-words.ts FIRST_RUN_WORDS.showCommand | Other ways — Install, then Show command
ui/setup/first-run-words.ts FIRST_RUN_WORDS.signInByHand | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.signInDidntLine | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.signInThere | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.updateByHand | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.updateFirst | #8506
ui/setup/first-run-words.ts FIRST_RUN_WORDS.updateYourself | #8506
ui/setup/machine-words.ts KEY_FOUND.adding | #8506
ui/setup/machine-words.ts KEY_FOUND.words.line | #8506
ui/setup/machine-words.ts MACHINES_WORDS.joinThere | #8506
ui/setup/machine-words.ts MACHINES_WORDS.lingering | Location or status
ui/setup/machine-words.ts MACHINES_WORDS.removeThisMacBack | #8506
ui/setup/machine-words.ts MACHINES_WORDS.tailscaleOff ×2 | #8506
ui/setup/machine-words.ts MACHINE_WORDS.agentOn | Other ways — Connect with a code
ui/setup/machine-words.ts MACHINE_WORDS.checkInTerminal | Other ways — Check name and user
ui/setup/machine-words.ts MACHINE_WORDS.found ×2 | Location or status
ui/setup/machine-words.ts MACHINE_WORDS.keyNotKeptInfo | #8506
ui/setup/machine-words.ts MACHINE_WORDS.linger | #8506
ui/setup/machine-words.ts MACHINE_WORDS.noSshLine ×2 | #8506
ui/setup/machine-words.ts MACHINE_WORDS.runToAccept | #8506
ui/setup/machine-words.ts MACHINE_WORDS.runToForget | #8506
ui/setup/machine-words.ts MACHINE_WORDS.unlockOnWindows ×2 | Other ways — Connect with a code
ui/setup/machine-words.ts keyByHand.code | #8506
ui/setup/machine-words.ts keyByHand.line | #8506
ui/setup/machine-words.ts stopWords.info.command | #8506
ui/setup/move-words.ts MOVE_WORDS.allowThere | #8506
ui/setup/move-words.ts MOVE_WORDS.closedToAll | #8506
ui/setup/move-words.ts MOVE_WORDS.waitingAllow | #8506
ui/setup/own-mark-words.ts ENDED.declined | Location or status
ui/setup/own-mark-words.ts OWN_MARK_WORDS.inApp ×2 | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.inTerminal | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.noBots ×3 | Location or status
ui/setup/own-mark-words.ts OWN_MARK_WORDS.noCommand | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.notOpened | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.onIPhone ×2 | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.onceJoined ×2 | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.openTerminal | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.opening | Location or status
ui/setup/own-mark-words.ts OWN_MARK_WORDS.orInApp | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.otherMarked ×6 | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.runHere | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.runThere | #8506
ui/setup/own-mark-words.ts OWN_MARK_WORDS.unconfirmable ×3 | #8506
ui/setup/paired-device-words.ts PAIRED_WORDS.iPhoneClosed | #8506
ui/setup/paired-device-words.ts PAIRED_WORDS.markCodeHint | #8506
ui/setup/paired-device-words.ts PAIRED_WORDS.markCodeShown | #8506
ui/usage/BotUsage.tsx BotUsagePage.head | Location or status
ui/work/CodeBlock.tsx NAMES.bash | Location or status
ui/work/CodeBlock.tsx NAMES.console | Location or status
ui/work/CodeBlock.tsx NAMES.sh | Location or status
ui/work/CodeBlock.tsx NAMES.shell | Location or status
ui/work/InstructionsTab.tsx InstructionsTab | Location or status
ui/work/MacViewing.tsx NeedsRecording ×3 | #8506
`;
