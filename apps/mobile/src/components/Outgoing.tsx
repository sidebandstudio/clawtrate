// Your message while core's outbox holds it (presentation/outbox.ts), or while core creates the
// task it starts: right-aligned, in the raised fill until the gateway accepts it and in your
// colour then, with the line about its delivery, the gateway's words when it refused it, and
// the reason an action failed (`note`) above the buttons. VoiceOver reads the message with
// its state. When a message has only files, the delivery line supplies the state, including
// Sent once the gateway accepts it. Quoted lines use the same `SentText` as sent messages.

import type { ReactNode } from "react";
import { View } from "react-native";
import { outgoingLabel, type OutgoingRow } from "../presentation/outbox.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { SentText } from "./MessageActions.tsx";
import { Button, Txt } from "./ui.tsx";

export function Outgoing<C extends string>({
  row,
  onAction,
  files = null,
  note = null,
}: {
  row: OutgoingRow<C>;
  onAction: (command: C) => void;
  /** Its files, drawn under its words. */
  files?: ReactNode;
  /** Why the last press on one of its buttons did nothing. */
  note?: string | null;
}) {
  const { c } = useTheme();
  const words = row.text !== "";
  // Files alone have no bubble to name their state: the line says it, Sent too, and what the
  // caption adds to it, as "Sent. Steer requested".
  const adds = row.caption !== null && !row.status.includes(row.caption);
  const caption = words
    ? row.caption
    : row.caption === null
      ? row.status
      : adds
        ? `${row.status}. ${row.caption}`
        : row.caption;
  return (
    <View testID="outgoing" style={{ alignItems: "flex-end", gap: S["space-1"] }}>
      {words && (
        <View
          testID={row.accepted ? "outgoing-accepted" : "outgoing-waiting"}
          accessible
          accessibilityLabel={outgoingLabel(row)}
          style={{
            maxWidth: "78%",
            backgroundColor: row.accepted ? c["bubble-user"] : c["bg-bubble"],
            borderRadius: S["radius-lg"],
            paddingVertical: 9,
            paddingHorizontal: 14,
          }}
        >
          <SentText text={row.text} color={row.accepted ? "bubble-user-text" : "text"} selectable />
        </View>
      )}
      {files}
      {caption && (
        <Txt
          testID="outgoing-caption"
          // Read with the message (`outgoingLabel`), when it has words.
          accessibilityElementsHidden={words}
          size={S["text-sm"]}
          color={row.tone === "danger" ? "danger" : "text-faint"}
          style={{ textAlign: "right", paddingHorizontal: 14 }}
        >
          {caption}
        </Txt>
      )}
      {row.reason && (
        <Txt
          testID="outgoing-reason"
          size={S["text-sm"]}
          color="text-muted"
          style={{ textAlign: "right", paddingHorizontal: 14 }}
        >
          {row.reason}
        </Txt>
      )}
      {note && (
        <Txt
          testID="outgoing-note"
          size={S["text-sm"]}
          color="danger"
          style={{ textAlign: "right", paddingHorizontal: 14 }}
        >
          {note}
        </Txt>
      )}
      {row.actions.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {row.actions.map((action) => (
            <Button
              key={action.command}
              testID={`outgoing-${action.command}`}
              label={action.label}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={() => onAction(action.command)}
            />
          ))}
        </View>
      )}
    </View>
  );
}
