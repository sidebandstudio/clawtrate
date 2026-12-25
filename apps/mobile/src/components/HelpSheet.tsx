// Get help on the engine (#1649), opened from a failed run's card: the engine's own facts
// (`help.check`, put into words by `@clawtrate/engine-client/help`) in a system list, each check its
// line with its reason and where it came from under it, since a phone has no "i" to hover. Check
// again asks the engine again, and so does the connection coming or going. A check's repair is the
// one the phone can make itself: Reconnect, its program's install, its sign-in by code, the bot's
// Runs on, or the model the run went by (#5230); a moved folder is confirmed on the computer. Where
// this person can't make the repair, the engine client's sentence for who can, or where, stands in
// its place. Under the checks, a bot that can answer may be asked to fix the problem
// (`help-ask.ts`): its new chat opens in the sheet's place. Closing drops what it found, as the
// Mac's does.
import type {
  ClawtrateState,
  EngineAgentKind,
  HelpCheck,
  HelpFix,
  HelpSubject,
} from "@clawtrate/core";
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
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  disabled,
  font,
  foregroundStyle,
  frame,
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
import { AccessibilityInfo, Linking, Modal } from "react-native";
import { ENGINE_AGENT_NAMES } from "../../../../packages/ui/src/bots/words.ts";
import { machineName } from "../../../../packages/ui/src/format.ts";
import { helpAsk, HELP_ASK_WORDS } from "../../../../packages/ui/src/help-ask.ts";
import {
  agentOf,
  fixLabel,
  HELP_WORDS,
  OUTCOME_WORDS,
} from "../../../../packages/ui/src/help-prompt.ts";
import {
  AGENT_FACTS,
  FIRST_RUN_WORDS as W,
  INSTALL_ENDS,
  scriptAddress,
} from "../../../../packages/ui/src/setup/first-run-words.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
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

/**
 * An install or sign-in pressed on the check for subscription `key`: its answer awaited, with what
 * it is doing; a sign-in's page and code, held by this sheet alone; or how it ended.
 */
type Doing =
  | { key: string; step: "busy" | "said"; words: string | null }
  | ({ key: string; step: "device"; url: string; code: string; expiresAt: number } & Mark)
  | ({ key: string; step: "paste"; url: string; expiresAt: number; sent: boolean } & Mark);
/** A sign-in's own mark (`id`); from an engine that gives none, whether it was seen running. */
type Mark = { id?: string; running?: boolean };

/** Whose sign-in a subscription's is: the agent's own, or a named subscription's. */
const signInOf = (account: string) => {
  const agent = agentOf(account) as EngineAgentKind;
  return account === `${agent}:${agent}` ? { agent } : { agent, profileId: account };
};

/** Why a sign-in didn't finish, where the engine says no more, as first run says it. */
const didntLine = (account: string) => {
  const { agent, profileId } = signInOf(account);
  const name = ENGINE_AGENT_NAMES[agent] ?? agent;
  return profileId === undefined ? W.signInDidntLine(name) : W.signInDidntNamedLine;
};

/**
 * The engine's record of a subscription's sign-in: the agent's row, or a named subscription's own
 * marks on its account, as first run reads them.
 */
const signInRecord = (state: ClawtrateState, account: string) => {
  const { agent, profileId } = signInOf(account);
  if (profileId === undefined) return state.engineAgents?.find((each) => each.agent === agent);
  const own = state.accounts.accounts.find((each) => each.id === profileId);
  return own === undefined
    ? undefined
    : {
        signingIn: own.ownSigningIn === true,
        lastSignIn: own.ownLastSignIn ?? null,
        lastSignInId: own.ownLastSignInId,
      };
};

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
  const [doing, setDoing] = useState<Doing | null>(null);
  const [choosing, setChoosing] = useState(false);
  const field = useNativeState("");
  const [typed, setTyped] = useState("");
  /** Set the moment a code goes: a second press sends nothing. */
  const codeSent = useRef(false);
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
  const stop = (key: string) =>
    void send({ type: "stopAgentSignIn", ...signInOf(key), away: true }).catch(() => {});
  const said = (key: string, words: string) => {
    setDoing({ key, step: "said", words });
    AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  };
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
  // Past its time the code is gone: the engine's sign-in is ended too.
  useEffect(() => {
    if (doing === null || !("expiresAt" in doing)) return;
    const timer = setTimeout(() => {
      said(doing.key, W.expired);
      stop(doing.key);
    }, doing.expiresAt - Date.now());
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doing]);
  // The engine's record says how the sign-in ended, as first run reads it: by its own mark; from an
  // engine that gives none, once it was seen running and is no longer. Signed in, the steps go and
  // the engine looks again; otherwise the sheet says why, and Sign in is offered again.
  const record =
    doing !== null && "expiresAt" in doing ? signInRecord(state, doing.key) : undefined;
  useEffect(() => {
    if (doing === null || !("expiresAt" in doing) || record === undefined) return;
    if (doing.id === undefined && !doing.running && record.signingIn)
      return setDoing({ ...doing, running: true });
    const ended =
      doing.id === undefined
        ? doing.running && !record.signingIn
        : record.lastSignInId === doing.id;
    if (!ended) return;
    const end = record.lastSignIn;
    if (end === "finished") {
      setDoing(null);
      return checkAgain();
    }
    said(
      doing.key,
      end === "code-refused"
        ? W.codeRefused
        : end === "expired"
          ? W.expired
          : `${W.signInDidnt} ${didntLine(doing.key)}`,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doing, record?.signingIn, record?.lastSignIn, record?.lastSignInId]);
  const close = () => {
    closing.current = true;
    // Closing leaves no sign-in waiting for a code that can't come.
    if (doing?.step === "device" || doing?.step === "paste") stop(doing.key);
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
    setDoing({ key, step: "busy", words: null });
    codeSent.current = false;
    void send({ type: "signInAgent", ...signInOf(key), away: true }).then((answer) => {
      // Answered once the sheet has gone: its page is never opened.
      if (closing.current) return answer.result === "started" ? stop(key) : undefined;
      if (answer.result === "failed")
        return said(key, `${W.signInDidnt} ${answer.line ?? didntLine(key)}`);
      if (!("way" in answer)) {
        setDoing(null);
        return checkAgain();
      }
      // Only an https page is opened.
      if (!answer.url.startsWith("https://")) {
        stop(key);
        return said(key, W.signInDidnt);
      }
      const { url, expiresAt } = answer;
      const mark = answer.id === undefined ? {} : { id: answer.id };
      if (answer.way === "device")
        return setDoing({ key, step: "device", url, code: answer.code, expiresAt, ...mark });
      setDoing({ key, step: "paste", url, expiresAt, sent: false, ...mark });
      void Linking.openURL(url).catch(() => {});
    }, refused);
  };
  const sendCode = (held: Extract<Doing, { step: "paste" }>) => {
    const code = typed.trim();
    if (codeSent.current || code === "") return;
    codeSent.current = true;
    field.set("");
    setTyped("");
    setDoing({ ...held, sent: true });
    void send({ type: "sendAgentSignInCode", ...signInOf(held.key), code }).catch(() => {
      said(held.key, W.codeRefused);
      stop(held.key);
    });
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
  const fixable = (help?.checks ?? []).some((check) => offeredFix(check) !== undefined);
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
  const steps = (held: Doing, name: string) => {
    if (held.step === "device")
      return (
        <>
          {note(W.deviceLine)}
          <UIText
            testID="help-sign-in-code"
            modifiers={[font({ textStyle: "title2", design: "monospaced" }), textSelection(true)]}
          >
            {held.code}
          </UIText>
          {bordered("help-sign-in-open", W.openThePage, () => {
            void Linking.openURL(held.url).catch(() => {});
          })}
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
                const mark = MARKS[check.outcome];
                const from = HELP_WORDS.from(check.source);
                const { account } = check;
                const held = doing !== null && doing.key === account ? doing : null;
                const offered = offeredFix(check);
                const agent = account === undefined ? "" : agentOf(account);
                const installs =
                  offered === "install"
                    ? state.engineAgents?.find((each) => each.agent === agent)
                    : undefined;
                const address = installs?.canInstall
                  ? scriptAddress(installs.installCommand)
                  : undefined;
                const spoken = [check.line, check.instead, check.reason, from].filter(Boolean);
                return (
                  // The engine checks each of its programs under one id.
                  <VStack key={`${check.id}:${index}`} alignment="leading" spacing={8}>
                    <HStack
                      testID={`help-${check.id}`}
                      alignment="top"
                      spacing={MARK_GAP}
                      modifiers={[
                        accessibilityElement("ignore"),
                        accessibilityLabel(`${OUTCOME_WORDS[check.outcome]}: ${spoken.join(" ")}`),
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
                        <UIText modifiers={[font({ textStyle: "subheadline" }), muted]}>
                          {check.reason}
                        </UIText>
                        <UIText modifiers={[font({ textStyle: "footnote" }), muted]}>{from}</UIText>
                      </VStack>
                    </HStack>
                    {offered ? (
                      <VStack
                        alignment="leading"
                        spacing={8}
                        modifiers={[padding({ leading: MARK_WIDTH + MARK_GAP })]}
                      >
                        {installs === undefined || address === undefined
                          ? null
                          : note(
                              W.runsInstaller(
                                "Install",
                                AGENT_FACTS[installs.agent].maker,
                                address,
                              ),
                            )}
                        {held?.step === "device" || held?.step === "paste"
                          ? null
                          : bordered(
                              `help-${check.id}-fix`,
                              fixLabel(check, offered),
                              () => repair(offered, account),
                              busy || held?.step === "busy",
                            )}
                        {held ? steps(held, ENGINE_AGENT_NAMES[agent] ?? agent) : null}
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
      </ScreenFrame>
    </Modal>
  );
}
