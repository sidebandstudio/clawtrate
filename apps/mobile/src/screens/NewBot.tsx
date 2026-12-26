import {
  cleanJob,
  isProposalRefused,
  NEEDS_A_JOB,
  sameStamp,
  type ClawtrateState,
} from "@clawtrate/core";
import { Fragment, useEffect, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import type Svg from "react-native-svg";
import { jobGiven, JOB_PROMPT, type SetupAsk } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { createOutcome } from "../../../../packages/ui/src/bots/first-request.ts";
import { DECIDES_WORDS, decidesItself } from "../../../../packages/ui/src/bots/decides-itself.ts";
import { agentWord } from "../../../../packages/ui/src/bots/works-on-words.ts";
import {
  accountGroups,
  accountLine,
  ASK_FIRST_CHOICES,
  ASK_FIRST_LABEL,
  accountParts,
  defaultRef,
  EFFORT_LABEL,
  engineCreateLine,
  engineState,
  firstNewBotAccount,
  GATEWAY_CHOICE,
  gatewayLine,
  levelWord,
  providerName,
} from "../../../../packages/ui/src/bots/words.ts";
import { Access } from "../components/Access.tsx";
import { BotJobInput } from "../components/BotJobInput.tsx";
import { useKeyboardHeight } from "../components/ComposerMenu.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { useSheetAnimation } from "../components/motion.ts";
import { Creature } from "../components/Creature.tsx";
import { FreeModels } from "../components/FreeModels.tsx";
import {
  capturePicture,
  CreaturePicker,
  PictureForCapture,
  PICKER_VARIATION,
} from "../components/CreaturePicker.tsx";
import { BackIcon, CheckIcon, ChevronIcon, CloseIcon } from "../components/icons.tsx";
import { Button, PageTitle, RoundButton, SHEET_TURNS, Txt } from "../components/ui.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import {
  accountPlan,
  botAccounts,
  COULD_NOT_CREATE,
  createFailedWords,
  useRefreshAccounts,
  drawBotPicture,
  engineCreate,
  firstLook,
  newBotFoot,
  newBotSetup,
  NO_ACCOUNTS_POINTER,
  noAccountsOn,
  offersFreeModels,
  PICTURE_FAILED,
  READ_ACCOUNTS_AGAIN,
  READING_ACCOUNTS,
  type NewBotDraft,
  type useNewBotDraft,
} from "../presentation/new-bot.ts";
import { modelName } from "../presentation/task-model.ts";
import { sharedMachineLabel } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { accessibilitySize, FONTS, useTheme } from "../theme/index.ts";

const announce = (text: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });

/**
 * The focused job field and its question above it, scrolled into the part of `view` the keyboard
 * leaves, as a chat's answer field is (Chat.tsx, `revealField`). A field taller than that room
 * keeps its last line, the one being typed, in view. Lines typed land at once, before the scroll
 * the last one made has reported where it went: where `view` is scrolled to comes from the same
 * layout as the field's place, or the next scroll stops short, its line behind the buttons (#4815).
 */
function reveal(
  field: ComponentRef<typeof TextInput> | null,
  group: ComponentRef<typeof View> | null,
  view: ComponentRef<typeof ScrollView> | null,
  animated: boolean,
) {
  const content = view?.getInnerViewRef();
  if (!field?.isFocused() || !view || !content) return;
  view.measureInWindow((_vx, viewY, _vw, viewHeight) =>
    (group ?? field).measureInWindow((_gx, top) =>
      field.measureInWindow((_x, y, _w, height) =>
        field.measureLayout(content, (_cx, inContent) => {
          if (viewHeight <= 0) return;
          const scrollY = inContent - (y - viewY);
          const gap = 12;
          const above = top - (viewY + gap);
          const below = y + height + gap - (viewY + viewHeight);
          const fits = y + height - top + 2 * gap <= viewHeight;
          const shift = !fits ? below : above < 0 ? above : Math.max(0, below);
          if (shift !== 0) view.scrollTo({ y: Math.max(0, scrollY + shift), animated });
        }),
      ),
    ),
  );
}

export function NewBotSheet({
  state,
  draftState,
  onClose,
  onCreated,
  onImport,
  onStack = false,
}: {
  state: ClawtrateState;
  draftState: ReturnType<typeof useNewBotDraft>;
  onClose: () => void;
  onCreated: (botId: string, ask?: SetupAsk) => void;
  /** Import a bot file…, where the app offers it: on an engine. */
  onImport?: () => void;
  /** A full-screen screen on the app's stack, not a modal of its own. */
  onStack?: boolean;
}) {
  return (
    <NewBot
      onStack={onStack}
      state={state}
      draft={draftState.draft}
      setDraft={draftState.patch}
      onClose={onClose}
      {...(onImport && { onImport })}
      onCreated={(botId, ask) => {
        draftState.reset();
        onCreated(botId, ask);
      }}
    />
  );
}

function NewBot({
  state,
  draft,
  setDraft,
  onClose,
  onCreated,
  onImport,
  onStack,
}: {
  state: ClawtrateState;
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  onClose: () => void;
  onCreated: (botId: string, ask?: SetupAsk) => void;
  onImport?: () => void;
  onStack: boolean;
}) {
  const { c, scheme } = useTheme();
  const sheet = useSheetAnimation();
  const { fontScale, width, height } = useWindowDimensions();
  const wide = width > height;
  const atAccessibilitySize = accessibilitySize(fontScale);
  const keyboard = useKeyboardHeight(wide || atAccessibilitySize);
  // With both buttons pinned above the keyboard, the job field can run under the header.
  const scrollImport = atAccessibilitySize && keyboard > 0;
  const importButton = onImport && (
    <Button label="Import a bot file…" testID="new-bot-import" onPress={onImport} />
  );
  const runtime = useRuntime();
  const { send, client, redact, engine, simulator } = runtime;
  const machine = sharedMachineLabel(runtime);
  const { accounts, bots, connection } = state;
  const stamp = useOpenedOn(connection);
  const same = sameStamp(stamp, connection);
  const connected = same && connection.status === "connected";
  const admin = connected && connection.canManage;
  const hasJob = jobGiven(draft.job);
  const onAccount = draft.step === "account" && hasJob;
  const [startLook] = useState(() => firstLook(simulator));
  const picture = draft.picture ?? startLook;
  // Kept in the draft, so New bot reopens on the same look.
  useEffect(() => {
    if (!draft.picture) setDraft({ picture: startLook });
  }, [draft.picture, setDraft, startLook]);
  const [looking, setLooking] = useState(false);
  const name = draft.name.trim() || "New bot";
  const svg = useRef<Svg>(null);
  const jobField = useRef<ComponentRef<typeof TextInput>>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const jobGroup = useRef<ComponentRef<typeof View>>(null);
  const revealJob = (animated: boolean) =>
    reveal(jobField.current, jobGroup.current, scroller.current, animated);
  // At the largest text sizes the keyboard leaves little room: the job field stays in it.
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () =>
      reveal(jobField.current, jobGroup.current, scroller.current, true),
    );
    return () => shown.remove();
  }, []);
  const pending = useRef(false);
  const handledCreation = useRef(false);
  const active = useRef(false);
  const autoChosen = useRef(false);
  const [working, setWorking] = useState(false);
  const [jobMissing, setJobMissing] = useState(false);
  /** What the last press's failure says, its picture's or its Create's. */
  const [problem, setProblem] = useState<string | null>(null);
  const { readingAccounts, refresh } = useRefreshAccounts(send, connected, connection.connectedAt);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { currentRead, failed, ready, shared, on, answering } = botAccounts(state, stamp);
  const named =
    on === undefined
      ? firstNewBotAccount(accounts, shared)
      : answering.length === 1
        ? answering[0]!.id
        : null;
  useEffect(() => {
    if (onAccount && !autoChosen.current && draft.account === null && named) {
      autoChosen.current = true;
      setDraft({ account: named });
    }
  }, [draft.account, named, onAccount, setDraft]);
  const plan = currentRead ? accountPlan(accounts, draft.account) : null;
  // Only the engine keeps it; an agent it can't hold to ask first keeps working without asking.
  const canAskFirst = !decidesItself(state.engineAgents, plan?.provider);
  const permissions = canAskFirst ? (draft.permissions ?? "ask") : "full";
  // On the engine, why the account chosen can't answer: Create stays off, and the line under it says.
  const chosen = on === undefined ? undefined : shared.find((a) => a.id === draft.account);
  const cantRun = chosen && on ? engineCreateLine(chosen, answering.length > 0, on) : null;
  const creation = same ? accounts.creation : null;
  const partial = creation?.status === "partial" ? creation : null;
  // Finish and a check after an uncertain Create use the original creation plan.
  const canGoBack = !partial && !creation?.uncertain;
  const foot = newBotFoot(
    creation,
    working,
    problem,
    admin && !!plan && hasJob && cantRun === null,
    on,
  );
  const live = () => {
    const now = client.store.get().connection;
    return active.current && now.status === "connected" && now.canManage && sameStamp(stamp, now);
  };
  const submitted = draft.submittedJob;
  const retainedSubmission =
    submitted &&
    submitted.gatewayId === stamp.gatewayId &&
    submitted.name === creation?.name &&
    (submitted.botId === null || submitted.botId === creation.botId)
      ? submitted
      : null;
  const showCreated = (botId: string, name: string, job: string | undefined, automatic = false) => {
    if (handledCreation.current) return;
    handledCreation.current = true;
    void send({ type: "dismissBotCreation" }).catch(() => {});
    announce(`Created ${redact(name)}`);
    onCreated(botId, job ? newBotSetup(botId, job, stamp, automatic, engine === true) : undefined);
  };
  useEffect(() => {
    // Core keeps a settled creation across a reconnect to the same gateway.
    // Wait for the bot's row before opening a conversation from that read.
    if (
      connected &&
      !pending.current &&
      creation?.status === "created" &&
      creation.botId &&
      bots.some((bot) => bot.id === creation.botId)
    ) {
      showCreated(creation.botId, creation.name, retainedSubmission?.text);
    }
  });
  const changeStep = (step: NewBotDraft["step"]) => {
    if (foot.busy || (step === "look" && !canGoBack)) return;
    if (step === "account" && !hasJob) {
      setJobMissing(true);
      const field = jobField.current;
      if (field) {
        field.focus();
        AccessibilityInfo.sendAccessibilityEvent(field, "focus");
      }
      announce(NEEDS_A_JOB);
      return;
    }
    setDraft({ step });
  };
  const close = () => {
    if (!pending.current && !foot.busy) onClose();
  };
  const create = async (finish?: string) => {
    if (
      !live() ||
      stamp.gatewayId === null ||
      pending.current ||
      (finish === undefined && (foot.disabled || !plan))
    )
      return;
    pending.current = true;
    setWorking(true);
    setProblem(null);
    try {
      let avatar: string | null = null;
      if (!finish) {
        try {
          avatar = await drawBotPicture(picture, () => capturePicture(svg.current));
        } catch {
          if (live()) {
            setProblem(PICTURE_FAILED);
            announce(PICTURE_FAILED);
          }
          return;
        }
        if (!live()) return;
      }
      announce("Creating the bot");
      const resuming = finish !== undefined || creation?.uncertain;
      const submission = resuming
        ? retainedSubmission
        : { text: cleanJob(draft.job), gatewayId: stamp.gatewayId, name, botId: null };
      if (!resuming) setDraft({ submittedJob: submission });
      const job = submission?.text ?? cleanJob(draft.job);
      const made =
        !finish && engine && plan?.account
          ? engineCreate(
              draft.tried,
              {
                ...plan,
                account: plan.account,
                name: draft.name.trim(),
                job,
                avatar,
                permissions,
                ...(draft.suggested && { proposal: draft.suggested }),
              },
              picture,
              stamp,
            )
          : null;
      if (made) setDraft({ tried: made.tried });
      const result = finish
        ? await send({ type: "finishBot", botId: finish, stamp })
        : await send(
            made?.command ?? {
              type: "createBot",
              name: draft.name.trim(),
              job,
              avatar,
              ...plan!,
              stamp,
            },
          );
      const now = client.store.get().connection;
      if (active.current && sameStamp(stamp, now)) {
        if (result.missing.length === 0)
          showCreated(
            result.botId,
            submission?.name ?? name,
            submission?.text,
            finish === undefined,
          );
        else if (submission) setDraft({ submittedJob: { ...submission, botId: result.botId } });
      }
    } catch (error) {
      // Refused: the next press is a new Create.
      if (createOutcome(error) === "refused") setDraft({ tried: null });
      // Its card can't be used any more: what is filled in stays, as the person's own, and the next
      // press makes an ordinary bot of it.
      const said = error instanceof Error ? error.message : String(error);
      if (draft.suggested && isProposalRefused(said)) setDraft({ suggested: undefined });
      if (live()) {
        setProblem(engine ? createFailedWords(name, error, redact) : COULD_NOT_CREATE);
        announce("Could not create the bot");
      }
    } finally {
      pending.current = false;
      if (active.current) setWorking(false);
    }
  };
  /** An account's choice, unless `picked` says what else it chooses. */
  const radio = (
    id: string,
    title: string,
    detail: string | null,
    accountId?: string,
    warn?: string,
    picked?: { checked: boolean; onPress: () => void },
  ) => {
    const checked = picked?.checked ?? draft.account === id;
    // On the engine, an account that can't answer says why and can't be chosen.
    const unready = !picked && on !== undefined && !answering.some((a) => a.id === id);
    const disabled = !admin || foot.busy || partial !== null || unready;
    return (
      <Pressable
        key={id}
        testID={picked ? id : id === GATEWAY_CHOICE ? "new-bot-gateway-choice" : "new-bot-account"}
        accessibilityRole="radio"
        accessibilityLabel={[title, accountId, detail].filter(Boolean).join(", ")}
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        onPress={() => (picked ? picked.onPress() : setDraft({ account: id }))}
        style={{
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          backgroundColor: checked ? c["bg-selected"] : c["bg-bubble"],
          borderRadius: 14,
          padding: 12,
        }}
      >
        <View style={{ flex: 1 }}>
          <Txt weight="medium">{title}</Txt>
          {!!accountId && (
            <Txt size={13} style={{ fontFamily: FONTS.mono }}>
              {accountId}
            </Txt>
          )}
          {detail !== null && (
            <Txt size={13} color={warn ? "warn" : "text-muted"}>
              {detail}
            </Txt>
          )}
        </View>
        {checked && <CheckIcon color={c.text} />}
      </Pressable>
    );
  };
  const gw = currentRead ? defaultRef(accounts) : null;
  const gatewayDetail = redact(
    gatewayLine(accounts, gw?.provider ?? null, gw?.model ?? null, null),
  );
  const note =
    problem === PICTURE_FAILED
      ? problem
      : creation?.status === "checking" && !creation.slow
        ? `Checking whether ${redact(creation.name)} was created…`
        : foot.note;
  const page = (
    <ScreenFrame
      testID="new-bot"
      accessibilityViewIsModal
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <KeyboardPadding style={{ flex: 1 }}>
        <ClockRow style={{ flexDirection: "row", gap: 12, alignItems: "center", padding: 16 }}>
          {onAccount && !foot.busy && canGoBack && (
            <RoundButton label="Back" testID="new-bot-back" onPress={() => changeStep("look")}>
              <BackIcon color={c.text} />
            </RoundButton>
          )}
          <PageTitle style={{ flex: 1 }}>{onAccount ? "Account" : "New bot"}</PageTitle>
          {!foot.busy && (
            <RoundButton label="Close" testID="new-bot-close" onPress={close}>
              <CloseIcon color={c.text} />
            </RoundButton>
          )}
        </ClockRow>
        <ScrollView
          key={draft.step}
          testID="new-bot-body"
          ref={scroller}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}
        >
          {machine && <Txt color="text-muted">{machine}</Txt>}
          {onAccount ? (
            <View style={{ alignItems: "center" }}>
              <PictureForCapture choice={picture} size={56} svg={svg} />
            </View>
          ) : (
            (!wide || keyboard === 0) && (
              <Pressable
                testID="new-bot-picture"
                accessibilityRole="button"
                accessibilityLabel="Change picture"
                accessibilityState={{ expanded: looking }}
                onPress={() => setLooking(!looking)}
                style={{ alignItems: "center" }}
              >
                <Creature choice={picture} variation={PICKER_VARIATION} size={104} centred />
                <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <View style={{ transform: [{ rotate: looking ? "90deg" : "0deg" }] }}>
                    <ChevronIcon color={c["text-muted"]} />
                  </View>
                  <Txt color="text-muted">Change picture</Txt>
                </View>
              </Pressable>
            )
          )}
          {onAccount ? (
            <>
              <Txt style={{ textAlign: "center" }}>
                Choose the account {redact(name)} runs on.
                {on === undefined && " The sign-in stays on your gateway."}
              </Txt>
              <View accessibilityRole="radiogroup" accessibilityLabel="Accounts" style={{ gap: 8 }}>
                {failed ? (
                  <>
                    <Txt>
                      {on === undefined
                        ? "Couldn't load the gateway's accounts."
                        : `Couldn't load the accounts on ${on}.`}
                    </Txt>
                    <Button label="Try again" onPress={refresh} />
                  </>
                ) : !ready ? (
                  <Txt color="text-muted" accessibilityState={{ busy: true }}>
                    Loading accounts…
                  </Txt>
                ) : shared.length === 0 ? (
                  <>
                    <View style={{ gap: 4 }}>
                      <Txt color="text-muted">No accounts yet</Txt>
                      <Txt size={13} color="text-muted" testID="new-bot-no-accounts-pointer">
                        {on === undefined ? NO_ACCOUNTS_POINTER : noAccountsOn(on, accounts)}
                      </Txt>
                    </View>
                    <Button
                      testID="new-bot-refresh-accounts"
                      label={readingAccounts ? READING_ACCOUNTS : READ_ACCOUNTS_AGAIN}
                      disabled={readingAccounts || foot.busy}
                      busy={readingAccounts}
                      onPress={refresh}
                    />
                  </>
                ) : null}
                {accountGroups(shared, false)
                  .filter((group) => on === undefined || group.title !== "Added on the gateway")
                  .map((group) => (
                    <View key={group.title} style={{ gap: 4 }}>
                      <Txt accessibilityRole="header" size={13} color="text-muted">
                        {group.title}
                      </Txt>
                      {group.accounts.map((account) => {
                        const { label, id } = accountParts(account, accounts);
                        const line = accountLine(account, accounts, bots, Date.now());
                        const state =
                          (on === undefined ? null : engineState(account, on)) ?? line.state?.word;
                        return (
                          <Fragment key={account.id}>
                            {radio(
                              account.id,
                              redact(
                                [providerName(account.provider), label].filter(Boolean).join(" · "),
                              ),
                              redact([line.kind, state, line.users].filter(Boolean).join(" · ")),
                              id ? redact(id) : undefined,
                              state,
                            )}
                            {/* Where it waits for its free models, the way to them is here. */}
                            {on !== undefined && offersFreeModels(account) && (
                              <View style={{ padding: 12 }}>
                                <FreeModels
                                  account={account}
                                  connection={connection}
                                  computer={on}
                                  testID={`new-bot-free-models-${account.id}`}
                                />
                              </View>
                            )}
                          </Fragment>
                        );
                      })}
                    </View>
                  ))}
                {on === undefined && (
                  <View style={{ marginTop: 12 }}>
                    {radio(GATEWAY_CHOICE, "Let the gateway choose", gatewayDetail)}
                  </View>
                )}
              </View>
              {on === undefined && named && named === draft.account && (
                <Txt size={13} color="text-muted">
                  Chosen because the gateway's default model names it.
                </Txt>
              )}
              {plan && (
                <View style={{ flexDirection: "row", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Txt size={13} color="text-muted">
                      Model
                    </Txt>
                    <Txt>
                      {redact(
                        engine
                          ? modelName(accounts.models, `${plan.provider}/${plan.model}`)
                          : plan.model,
                      )}
                    </Txt>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Txt size={13} color="text-muted">
                      {EFFORT_LABEL}
                    </Txt>
                    <Txt>{levelWord(plan.effort)}</Txt>
                  </View>
                </View>
              )}
              {engine && plan && !canAskFirst && (
                <View style={{ gap: 4 }}>
                  <Txt accessibilityRole="header" size={13} color="text-muted">
                    {ASK_FIRST_LABEL}
                  </Txt>
                  <Txt testID="new-bot-decides-itself">
                    {DECIDES_WORDS.row(agentWord(plan.provider))}
                  </Txt>
                </View>
              )}
              {engine && plan && canAskFirst && (
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel={ASK_FIRST_LABEL}
                  style={{ gap: 4 }}
                >
                  <Txt accessibilityRole="header" size={13} color="text-muted">
                    {ASK_FIRST_LABEL}
                  </Txt>
                  {ASK_FIRST_CHOICES.map(({ id, name }) =>
                    radio(`new-bot-ask-first-${id}`, name, null, undefined, undefined, {
                      checked: permissions === id,
                      onPress: () => setDraft({ permissions: id }),
                    }),
                  )}
                </View>
              )}
            </>
          ) : (
            <ClockRow clear={wide} style={{ gap: 12 }}>
              {looking && (
                <View style={{ gap: 12, paddingBottom: 12 }}>
                  <CreaturePicker choice={picture} onChoose={(picture) => setDraft({ picture })} />
                </View>
              )}
              <TextInput
                testID="new-bot-name"
                accessibilityLabel="Name"
                // At accessibility text sizes the keyboard can cover the picker's scroll area.
                autoFocus={draft.name.length === 0 && !atAccessibilitySize}
                placeholder="Name"
                placeholderTextColor={c["text-faint"]}
                keyboardAppearance={scheme}
                value={draft.name}
                onChangeText={(name) => setDraft({ name })}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => (hasJob ? changeStep("account") : jobField.current?.focus())}
                style={{
                  minHeight: 52,
                  borderRadius: 26,
                  backgroundColor: c["bg-inset"],
                  color: c.text,
                  fontFamily: FONTS.medium,
                  fontSize: 17,
                  textAlign: "center",
                  paddingHorizontal: 16,
                }}
              />
              <View ref={jobGroup} style={{ gap: 6 }}>
                <Txt weight="medium" accessibilityElementsHidden>
                  {JOB_PROMPT}
                </Txt>
                <BotJobInput
                  inputRef={jobField}
                  id="new-bot-job"
                  label={JOB_PROMPT}
                  value={draft.job}
                  onChange={(job) => setDraft({ job })}
                  onFocus={() => revealJob(true)}
                  onContentSizeChange={() => revealJob(false)}
                />
                {jobMissing && !hasJob && (
                  <Txt testID="new-bot-job-error" color="danger" accessibilityRole="alert">
                    {NEEDS_A_JOB}
                  </Txt>
                )}
              </View>
              {scrollImport && importButton}
            </ClockRow>
          )}
        </ScrollView>
        {/* At the largest text sizes the account step's foot takes at most 35% of the sheet and
              scrolls, so the accounts above it stay in reach, as a chat's read-only foot does. */}
        <ScrollView
          testID="new-bot-foot"
          style={{ flexGrow: 0, flexShrink: 0, ...(onAccount && { maxHeight: "35%" }) }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 16, gap: 8 }}
        >
          {!onAccount ? (
            <ClockRow clear={wide}>
              <View style={{ gap: 8 }}>
                <Button
                  label="Next"
                  testID="new-bot-next"
                  large
                  variant="primary"
                  onPress={() => changeStep("account")}
                />
                {!scrollImport && importButton}
              </View>
            </ClockRow>
          ) : !same ? (
            <Txt color="text-muted">
              {`Reopen New bot to use ${on ?? "this gateway"}. Your draft is kept.`}
            </Txt>
          ) : !admin ? (
            <Access connection={connection} testID="new-bot-access" need="admin" />
          ) : (
            <>
              {note && (
                <Txt accessibilityLiveRegion="polite" color={foot.busy ? "text-muted" : "danger"}>
                  {note}
                </Txt>
              )}
              {partial?.botId ? (
                <>
                  <Txt color="text-muted">
                    {redact(partial.name)} exists, and isn't finished. {redact(partial.error ?? "")}
                  </Txt>
                  <Button
                    testID="new-bot-finish"
                    label={`Finish ${redact(partial.name)}`}
                    variant="primary"
                    large
                    disabled={foot.busy}
                    onPress={() => void create(partial.botId!)}
                  />
                  {!partial.missing.includes("listed") && !partial.missing.includes("identity") && (
                    <Button
                      label={`Open ${redact(partial.name)} as it is`}
                      disabled={foot.busy}
                      onPress={() => {
                        if (live())
                          showCreated(
                            partial.botId!,
                            partial.name,
                            partial.missing.includes("job") ? undefined : retainedSubmission?.text,
                          );
                      }}
                    />
                  )}
                </>
              ) : (
                <Button
                  label={foot.label}
                  testID="new-bot-create"
                  variant="primary"
                  large
                  disabled={foot.disabled}
                  busy={foot.busy}
                  onPress={() => void create()}
                />
              )}
              {draft.account === null &&
                !foot.busy &&
                (on === undefined || shared.length > 0) &&
                // At the accessibility sizes the page's own sentence says to choose: only a
                // note that adds to it stays.
                (on === undefined || answering.length === 0 || !atAccessibilitySize) && (
                  <Txt size={13} color="text-muted" style={{ textAlign: "center" }}>
                    {on === undefined
                      ? "Choose an account, or let the gateway choose."
                      : answering.length === 0
                        ? noAccountsOn(on, accounts)
                        : "Choose an account."}
                  </Txt>
                )}
              {cantRun && !foot.busy && (
                <Txt
                  testID="new-bot-cant-run"
                  size={13}
                  color="text-muted"
                  style={{ textAlign: "center" }}
                >
                  {cantRun}
                </Txt>
              )}
            </>
          )}
        </ScrollView>
      </KeyboardPadding>
    </ScreenFrame>
  );
  if (onStack) return page;
  return (
    // Keep the React Native root in the window to receive system appearance changes.
    <Modal
      supportedOrientations={SHEET_TURNS}
      presentationStyle="overFullScreen"
      visible
      animationType={sheet}
      onRequestClose={close}
    >
      {page}
    </Modal>
  );
}
