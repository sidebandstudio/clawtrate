import {
  allowedActionOf,
  ALWAYS_ANY_SITE,
  approvalHeadline,
  COMMAND_ASK_LINES,
  commandStart,
  decisionRefusal,
  shownExactly,
  WEB_ASK_CHARS,
  webAsk,
  type ApprovalCard as Approval,
  type ApprovalDecision,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { cutEnd } from "@clawtrate/core/web-address";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { alwaysAllowedLine, askedByRule } from "../../../../packages/ui/src/bots/rule-words.ts";
import {
  accountsLine,
  allowLabel,
  detailRows,
  resolvedView,
  sendableDecisions,
  whoAllows,
} from "../../../../packages/ui/src/cards/model.ts";
import {
  macBlockedWords,
  macBlockOf,
} from "../../../../packages/ui/src/cards/mac-blocked-words.ts";
import { macControlWords } from "../../../../packages/ui/src/cards/mac-control-words.ts";
import {
  draftWords,
  MAIL_TITLES,
  mailLineForOthers,
} from "../../../../packages/ui/src/cards/mail-words.ts";
import { stopAskingWords } from "../../../../packages/ui/src/cards/stop-asking-words.ts";
import {
  allowedOn,
  availableMac,
  engineMachine,
  machineName,
} from "../../../../packages/ui/src/format.ts";
import {
  aboutItsMac,
  macAllowedLine,
  macAsk,
  macScope,
} from "../../../../packages/ui/src/needs-you/words.ts";
import { refusalWords, sendWait } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH } from "../theme/index.ts";
import { FileNames } from "./FileNames.tsx";
import { MailCard, MailLetter } from "./MailCard.tsx";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt, useSpoken } from "./ui.tsx";

const MONO = { size: S["text-sm"], style: { fontFamily: FONTS.mono } };

/**
 * The start of a command (`commandStart`), three lines at most. The system marks a cut within a line
 * with "…"; one that falls at a line break gets its mark here, once the lines are laid out.
 */
function CommandStart({ text }: { text: string }) {
  const { width, fontScale } = useWindowDimensions();
  const at = `${width} ${fontScale} ${text}`;
  const [cut, setCut] = useState({ at: "", text: "" });
  const marked = cut.at === at;
  return (
    <Txt
      {...MONO}
      testID="approval-asked"
      numberOfLines={COMMAND_ASK_LINES}
      onTextLayout={
        marked
          ? undefined
          : ({ nativeEvent: { lines } }) => {
              const drawn = lines.map((line) => line.text).join("");
              if (lines.length >= COMMAND_ASK_LINES && drawn.length < text.length)
                setCut({ at, text: `${drawn.trimEnd()}…` });
            }
      }
    >
      {marked ? cut.text : text}
    </Txt>
  );
}

export function ApprovalCard({
  card,
  bot,
  taskKey,
  opened,
  enabled,
  connection,
  onRules,
}: {
  card: Approval;
  bot: Bot;
  taskKey: string;
  opened: GatewayStamp;
  enabled: boolean;
  connection: ConnectionState;
  /** Opens the bot's Rules, where an action allowed for good is taken back. */
  onRules?: (() => void) | undefined;
}) {
  const { client, send, redact, redactExcerpt } = useRuntime();
  const [error, setError] = useState<string | null>(null);
  useSpoken(error);
  const [details, setDetails] = useState(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  if (card.action?.mail)
    return (
      <MailCard
        card={card}
        mail={card.action.mail}
        bot={bot}
        taskKey={taskKey}
        opened={opened}
        enabled={enabled}
        canApprove={connection.canApprove}
        noDeviceMark={connection.noDeviceMark === true}
      />
    );
  const asked = card.plugin?.title ?? "";
  const prompt = aboutItsMac(card) ? macAsk(asked, allowedOn(connection)) : asked;
  // What a bot asks to change is one of its settings: only who may change that may allow it.
  const control = card.action?.macControl !== undefined;
  // The engine's own words about a bot's Mac say what is asked: they are the title, not "Get more access".
  const itsMac = card.action?.computer !== undefined || card.action?.macBlocked !== undefined;
  const on = allowedOn(connection);
  const machine = on === undefined ? machineName(connection) : macAsk("this Mac", on);
  const block = macBlockOf(card.action);
  const blocked = block && macBlockedWords(block, bot.name, machine, false);
  const installs = card.action?.computer === "consent" && card.action.installClawtrate === true;
  const again = installs ? card.action?.reinstallFor : undefined;
  const setup = card.action?.computer !== undefined && card.action.computer !== "consent";
  const macLine = blocked
    ? blocked.line
    : again !== undefined
      ? `${again} can already ${macScope(card.action?.macLevel, on)}. Allow installs Clawtrate on it again.`
      : installs
        ? `Allow installs Clawtrate on ${machine}.`
        : setup
          ? `Use Screen Sharing if you’re away from ${machine}.`
          : undefined;
  const headline =
    card.action && !control && !itsMac ? approvalHeadline(card.action, prompt) : null;
  const mac = control ? engineMachine(connection) : undefined;
  const asks = control
    ? macControlWords(bot.name, mac)
    : card.stopAsking && stopAskingWords(bot.name);
  const mayChange = (now: ConnectionState) =>
    control ? availableMac(now) !== undefined : now.canManage;
  // A draft waits with its own words; once answered it reads as any approval, with the draft inside.
  const draft =
    card.draft && card.status === "pending" ? draftWords(card.draft.from, bot.name) : undefined;
  const title = redact(draft?.title ?? asks?.title ?? blocked?.title ?? headline?.words ?? prompt);
  const reason = draft?.line ?? asks?.line ?? macLine ?? card.action?.reason;
  // A credential is hidden before a long address is cut, so the cut leaves no part of one.
  const web = headline && webAsk(card.action, redact(prompt));
  // A command still to be allowed: what would not show is written as its code, here and in Details.
  const command =
    headline && card.status === "pending" && card.action?.kind === "command" && card.action.command
      ? shownExactly(redact(card.action.command))
      : null;
  const call = command ?? (headline && redact(headline.call));
  // The address or the search a web request is for: on the card itself, and text alone.
  const webText = web && web.short(WEB_ASK_CHARS);
  const mono = (testID: string, text: string) => (
    <Txt testID={testID} {...MONO}>
      {text}
    </Txt>
  );
  const allowed = card.decision === "allow-always" ? allowedActionOf(card.action) : null;
  if (card.status === "allowed" && allowed) {
    const line = redact(alwaysAllowedLine(bot.name, allowed));
    return (
      // Inset as the chat's engine lines are, with Rules under it at the same edge.
      <View style={{ alignItems: "flex-start", paddingHorizontal: 14, paddingTop: 5 }}>
        <Txt testID="approval-always-line" size={S["text-sm"]} color="text-muted">
          {line}
        </Txt>
        {onRules && (
          <Button
            testID="approval-rules"
            label="Rules"
            variant="quiet"
            small
            spoken={`${bot.name}'s rules`}
            onPress={onRules}
            style={{ paddingHorizontal: 0 }}
          />
        )}
      </View>
    );
  }
  // Installing Clawtrate again for a bot that has its Mac gives the bot nothing new.
  const consent = card.action?.computer === "consent" && again === undefined;
  if (card.status !== "pending") {
    // An email from someone else's account: how it ended, and that its person was asked.
    if (card.mailState)
      return (
        <RequestFrame testID="mail-card">
          <Txt testID="mail-title" accessibilityRole="header" weight="strong" size={S["text-lg"]}>
            {MAIL_TITLES[card.mailState]}
          </Txt>
          <Txt testID="mail-line" size={S["text-sm"]} color="text-muted">
            {redact(mailLineForOthers(card.plugin?.title ?? "", card.mailState))}
          </Txt>
        </RequestFrame>
      );
    const view = resolvedView(card, [bot], bot, undefined, mac);
    // A yes is followed by the engine's own look at the Mac, which can still fail.
    const checking = card.action?.macAccess === "checking";
    const tag =
      !itsMac || card.status !== "allowed"
        ? view.tag
        : checking
          ? "Answered"
          : blocked
            ? "Checked again"
            : "Allowed";
    const outcome = blocked
      ? redact(blocked.settled)
      : consent && card.status === "allowed" && !checking
        ? redact(macAllowedLine(card, bot.name, machine))
        : asks
          ? redact(view.sentence)
          : title;
    const what = webText ?? call;
    return (
      <RequestFrame
        testID="approval-folded"
        folded
        // A draft inside is read line by line, as on the waiting card, not in one breath.
        {...(card.draft ? {} : { label: [`${tag}. ${outcome}`, what].filter(Boolean).join(". ") })}
      >
        <Txt size={S["text-sm"]} weight="medium">
          {tag}
        </Txt>
        <Txt color="text-muted">{outcome}</Txt>
        <FileNames files={card.plugin?.files} />
        {what && mono("approval-call", what)}
        {card.draft && <MailLetter mail={card.draft} />}
      </RequestFrame>
    );
  }

  // Where the text was cut, it can end in the first part of a secret.
  const hide = card.plugin?.detailCut ? redactExcerpt : redact;
  const text = !card.mailState && card.plugin?.detail ? hide(card.plugin.detail) : "";
  // A message to another bot can already end the prompt, folded onto one line.
  const suffix = `: ${text.replace(/\s+/gu, " ").trim()}`;
  const repeated = (card.plugin?.toBot || card.plugin?.files) && text && title.endsWith(suffix);
  const detail = text && !text.trim() ? "The text is blank." : shownExactly(text);
  const preview = cutEnd(detail, 160);
  const more = preview !== detail;
  const decisions = sendableDecisions(card, false, connection);
  // With a team, and on a card for the owner alone, the engine says what it takes from this device.
  const { answer: mayAllow = true, decline: mayDecline = true } = card.you ?? {};
  const cant =
    asks && !mayChange(connection)
      ? asks.notHere
      : !mayAllow &&
        whoAllows(card, allowedOn(connection) ?? machineName(connection), connection.noDeviceMark);
  const decide = async (decision: ApprovalDecision) => {
    const state = client.store.get();
    if (
      !enabled ||
      pending.current ||
      !state.connection.canApprove ||
      (asks && decision !== "deny" && !mayChange(state.connection)) ||
      sendWait(opened, state) !== null
    )
      return;
    if (!decisions.has(decision) || decisionRefusal(card, decision) !== null) return;
    pending.current = true;
    setBusy(decision);
    setError(null);
    try {
      await send({
        type: "resolveApproval",
        key: taskKey,
        approvalId: card.id,
        ...(installs && decision !== "deny" && { installClawtrate: true as const }),
        decision,
        expiresInDays: null,
        shownDigest: null,
      });
      void Haptics.notificationAsync(
        decision === "deny"
          ? Haptics.NotificationFeedbackType.Warning
          : Haptics.NotificationFeedbackType.Success,
      ).catch(() => {});
    } catch (reason) {
      setError(refusalWords(reason, redact));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  // A draft is saved once or not at all, as on the desktop.
  const always = !draft && mayAllow && decisions.has("allow-always");
  // The engine's `allow-once` on its Mac's card lasts for the task, unless it offers no lasting yes.
  const run = consent && decisions.has("allow-run");
  const forTask = card.allowedDecisions.includes("allow-always");
  const once = draft
    ? "Save draft"
    : consent
      ? forTask
        ? "Allow for this task"
        : "Allow for this run"
      : blocked
        ? "Check again"
        : setup
          ? `Open Settings on ${machine}`
          : allowLabel({ always });
  const no = draft
    ? "Don't save"
    : blocked
      ? "Not now"
      : again !== undefined
        ? "Stop"
        : "Don't allow";
  const ends = accountsLine(card, bot.name);
  const answer = (decision: ApprovalDecision, label: string, testID: string, primary = false) => (
    <Button
      testID={testID}
      label={label}
      style={{ minHeight: TOUCH.taskRow }}
      {...(primary ? { variant: "primary" as const } : {})}
      disabled={!enabled || busy !== null}
      busy={busy === decision}
      onPress={() => void decide(decision)}
    />
  );
  return (
    <RequestFrame testID="approval-card">
      <Txt size={S["text-sm"]} weight="medium" color="warn">
        {redact(`Approval · ${bot.name}`)}
      </Txt>
      <Txt testID="approval-title" accessibilityRole="header" weight="strong" size={S["text-lg"]}>
        {repeated ? title.slice(0, -suffix.length) : title}
      </Txt>
      <FileNames files={card.plugin?.files} />
      {webText && mono("approval-asked", webText)}
      {/* What a command is for comes before it, for whoever doesn't read code. */}
      {command && reason && (
        <Txt testID="approval-reason" size={S["text-sm"]} numberOfLines={3}>
          {redact(reason)}
        </Txt>
      )}
      {command && <CommandStart text={commandStart(command)} />}
      {!command && reason && (
        <Txt testID="approval-reason" size={S["text-sm"]} color="text-muted">
          {redact(reason)}
        </Txt>
      )}
      {card.ruleAsked && (
        <Txt testID="approval-rule" size={S["text-sm"]} color="text-muted">
          {redact(askedByRule(bot.name))}
        </Txt>
      )}
      {card.draft && <MailLetter mail={card.draft} />}
      {detail && !(more && details) && <Txt testID="approval-detail">{preview}</Txt>}
      {detailRows(text, card.plugin?.detailCut).map(({ label, value }) => (
        <Txt
          key={label}
          testID={`approval-${label.toLowerCase()}`}
          size={S["text-sm"]}
          color="text-muted"
        >
          {value}
        </Txt>
      ))}
      {(call || more) && (
        <View style={{ alignItems: "flex-start", gap: S["space-2"] }}>
          <Button
            testID="approval-details"
            label={details ? "Hide details" : "Details"}
            {...(more && !details && { hint: "Shows the rest of the text." })}
            variant="quiet"
            small
            onPress={() => setDetails(!details)}
            // Its words line up with the card's text above.
            style={{ paddingHorizontal: 0 }}
          />
          {/* The card shows three lines of a command's reason at most, as on the Mac: all of it is here. */}
          {details && command && reason && (
            <Txt testID="approval-reason-whole" size={S["text-sm"]}>
              {redact(reason)}
            </Txt>
          )}
          {details && more && <Txt testID="approval-detail">{detail}</Txt>}
          {details && call && mono("approval-call", call)}
        </View>
      )}
      {cant && (
        <Txt testID="approval-who" color="text-muted">
          {redact(cant)}
        </Txt>
      )}
      {ends && (
        <Txt testID="approval-ends" size={S["text-sm"]} color="text-muted">
          {redact(ends)}
        </Txt>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
        {!cant && run && answer("allow-run", "Allow for this run", "approval-run", true)}
        {!cant &&
          decisions.has("allow-once") &&
          answer("allow-once", once, "approval-approve", !run)}
        {always &&
          answer("allow-always", web?.site ? ALWAYS_ANY_SITE : "Always allow", "approval-always")}
        {mayDecline && answer("deny", no, "approval-deny")}
      </View>
      {error && (
        <Txt accessibilityRole="alert" size={S["text-sm"]} color="danger">
          {error}
        </Txt>
      )}
    </RequestFrame>
  );
}
