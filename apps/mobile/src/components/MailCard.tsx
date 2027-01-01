// An email a bot asks to send (`send_gmail`), on the iPhone: the exact email and what became of it,
// as the engine recorded them. A phone is a paired device, never the person who connected the
// account (`maySend`), so it offers no Send: the card says who can send it. Declining sends nothing,
// so a phone that answers cards offers Don't send while the email waits, unless the engine says no.

import type {
  ApprovalCard as Approval,
  ApprovalDraft,
  ApprovalMail,
  Bot,
  GatewayStamp,
} from "@clawtrate/core";
import { useRef, useState } from "react";
import { View } from "react-native";
import {
  mailRows,
  mailShown,
  mailWords,
  mayDecline,
  PRESS_LOST,
} from "../../../../packages/ui/src/cards/mail-words.ts";
import { useMachine } from "../machine.ts";
import { refusalWords, sendWait } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH } from "../theme/index.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt, useSpoken } from "./ui.tsx";

/** Who an email is from and to, its subject and its text: the card of one to send and of a draft. */
export function MailLetter({ mail }: { mail: ApprovalDraft & { bcc?: string[] } }) {
  const { redact } = useRuntime();
  return (
    <>
      <View style={{ gap: S["space-1"] }}>
        {mailRows(mail).map(([label, value]) => (
          <View key={label} style={{ flexDirection: "row", gap: S["space-2"] }}>
            <Txt size={S["text-sm"]} color="text-muted">
              {label}
            </Txt>
            <Txt size={S["text-sm"]} style={{ flexShrink: 1 }}>
              {redact(value)}
            </Txt>
          </View>
        ))}
      </View>
      <Txt weight="strong">{redact(mail.subject) || "No subject"}</Txt>
      <Txt>{redact(mail.body)}</Txt>
    </>
  );
}

export function MailCard({
  card,
  mail,
  bot,
  taskKey,
  opened,
  enabled,
  canApprove,
  noDeviceMark = false,
}: {
  card: Approval;
  mail: ApprovalMail;
  bot: Bot;
  taskKey: string;
  opened: GatewayStamp;
  enabled: boolean;
  canApprove: boolean;
  noDeviceMark?: boolean;
}) {
  const { client, send, redact } = useRuntime();
  const machine = useMachine();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = mailShown(card, mail);
  useSpoken(shown === "waiting" && error);
  // This phone offers no Send. Say who can send or why no device can be marked,
  // without asking the person to mark this phone.
  const who = card.canAnswer?.[0];
  const whose = noDeviceMark || (card.you?.answer === false && who && !who.you) ? card : {};
  const words = mailWords(shown, mail, bot.name, false, machine, whose, noDeviceMark);
  const decline = async () => {
    const state = client.store.get();
    if (!enabled || pending.current || !state.connection.canApprove) return;
    if (sendWait(opened, state) !== null) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await send({
        type: "resolveApproval",
        key: taskKey,
        approvalId: card.id,
        decision: "deny",
        expiresInDays: null,
        shownDigest: null,
      });
    } catch (reason) {
      setError(
        reason instanceof Error && reason.name === "OutcomeUnknownError"
          ? PRESS_LOST
          : refusalWords(reason, redact),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <RequestFrame testID="mail-card">
      <Txt testID="mail-title" accessibilityRole="header" weight="strong" size={S["text-lg"]}>
        {words.title}
      </Txt>
      <Txt testID="mail-line" size={S["text-sm"]} color="text-muted">
        {redact(words.line)}
      </Txt>
      <MailLetter mail={mail} />
      {shown === "waiting" && mayDecline(card, false, canApprove) && (
        <View style={{ flexDirection: "row" }}>
          <Button
            testID="mail-decline"
            label="Don't send"
            style={{ minHeight: TOUCH.taskRow }}
            disabled={!enabled || busy}
            busy={busy}
            onPress={() => void decline()}
          />
        </View>
      )}
      {error && shown === "waiting" && (
        <Txt accessibilityRole="alert" size={S["text-sm"]} color="danger">
          {error}
        </Txt>
      )}
    </RequestFrame>
  );
}
