// Your message while core's outbox holds it (presentation/outbox.ts), or while core creates the
// task it starts: right-aligned, in the raised fill until the gateway accepts it and in your
// colour then, with the line about its delivery, the gateway's words when it refused it, and
// its buttons (Resend and Delete, and the like) under it, aligned to the right as
// visual-language.md, section 8 has it. VoiceOver reads the message with its state. Its ">"
// lines read as block quotes, as they will once sent (`SentText`).

import { View } from "react-native";
import { outgoingLabel, type OutgoingRow } from "../presentation/outbox.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { SentText } from "./MessageActions.tsx";
import { Button, Txt } from "./ui.tsx";

export function Outgoing<C extends string>({
  row,
  onAction,
}: {
  row: OutgoingRow<C>;
  onAction: (command: C) => void;
}) {
  const { c } = useTheme();
  return (
    <View testID="outgoing" style={{ alignItems: "flex-end", gap: S["space-1"] }}>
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
      {row.caption && (
        <Txt
          testID="outgoing-caption"
          // Read with the message (`outgoingLabel`).
          accessibilityElementsHidden
          size={S["text-sm"]}
          color={row.tone === "danger" ? "danger" : "text-faint"}
          style={{ textAlign: "right", paddingHorizontal: 14 }}
        >
          {row.caption}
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
