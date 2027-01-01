// A bot's "Where it works" on the iPhone, on the engine, in the Mac's words and by its rule
// (`moveSheet` in packages/ui/src/bots/works-on-words.ts): Works on is the system's menu of this
// engine's computer and the machines bots work on, and choosing one moves nothing but opens the
// sheet that lists what is signed in there; only Move moves the bot, from its next task. Runs on
// opens the same sheet for the machine it works on. A bot back from a machine with none chosen here
// says so in its chats, with Choose…. The iPhone is never one of these machines: Works on lists
// only what the engine says works for it.
import {
  DEFAULT_MODEL,
  gatewayStamp,
  modelsThere,
  withModelsOf,
  type Bot,
  type ClawtrateState,
} from "@clawtrate/core";
import {
  Button as UIButton,
  HStack,
  Host,
  Image as UIImage,
  List,
  Menu,
  Section,
  Spacer,
  Text as UIText,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  font,
  foregroundStyle,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useState, type ComponentProps } from "react";
import { AccessibilityInfo, Modal } from "react-native";
import { runsComputer } from "../../../../packages/ui/src/access.ts";
import { computerLabel, machineName } from "../../../../packages/ui/src/format.ts";
import { startInstead } from "../../../../packages/ui/src/bots/reviewed-start.ts";
import { moveLine } from "../../../../packages/ui/src/bots/rule-words.ts";
import {
  endsTriesLine,
  RUNS_ON_WORDS,
  subscriptionName,
} from "../../../../packages/ui/src/bots/runs-on-words.ts";
import {
  agentWord,
  machineNote,
  machineRunsOnLine,
  moveSheet,
  useWhatStays,
  WORKS_ON_WORDS as W,
} from "../../../../packages/ui/src/bots/works-on-words.ts";
import { firstModel, modelsOf } from "../../../../packages/ui/src/bots/words.ts";
import { useYesToChange } from "../decides-itself.ts";
import { refusalWords } from "../presentation/composer.ts";
import { readsEarlier, runsOnLead } from "../presentation/runs-on.ts";
import { useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import { Words } from "./FormWords.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { ComposerLine } from "./ComposerLine.tsx";
import { Button, SHEET_TURNS } from "./ui.tsx";

/** Works on's value for this engine's own computer: its menu's tags are machine ids. */
const HOME = "";

/**
 * Works on and Runs on, as a section of the profile's form: once a machine works for this engine,
 * and only to a connection that manages it. Where the engine doesn't say its bots can work on one
 * (`botsElsewhere`), it lists only the machine this bot is set to work on, for the way back. With no
 * machine, Runs on alone is `runsOn`, the Model group's first row as on the Mac, while another
 * subscription here can be chosen. Its move sheet goes outside the form's host: a modal in
 * a row of the form opens only while that row is drawn, and the row under Runs on can be past the
 * screen's edge.
 */
export function useWhereItWorks(
  bot: Bot,
  state: ClawtrateState,
  /** The profile's own section look: its header and row background. */
  section: Omit<ComponentProps<typeof Section>, "children">,
) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const machines = (state.workMachines ?? []).filter(
    (each) => state.botsElsewhere || each.id === bot.worksOn,
  );
  // The machine the sheet moves it to (null: this engine's computer); undefined with no sheet.
  const [moving, setMoving] = useState<string | null | undefined>(undefined);
  const [moved, setMoved] = useState<{ botId: string; machine: string } | null>(null);
  // The menu marks what was chosen at once: drawn again, it marks where the bot works.
  const [tries, setTries] = useState(0);
  const home = computerLabel(state.connection.computer);
  const here = machines.find((each) => each.id === bot.worksOn);
  const value = redact(here?.name ?? home);
  const account = state.accounts.bindings.find((each) => each.botId === bot.id);
  const agent = account?.provider ?? "";
  const subscription = state.accounts.accounts.find((each) => each.id === account?.account);
  const runsOn = here
    ? agentWord(agent)
    : subscription && subscriptionName(subscription, state.accounts.accounts);
  const line = here ? machineRunsOnLine(agent, here) : null;
  const sheet = moving !== undefined && (
    <MoveSheet
      bot={bot}
      to={moving}
      state={state}
      onMoved={(machine) => {
        setMoved({ botId: bot.id, machine });
        AccessibilityInfo.announceForAccessibilityWithOptions(
          redact(W.movedNote(bot.name, machine)),
          { queue: true },
        );
      }}
      onClose={() => setMoving(undefined)}
    />
  );
  if (state.connection.engine !== true || !state.connection.canManage)
    return { section: null, runsOn: null, sheet };
  // A person kept from the engine's computer moves no bot: where it works and on what is said.
  const runs = runsComputer(state.connection);
  const shown = (
    <UIText testID="works-on-value" modifiers={[foregroundStyle(c["text-muted"])]}>
      {value}
    </UIText>
  );
  const runsOnRow = (
    <HStack spacing={12}>
      <VStack alignment="leading" spacing={2}>
        <Words>{RUNS_ON_WORDS.row}</Words>
        {line ? (
          <Words color="text-muted" sub>
            {redact(line)}
          </Words>
        ) : null}
      </VStack>
      <Spacer />
      {runsOn ? <Words color="text-muted">{redact(runsOn)}</Words> : null}
      {runs && (
        <UIImage
          systemName="chevron.right"
          size={13}
          color={c["text-faint"]}
          modifiers={[accessibilityHidden()]}
        />
      )}
    </HStack>
  );
  const runsOnShown = runs ? (
    <UIButton
      testID="profile-runs-on"
      onPress={() => setMoving(bot.worksOn ?? null)}
      modifiers={[
        accessibilityLabel(redact([RUNS_ON_WORDS.row, runsOn, line].filter(Boolean).join(", "))),
      ]}
    >
      {runsOnRow}
    </UIButton>
  ) : (
    runsOnRow
  );
  if (machines.length === 0) {
    const { choices, current } = moveSheet({
      bot,
      to: bot.worksOn ?? null,
      machines,
      accounts: state.accounts,
      connection: state.connection,
      picked: undefined,
    });
    const another = choices.some((each) => each.account !== current);
    return { section: null, runsOn: another ? runsOnShown : null, sheet };
  }
  const choose = (id: string) => {
    setTries((n) => n + 1);
    if (id === (bot.worksOn ?? HOME)) return;
    void Haptics.selectionAsync().catch(() => {});
    setMoving(id === HOME ? null : id);
  };
  return {
    section: (
      <Section {...section}>
        {/* Only the value is the menu: the name stays a heading of its own for VoiceOver's
            Headings rotor, which a button would swallow (#1947). */}
        <HStack>
          <Words header>{W.row}</Words>
          <Spacer />
          {runs ? (
            <Menu
              key={tries}
              testID="works-on"
              label={
                <HStack spacing={4}>
                  {shown}
                  <UIImage systemName="chevron.up.chevron.down" size={12} color={c["text-faint"]} />
                </HStack>
              }
              modifiers={[accessibilityLabel(`${W.row}, ${value}`)]}
            >
              {[
                { id: HOME, name: home, note: W.home },
                ...machines.map((each) => ({
                  id: each.id,
                  name: each.name,
                  note: machineNote(each),
                })),
              ].map((each) => (
                // A toggle in a menu is a checkable item: its first text the title, its second the
                // subtitle, which a picker's item drops.
                <Toggle
                  key={each.id}
                  isOn={each.id === (bot.worksOn ?? HOME)}
                  onIsOnChange={() => choose(each.id)}
                >
                  <UIText>{redact(each.name)}</UIText>
                  <UIText>{redact(each.note)}</UIText>
                </Toggle>
              ))}
            </Menu>
          ) : (
            shown
          )}
        </HStack>
        {runsOnShown}
        {moved?.botId === bot.id && (
          <Words color="text-muted" testID="moved-note">
            {redact(W.movedNote(bot.name, moved.machine))}
          </Words>
        )}
      </Section>
    ),
    runsOn: null,
    sheet,
  };
}

/**
 * What is signed in at `to` (null: this engine's computer), by the Mac's rule, in the app's page
 * sheet. Its states are plain lines; only the engine's refusal of Move is an alert.
 */
export function MoveSheet({
  bot,
  to,
  state,
  onMoved,
  onClose,
}: {
  bot: Bot;
  to: string | null;
  state: ClawtrateState;
  onMoved?: (machine: string) => void;
  onClose: () => void;
}) {
  const { c, scheme } = useTheme();
  const animation = useSheetAnimation();
  const { send, redact, redactExcerpt } = useRuntime();
  // As the bot was when the sheet opened: a move goes with the connection it was chosen on.
  const [stamp] = useState(() => gatewayStamp(state.connection));
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = state.bots.find((each) => each.id === bot.id) ?? bot;
  const sheet = moveSheet({
    bot: shown,
    to,
    machines: state.workMachines ?? [],
    accounts: state.accounts,
    connection: state.connection,
    picked,
    stays: useWhatStays(send, shown, to),
  });
  const { chosen } = sheet;
  const choice = sheet.choices.find((each) => each.account === chosen);
  const canMove = sheet.canMove && !busy;
  const binding = state.accounts.bindings.find((each) => each.botId === bot.id);
  const provider = binding?.provider;
  const askOn = state.connection.askFirst?.on;
  // Said before Move: the bot doesn't run where it can't ask first.
  const cantAsk = (agent: string) =>
    askOn && agent !== provider ? moveLine(shown, agent, askOn, shown.name) : null;
  const yesTo = useYesToChange();
  const only = shown.google?.choice !== undefined;
  const account = state.accounts.accounts.find((each) => each.id === chosen);
  const instead =
    canMove && to === null && sheet.same && account && binding
      ? startInstead(state.accounts, account, binding, { bot: shown.name, held: only })
      : null;
  const offered = withModelsOf(state.accounts, chosen);
  const keeps =
    binding !== undefined &&
    choice?.agent === binding.provider &&
    !(only && offered.models.some((each) => each.id === binding.model && each.noGoogle));
  const first = choice ? firstModel(offered, choice.agent, false, only) : null;
  // The Mac asks which model there. Here it is the first, said before Move.
  const listed =
    canMove && to === null && sheet.same && choice && !keeps && instead === null
      ? modelsOf(offered, choice.agent)
      : [];
  const row = listed.find((each) => each.id === first);
  // The program's own default says what it is today, or only which listed model it starts on.
  const starts =
    row?.id === DEFAULT_MODEL && row.today === undefined
      ? listed.find((each) => each.id === row.startingModelId)
      : row;
  const startsOn = starts?.id === DEFAULT_MODEL ? starts.today : (starts?.name ?? starts?.id);
  const move = async (withoutAsking?: string) => {
    if (!canMove || choice === undefined) return;
    setBusy(true);
    setError(null);
    const yes = withoutAsking === undefined ? {} : { withoutAsking };
    // Another subscription on this computer is the Mac's Runs on (`RunsOnSheet`), which the engine
    // takes before it has looked at that sign-in; a move between computers is judged on what the
    // engine found signed in there.
    try {
      await send(
        to === null && sheet.same
          ? {
              type: "changeBotAccount",
              botId: bot.id,
              account: choice.account,
              provider: choice.agent,
              model: instead?.model ?? (keeps ? binding.model : null) ?? first ?? "",
              effort: instead ? instead.effort : keeps ? binding.effort : null,
              ...yes,
              stamp,
            }
          : { type: "moveBot", botId: bot.id, worksOn: to, account: choice.account, ...yes, stamp },
      );
      onMoved?.(sheet.name);
      onClose();
    } catch (failure) {
      const words = refusalWords(failure, redactExcerpt);
      setError(words);
      setBusy(false);
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
    }
  };
  const muted = foregroundStyle(c["text-muted"]);
  const ends = canMove ? endsTriesLine(state.tasksByBot, [bot.id]) : null;
  const reads =
    sheet.same && choice && provider && choice.agent !== provider
      ? readsEarlier(agentWord(choice.agent))
      : null;
  let chats = null;
  if (canMove && choice && choice.agent !== provider && shown.ownModels) {
    const noGoogle =
      to === null
        ? account?.noGoogle
        : modelsThere(state.workMachines, to, choice.agent)?.every((each) => each.noGoogle);
    const blocked =
      shown.google?.agents?.[choice.agent] ?? (noGoogle ? shown.google?.choice : undefined);
    if (blocked === undefined) chats = RUNS_ON_WORDS.chatsGoBack(shown.name, shown.ownModels);
  }
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={animation}
      allowSwipeDismissal
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="move-bot"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <SheetHeader
          id="move-bot"
          bodyID="move-bot-body"
          title={redact(sheet.title)}
          cancel={{ testID: "move-bot-cancel", label: "Cancel", onPress: onClose }}
          action={{
            testID: "move-bot-confirm",
            label: redact(sheet.confirm),
            disabled: !canMove,
            busy,
            onPress: () =>
              choice &&
              yesTo(
                state,
                shown,
                choice.agent,
                choice.name,
                (withoutAsking) => void move(withoutAsking),
              ),
          }}
        />
        <Host testID="move-bot-body" style={{ flex: 1 }} colorScheme={scheme}>
          <List
            modifiers={[
              listStyle("insetGrouped"),
              scrollContentBackground("hidden"),
              background(c.bg),
              tint(c.accent),
            ]}
          >
            <Section
              header={
                <UIText testID="move-bot-lead" modifiers={[muted, font({ textStyle: "body" })]}>
                  {redact(sheet.same ? runsOnLead(shown.name) : sheet.lead)}
                </UIText>
              }
              footer={
                ends !== null ||
                reads !== null ||
                chats !== null ||
                instead !== null ||
                startsOn !== undefined ||
                sheet.states.length > 0 ||
                (error !== null && sheet.away === null) ? (
                  <VStack alignment="leading" spacing={6}>
                    {reads !== null ? (
                      <Words color="text-muted" sub testID="move-bot-reads">
                        {redact(reads)}
                      </Words>
                    ) : null}
                    {chats !== null ? (
                      <Words color="text-muted" sub testID="move-bot-models">
                        {redact(chats)}
                      </Words>
                    ) : null}
                    {ends !== null ? (
                      <Words color="text-muted" sub testID="move-bot-ends">
                        {ends}
                      </Words>
                    ) : null}
                    {startsOn !== undefined ? (
                      <Words color="text-muted" sub testID="move-bot-starts">
                        {[`${RUNS_ON_WORDS.itsModel(startsOn)}.`, starts?.note]
                          .filter(Boolean)
                          .join(" ")}
                      </Words>
                    ) : null}
                    {instead !== null ? (
                      <Words color="text-muted" sub testID="move-bot-model">
                        {redact(instead.line)}
                      </Words>
                    ) : null}
                    {sheet.states.map((line) => (
                      <Words key={line} color="text-muted" sub testID="move-bot-state">
                        {redact(line)}
                      </Words>
                    ))}
                    {error !== null && sheet.away === null ? (
                      <Words color="danger" sub testID="move-bot-error">
                        {error}
                      </Words>
                    ) : null}
                  </VStack>
                ) : undefined
              }
              modifiers={[listRowBackground(c["bg-bubble"])]}
            >
              {sheet.choices.map((each) => {
                const on = each.account === chosen;
                const where = W.signedInOn(sheet.name);
                const stops = cantAsk(each.agent);
                return (
                  <UIButton
                    key={each.account}
                    testID={`move-bot-choice-${each.agent}`}
                    onPress={() => setPicked(each.account)}
                    modifiers={[
                      accessibilityLabel(
                        redact(
                          [each.name, where, stops, on ? "Selected" : null]
                            .filter(Boolean)
                            .join(", "),
                        ),
                      ),
                    ]}
                  >
                    <HStack spacing={12}>
                      <VStack alignment="leading" spacing={2}>
                        <Words>{redact(each.name)}</Words>
                        <Words color="text-muted" sub>
                          {redact(where)}
                        </Words>
                        {stops !== null && (
                          <Words color="danger" sub testID="move-bot-cant-ask">
                            {redact(stops)}
                          </Words>
                        )}
                      </VStack>
                      <Spacer />
                      {on ? (
                        <UIImage
                          systemName="checkmark"
                          size={15}
                          color={c.accent}
                          modifiers={[accessibilityHidden()]}
                        />
                      ) : null}
                    </HStack>
                  </UIButton>
                );
              })}
            </Section>
          </List>
        </Host>
      </ScreenFrame>
    </Modal>
  );
}

/**
 * Above the composer, for a bot back from a machine with no subscription chosen here: it says so,
 * and Choose… opens its Runs on, with nothing chosen. Sending stays off (`Composer`).
 */
export function NeedsSubscriptionLine({ bot, state }: { bot: Bot; state: ClawtrateState }) {
  const { redact } = useRuntime();
  const { connection } = state;
  const [choosing, setChoosing] = useState(false);
  if (bot.needsSubscription !== true) return null;
  const words = redact(W.needsSubscription(bot.name, machineName(connection)));
  return (
    <ComposerLine testID="needs-subscription-line" words={words}>
      {connection.canManage && runsComputer(connection) && (
        <Button
          testID="needs-subscription-choose"
          small
          label={W.choose}
          onPress={() => setChoosing(true)}
        />
      )}
      {choosing && (
        <MoveSheet bot={bot} to={null} state={state} onClose={() => setChoosing(false)} />
      )}
    </ComposerLine>
  );
}
