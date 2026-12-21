// An email a bot asks to send (`send_gmail`), on the iPhone: the exact email and what became of it,
// as the engine recorded them. A phone is a paired device, never the person who connected the
// account (`maySend`), so it offers no Send: the card says where it can be sent from. Declining
// sends nothing, so a phone that answers cards offers Don't send while the email waits.

import type { ApprovalCard as Approval, ApprovalMail, Bot, GatewayStamp } from "@clawtrate/core";
import { useRef, useState } from "react";
import { View } from "react-native";
import { mailRows, mailShown, mailWords } from "../../../../packages/ui/src/cards/mail-words.ts";
import { useMachine } from "../machine.ts";
import { refusalWords, sendWait } from "../presentation/composer.ts";
import { fileSize } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH } from "../theme/index.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt } from "./ui.tsx";

export function MailCard({
  card,
  mail,
  bot,
  taskKey,
  opened,
  enabled,
}: {
  card: Approval;
  mail: ApprovalMail;
  bot: Bot;
  taskKey: string;
  opened: GatewayStamp;
  enabled: boolean;
}) {
  const { client, send, redact } = useRuntime();
  const machine = useMachine();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = mailShown(card, mail);
  const words = mailWords(shown, mail, bot.name, false, machine);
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
      setError(refusalWords(reason, redact));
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
      {mail.attachments.map((file, index) => (
        <Txt key={index} size={S["text-sm"]}>
          {redact(file.name)}
          <Txt size={S["text-sm"]} color="text-muted">
            {"  " + fileSize(file.size)}
          </Txt>
        </Txt>
      ))}
      {shown === "waiting" && (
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
