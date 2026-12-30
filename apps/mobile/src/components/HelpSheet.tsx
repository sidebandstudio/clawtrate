// Get help on the engine (#1649), opened from a failed run's card: the engine's own facts
// (`help.check`, put into words by `@clawtrate/engine-client/help`) in a system list, each check its
// line with its reason and where it came from under it, since a phone has no "i" to hover. Check
// again asks the engine again, and so does the connection coming or going. A check's repair is the
// one the phone can make itself: Reconnect, its program's install, its sign-in by code
// (`agent-sign-in.ts`), the bot's Runs on, or the model the run went by (#5230); a moved folder is
// confirmed on the computer. Where this person can't make the repair, the engine client's sentence
// for who can, or where, stands in its place. Under the checks, a bot that can answer may be asked
// to fix the problem (`help-ask.ts`): its new chat opens in the sheet's place. Closing drops what it
// found, as the Mac's does.
import type { HelpCheck, HelpFix, HelpSubject } from "@clawtrate/core";
import {
  Button,
  HStack,
  Host,
  Image,
  List,
  Section,
  Text as UIText,
  TextField,
  useNativeState,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityHint,
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  disabled,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  listRowBackground,
  listStyle,
  onSubmit,
  padding,
  scrollContentBackground,
  textInputAutocapitalization,
  textSelection,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { AccessibilityInfo, Linking, Modal, Platform, Share } from "react-native";
import { signInOf, useAgentSignIn, type Doing } from "../agent-sign-in.ts";
import { ENGINE_AGENT_NAMES } from "../../../../packages/ui/src/bots/words.ts";
import { mayUpdateAgent } from "../../../../packages/ui/src/setup/agent-update.ts";
import { machineName } from "../../../../packages/ui/src/format.ts";
import { helpAsk, HELP_ASK_WORDS } from "../../../../packages/ui/src/help-ask.ts";
import { fixLabel, HELP_WORDS, OUTCOME_WORDS } from "../../../../packages/ui/src/help-prompt.ts";
import {
  DEVICE_LINE,
  FIRST_RUN_WORDS as W,
  INSTALL_ENDS,
} from "../../../../packages/ui/src/setup/first-run-words.ts";
import {
  helpReport,
  offersReport,
  reportLink,
  REPORT_WORDS as R,
} from "../../../../packages/ui/src/help-report.ts";
import { APP_VERSION } from "../host/index.ts";
import { copyAndSay } from "../screens/SelectText.tsx";
import { refusalWords } from "../presentation/composer.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { AgentUpdate, helpProgram } from "./AgentUpdate.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { mainButton, SHEET_TURNS } from "./ui.tsx";
import { MoveSheet } from "./WhereItWorks.tsx";

const MARKS: Record<
  HelpCheck["outcome"],
  { symbol: NonNullable<ComponentProps<typeof Image>["systemName"]>; color: ColorToken }
> = {
  ok: { symbol: "checkmark.circle.fill", color: "accent" },
  problem: { symbol: "exclamationmark.triangle.fill", color: "danger" },
  waiting: { symbol: "clock", color: "text-muted" },
  unknown: { symbol: "questionmark.circle", color: "text-muted" },
  note: { symbol: "info.circle", color: "text-muted" },
};

/** The mark's column: a repair under a check lines up with its words. */
const MARK_WIDTH = 24;
const MARK_GAP = 12;

export function HelpSheet({
  subject,
  onClose,
  onModel,
  onOpenTask,
}: {
  subject: HelpSubject;
  onClose: () => void;
  /** Change model: the menu of the model the run went by, where the sheet was opened has one. */
  onModel?: (() => void) | undefined;
  /** Opens a chat in the sheet's place; with none, no bot is offered to ask. */
  onOpenTask?: ((target: { botId: string; key: string }) => void) | undefined;
}) {
  const { c, scheme } = useTheme();
  const sheet = useSheetAnimation();
  const { send, redactExcerpt } = useRuntime();
  const state = useClawtrateState();
  const help = state.help ?? null;
  const busy = !help || help.status !== "ready";
  const bot = state.bots.find((each) => each.id === subject.botId);
  const [report, setReport] = useState<string | null>(null);
  // Back keeps what the person wrote until Get help closes.
  const edited = useRef<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const field = useNativeState("");
  const [typed, setTyped] = useState("");
  const closing = useRef(false);
  // Gone without Close too: what is answered after opens nothing.
  useEffect(() => {
    closing.current = false;
    return () => void (closing.current = true);
  }, []);
  /** Set the moment Ask goes: a second press makes no second chat. */
  const asked = useRef(false);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const checkAgain = () => void send({ type: "helpCheck" }).catch(() => {});
  const signIn = useAgentSignIn(state, checkAgain);
  const { doing, setDoing, said } = signIn;
  // Checks as the sheet opens, and again once the connection comes or goes, or its checks are gone,
  // so what it says stays true of the connection there is (the Mac's GetHelp).
  const connected = state.connection.status === "connected";
  const { target } = state.connection;
  const gone = !help;
  const was = useRef<{ connected: boolean; target: number; gone: boolean } | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = { connected, target, gone };
    const again =
      before === null ||
      (!closing.current &&
        (before.connected !== connected || before.target !== target || (gone && !before.gone)));
    if (again) void send({ type: "helpCheck", subject }).catch(() => {});
    // The subject is the one the sheet opened with: another opens another sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, connected, target, gone]);
  const close = () => {
    closing.current = true;
    signIn.leave();
    void send({ type: "helpClose" }).catch(() => {});
    onClose();
  };
  const repair = (fix: HelpFix, key: string | undefined) => {
    if (busy) return;
    if (fix === "reconnect") return void send({ type: "retry" }).catch(() => {});
    if (fix === "subscription") return setChoosing(true);
    if (fix === "model") {
      close();
      return onModel?.();
    }
    if (key === undefined) return;
    const { agent } = signInOf(key);
    const name = ENGINE_AGENT_NAMES[agent] ?? agent;
    const refused = (failure: unknown) => said(key, refusalWords(failure, redactExcerpt));
    if (fix === "install") {
      setDoing({ key, step: "busy", words: W.installing(name) });
      void send({ type: "installAgent", agent }).then((end) => {
        if (end.result !== "failed") {
          setDoing(null);
          return checkAgain();
        }
        const title = end.reason === "busy" ? W.beingInstalled(name) : W.didntInstall(name);
        const why = INSTALL_ENDS[end.reason]?.(name, machineName(state.connection));
        said(key, why ? `${title} ${why}` : title);
      }, refused);
      return;
    }
    signIn.start(key);
  };
  const sendCode = (held: Extract<Doing, { step: "paste" }>) => {
    if (!signIn.sendCode(held, typed.trim())) return;
    field.set("");
    setTyped("");
  };
  // A moved folder is confirmed only on the computer, in Settings.
  const offeredFix = ({ fix }: HelpCheck) =>
    fix === "reconnect" ||
    fix === "install" ||
    fix === "sign-in" ||
    (fix === "subscription" && bot !== undefined) ||
    (fix === "model" && onModel !== undefined)
      ? fix
      : undefined;
  const program = helpProgram(state, subject.botId);
  const fixable =
    (program?.canUpdate && mayUpdateAgent(state.connection)) ||
    (help?.checks ?? []).some((check) => offeredFix(check) !== undefined);
  const taker = onOpenTask ? helpAsk(state) : null;
  // The person's own message, in a new chat with the bot. Closed meanwhile, the chat waits in the
  // list.
  const ask = () => {
    if (busy || asked.current || taker === null || taker === "none") return;
    const to = taker.bot.id;
    asked.current = true;
    setAsking(true);
    setRefused(null);
    void send({ type: "createTask", botId: to, text: taker.text, label: null })
      .then(
        ({ key }) => {
          if (closing.current) return;
          close();
          onOpenTask?.({ botId: to, key });
        },
        (failure: unknown) => {
          const words = refusalWords(failure, redactExcerpt);
          setRefused(words);
          AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
        },
      )
      .finally(() => {
        asked.current = false;
        setAsking(false);
      });
  };
  const status = busy ? HELP_WORDS.checking : refused;
  const muted = foregroundStyle(c["text-muted"]);
  const note = (words: string, color: ColorToken = "text-muted") => (
    <UIText modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c[color])]}>
      {words}
    </UIText>
  );
  const bordered = (testID: string, label: string, onPress: () => void, off = false) => (
    <Button
      testID={testID}
      label={label}
      onPress={onPress}
      modifiers={[buttonStyle("bordered"), disabled(off), tint(c.accent)]}
    />
  );
  /** What a check's repair shows under it, while this sheet makes it. */
  const steps = (held: Doing) => {
    const { agent } = signInOf(held.key);
    const name = ENGINE_AGENT_NAMES[agent] ?? agent;
    if (held.step === "device")
      return (
        <>
          {note(DEVICE_LINE[agent] ?? W.deviceLine)}
          <UIText
            testID="help-sign-in-code"
            modifiers={[font({ textStyle: "title2", design: "monospaced" }), textSelection(true)]}
          >
            {held.code}
          </UIText>
          <HStack spacing={8}>
            {bordered("help-sign-in-open", W.openThePage, () => {
              void Linking.openURL(held.url).catch(() => {});
            })}
            {/* As on the Mac, Cancel only where the engine's row has `signsInBy`, as Kiro's:
                Codex's code has none there either. */}
            {state.engineAgents?.find((each) => each.agent === agent)?.signsInBy === undefined
              ? null
              : bordered("help-sign-in-cancel", W.cancel, () => signIn.cancel(held.key))}
          </HStack>
          {note(W.waitingForEntry)}
        </>
      );
    if (held.step === "paste")
      return (
        <>
          {note(W.pasteLine(name))}
          {held.sent ? null : (
            <HStack spacing={8}>
              <TextField
                testID="help-sign-in-paste"
                text={field}
                onTextChange={setTyped}
                modifiers={[
                  accessibilityLabel(W.pasteCode),
                  autocorrectionDisabled(),
                  textInputAutocapitalization("never"),
                  onSubmit(() => sendCode(held)),
                ]}
              >
                <TextField.Placeholder>
                  <UIText modifiers={[muted]}>{W.pasteCode}</UIText>
                </TextField.Placeholder>
              </TextField>
              {bordered("help-sign-in-send", W.signIn, () => sendCode(held), typed.trim() === "")}
            </HStack>
          )}
          {held.sent
            ? note(W.waitingFor(name))
            : bordered("help-sign-in-open", W.openSignInPage, () => {
                void Linking.openURL(held.url).catch(() => {});
              })}
        </>
      );
    return held.words === null
      ? null
      : note(held.words, held.step === "said" ? "danger" : "text-muted");
  };
  const content =
    report !== null ? (
      <ReportPage
        initial={report}
        back={(text) => {
          if (text !== report) edited.current = text;
          setReport(null);
        }}
      />
    ) : (
      <>
        <SheetHeader
          id="help"
          bodyID="help-body"
          title={HELP_WORDS.title}
          cancel={{ testID: "help-close", label: "Close", onPress: close }}
          action={{
            testID: "help-check",
            label: HELP_WORDS.checkAgain,
            disabled: busy,
            busy,
            onPress: checkAgain,
          }}
        />
        <Host testID="help-body" style={{ flex: 1 }} colorScheme={scheme}>
          <List
            modifiers={[
              listStyle("insetGrouped"),
              scrollContentBackground("hidden"),
              background(c.bg),
              tint(c.accent),
            ]}
          >
            <Section
              header={<UIText modifiers={[muted]}>{HELP_WORDS.engineLead}</UIText>}
              footer={
                status === null ? undefined : (
                  <UIText testID="help-status" modifiers={[muted]}>
                    {status}
                  </UIText>
                )
              }
              modifiers={[listRowBackground(c["bg-bubble"])]}
            >
              {(help?.checks ?? []).map((check, index) => {
                const here = program && check.id === "program";
                const old = here && program.programNeeds;
                const outcome = old
                  ? program.updateWaits || program.updating
                    ? "waiting"
                    : "problem"
                  : check.outcome;
                const mark = MARKS[outcome];
                const reason = old && check.outcome === "ok" ? null : check.reason;
                const from = HELP_WORDS.from(check.source);
                const { account } = check;
                const held = doing !== null && doing.key === account ? doing : null;
                const offered = offeredFix(check);
                const spoken = [check.line, check.instead, reason, from].filter(Boolean);
                return (
                  // The engine checks each of its programs under one id.
                  <VStack key={`${check.id}:${index}`} alignment="leading" spacing={8}>
                    <HStack
                      testID={`help-${check.id}`}
                      alignment="top"
                      spacing={MARK_GAP}
                      modifiers={[
                        accessibilityElement("ignore"),
                        accessibilityLabel(`${OUTCOME_WORDS[outcome]}: ${spoken.join(" ")}`),
                      ]}
                    >
                      <Image
                        systemName={mark.symbol}
                        color={c[mark.color]}
                        modifiers={[frame({ width: MARK_WIDTH })]}
                      />
                      <VStack alignment="leading" spacing={2}>
                        <UIText modifiers={[foregroundStyle(c.text)]}>{check.line}</UIText>
                        {check.instead ? note(check.instead, "text") : null}
                        {reason && (
                          <UIText modifiers={[font({ textStyle: "subheadline" }), muted]}>
                            {reason}
                          </UIText>
                        )}
                        <UIText modifiers={[font({ textStyle: "footnote" }), muted]}>{from}</UIText>
                      </VStack>
                    </HStack>
                    {here && (
                      <AgentUpdate
                        key={program.agent}
                        row={program}
                        state={state}
                        subject={subject}
                        busy={busy}
                      />
                    )}
                    {offered ? (
                      <VStack
                        alignment="leading"
                        spacing={8}
                        modifiers={[padding({ leading: MARK_WIDTH + MARK_GAP })]}
                      >
                        {held?.step === "device" || held?.step === "paste"
                          ? null
                          : bordered(
                              `help-${check.id}-fix`,
                              fixLabel(check, offered),
                              () => repair(offered, account),
                              busy || held?.step === "busy",
                            )}
                        {held ? steps(held) : null}
                      </VStack>
                    ) : null}
                  </VStack>
                );
              })}
            </Section>
            {taker === null ? null : (
              <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
                {taker === "none" ? (
                  <UIText testID="help-ask-none" modifiers={[muted]}>
                    {HELP_ASK_WORDS.none(fixable)}
                  </UIText>
                ) : (
                  // The sheet's one main button only where no check has a repair of its own.
                  <Button
                    testID="help-ask"
                    label={HELP_ASK_WORDS.ask(taker.bot.name)}
                    onPress={ask}
                    modifiers={[
                      ...(fixable ? [buttonStyle("bordered"), tint(c.accent)] : mainButton(c)),
                      disabled(busy || asking),
                    ]}
                  />
                )}
              </Section>
            )}
            {help && offersReport(help) ? (
              <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
                {bordered(
                  "help-report",
                  R.title,
                  () => {
                    setReport(
                      edited.current ??
                        helpReport(
                          help,
                          {
                            version: APP_VERSION,
                            engine: true,
                            system: { name: "iOS", version: String(Platform.Version) },
                          },
                          state.connection.serverVersion,
                        ),
                    );
                  },
                  busy || asking,
                )}
              </Section>
            ) : null}
          </List>
        </Host>
        {choosing && bot ? (
          <MoveSheet
            bot={bot}
            to={bot.worksOn ?? null}
            state={state}
            onClose={() => {
              setChoosing(false);
              checkAgain();
            }}
          />
        ) : null}
      </>
    );
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={sheet}
      allowSwipeDismissal
      onRequestClose={close}
    >
      <ScreenFrame
        testID="help-sheet"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        {content}
      </ScreenFrame>
    </Modal>
  );
}

function ReportPage({ initial, back }: { initial: string; back: (text: string) => void }) {
  const { c, scheme } = useTheme();
  const field = useNativeState(initial);
  const [text, setText] = useState(initial);
  const [status, setStatus] = useState("");
  const link = reportLink(text);
  const notice = link.paste ? `${R.notice} ${R.paste}` : R.notice;
  const failed = (words: string) => {
    setStatus(words);
    AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  };
  const copy = async () => {
    const copied = await copyAndSay(text, R.copied);
    setStatus(copied ? R.copied : "Couldn't copy the report.");
    return copied;
  };
  const github = async () => {
    if (link.paste && !(await copy())) return;
    await Linking.openURL(link.url).catch(() => failed("Couldn't open GitHub."));
  };
  const rows = [listRowBackground(c["bg-bubble"])];
  const buttons = [buttonStyle("bordered"), tint(c.accent)];
  const muted = [font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])];
  return (
    <>
      <SheetHeader
        id="help-report"
        bodyID="help-report-body"
        title={R.title}
        cancel={{ testID: "help-report-back", label: R.back, onPress: () => back(text) }}
        action={{ testID: "help-report-copy", label: R.copy, onPress: () => void copy() }}
      />
      <Host testID="help-report-body" style={{ flex: 1 }} colorScheme={scheme}>
        <List
          modifiers={[
            listStyle("insetGrouped"),
            scrollContentBackground("hidden"),
            background(c.bg),
            tint(c.accent),
          ]}
        >
          <Section modifiers={rows}>
            <UIText modifiers={muted}>{R.edit}</UIText>
            <TextField
              testID="help-report-text"
              axis="vertical"
              text={field}
              onTextChange={(value) => {
                setText(value);
                setStatus("");
              }}
              modifiers={[
                accessibilityLabel(R.field),
                autocorrectionDisabled(),
                lineLimit({ min: 9, max: 16 }),
              ]}
            />
            {status ? <UIText modifiers={muted}>{status}</UIText> : null}
          </Section>
          <Section modifiers={rows}>
            <Button
              testID="help-report-share"
              label="Share report…"
              modifiers={buttons}
              onPress={() => {
                void Share.share({ message: text }).catch(() =>
                  failed("Couldn't share the report."),
                );
              }}
            />
            <VStack alignment="leading" spacing={8}>
              <UIText testID="help-report-notice" modifiers={muted}>
                {notice}
              </UIText>
              <Button
                testID="help-report-github"
                label={R.github}
                modifiers={[...buttons, accessibilityHint(notice)]}
                onPress={() => void github()}
              />
            </VStack>
          </Section>
        </List>
      </Host>
    </>
  );
}
