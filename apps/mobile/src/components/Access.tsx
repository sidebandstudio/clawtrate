// The read-only line and its one request for more (`presentation/access.ts`): where the composer
// goes in a chat, and in Settings. Nothing is shown once the connection writes. In a question card
// this connection can't answer, the same line asks for answering (`need`). Asking is a person's
// tap, and nothing here carries a credential this host holds.

import type { ConnectionState } from "@clawtrate/core";
import { View, type StyleProp, type ViewStyle } from "react-native";
import {
  ACCESS_WORDS as W,
  accessWords,
  phoneAccess,
  shownCommand,
  type Need,
} from "../presentation/access.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, useTheme } from "../theme/index.ts";
import { EyeIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

export function Access({
  connection,
  botName,
  need = "write",
  testID,
  style,
}: {
  connection: ConnectionState;
  botName?: string;
  need?: Need;
  testID: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { c } = useTheme();
  const { send, redact } = useRuntime();
  const words = accessWords(connection, botName, need);
  if (!words) return null;
  const upgrade = connection.upgrade;
  const waiting = phoneAccess(connection, need) === "waiting";
  const command = shownCommand(connection, redact, need);
  return (
    <View style={[{ gap: S["space-2"] }, style]}>
      <View
        testID={testID}
        accessible
        accessibilityLabel={redact(`${words.lead}${words.rest}`)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: S["space-4"],
          paddingVertical: S["space-3"],
          borderRadius: 24,
          backgroundColor: c["bg-bubble"],
        }}
      >
        <EyeIcon color={c["text-muted"]} />
        <Txt size={S["text-sm"]} color="text-muted" style={{ flex: 1 }}>
          <Txt size={S["text-sm"]} weight="medium">
            {redact(words.lead)}
          </Txt>
          {redact(words.rest)}
        </Txt>
      </View>
      {command && (
        <Txt
          testID={`${testID}-command`}
          selectable
          size={S["text-sm"]}
          style={{ fontFamily: FONTS.mono }}
        >
          {command}
        </Txt>
      )}
      {waiting && (
        <Txt testID={`${testID}-wait`} size={S["text-sm"]} color="text-faint">
          {W.wait}
          {upgrade.requestId ? ` Request ${redact(upgrade.requestId.slice(0, 8))}.` : ""}
          {upgrade.approveNote ? ` ${redact(upgrade.approveNote)}` : ""}
        </Txt>
      )}
      {words.action && (
        <Button
          label={words.action}
          variant={words.action === W.request ? "primary" : "default"}
          onPress={() => void send({ type: "requestAccess" }).catch(() => {})}
          testID={`${testID}-ask`}
        />
      )}
    </View>
  );
}
