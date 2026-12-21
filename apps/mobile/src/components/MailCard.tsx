// An email a bot asks to send (`send_gmail`), on the iPhone: the exact email and what became of it,
// as the engine recorded them. A phone is a paired device, never the person who connected the
// account (`maySend`), so it offers no Send: the card says who can approve it.

import type { ApprovalCard as Approval, ApprovalMail, Bot } from "@clawtrate/core";
import { View } from "react-native";
import { mailRows, mailShown, mailWords } from "../../../../packages/ui/src/cards/mail-words.ts";
import { fileSize } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Txt } from "./ui.tsx";

export function MailCard({ card, mail, bot }: { card: Approval; mail: ApprovalMail; bot: Bot }) {
  const { redact } = useRuntime();
  const words = mailWords(mailShown(card, mail), mail, bot.name, false);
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
    </RequestFrame>
  );
}
