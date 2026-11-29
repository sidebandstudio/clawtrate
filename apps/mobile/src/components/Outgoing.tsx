// Your message while core's outbox holds it (presentation/outbox.ts): right-aligned, in the raised
// fill until the gateway accepts it and in your colour then, with the line about its delivery,
// the gateway's words when it refused it, and its buttons (Resend and Delete, and the like) under
// it, aligned to the right as visual-language.md, section 8 has it.

import { View } from "react-native";
import type { OutgoingRow } from "../presentation/outbox.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

export function Outgoing({ row, taskKey }: { row: OutgoingRow; taskKey: string }) {
  const { c } = useTheme();
  const { send } = useRuntime();
  return (
    <View testID="outgoing" style={{ alignItems: "flex-end", gap: S["space-1"] }}>
      <View
        testID={row.accepted ? "outgoing-accepted" : "outgoing-waiting"}
        style={{
          maxWidth: "78%",
          backgroundColor: row.accepted ? c["bubble-user"] : c["bg-bubble"],
          borderRadius: S["radius-lg"],
          paddingVertical: 9,
          paddingHorizontal: 14,
        }}
      >
        <Txt size={TOUCH.bodyText} color={row.accepted ? "bubble-user-text" : "text"} selectable>
          {row.text}
        </Txt>
      </View>
      {row.caption && (
        <Txt
          testID="outgoing-caption"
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
              onPress={() =>
                void send({ type: action.command, key: taskKey, messageId: row.id }).catch(() => {})
              }
            />
          ))}
        </View>
      )}
    </View>
  );
}
