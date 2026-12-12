// The read-only line and its one request for more (`presentation/access.ts`): where the composer
// goes in a chat, and in Settings. Nothing is shown once the connection writes. In a question card
// this connection can't answer, the same line asks for answering (`need`). Asking is a person's
// tap, beside the Connect screen's notice when the address is ws:// off this device, and nothing
// here carries a credential this host holds.

import type { ConnectionState, GatewayStamp } from "@clawtrate/core";
import { View, type StyleProp, type ViewStyle } from "react-native";
import {
  ACCESS_WORDS as W,
  accessWords,
  ENGINE_READ_ONLY,
  engineReadOnly,
  phoneAccess,
  shownCommand,
  type Need,
} from "../presentation/access.ts";
import { CLEARTEXT_WORDS, isCleartext } from "../presentation/connect-words.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, useTheme } from "../theme/index.ts";
import { ApprovalNote } from "./ApprovalNote.tsx";
import { EyeIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

async function copyAccess(value: string): Promise<void> {
  const { copyAndSay } = await import("../screens/SelectText.tsx");
  await copyAndSay(value, "Copied code");
}

export function Access({
  connection,
  botName,
  need = "write",
  testID,
  style,
  cleartextShown = false,
  compact = false,
  adminFor,
  stamp,
  disabled = false,
  briefReadOnly = false,
  adminSummary,
}: {
  connection: ConnectionState;
  botName?: string;
  need?: Need;
  testID: string;
  style?: StyleProp<ViewStyle>;
  /** The screen shows the cleartext notice already (Settings' connection card). */
  cleartextShown?: boolean;
  /** A nearby state word already says why access is needed. */
  compact?: boolean;
  /** The action this screen asks for admin to perform. */
  adminFor?: string;
  stamp?: GatewayStamp;
  disabled?: boolean;
  briefReadOnly?: boolean;
  adminSummary?: string;
}) {
  const { c } = useTheme();
  const { send, redact, engine } = useRuntime();
  // On an engine nothing is asked for: the line shows only while its scopes are read only.
  const described = engine
    ? need !== "admin" && engineReadOnly(connection)
      ? ENGINE_READ_ONLY
      : null
    : accessWords(connection, botName, need, adminFor);
  const words =
    !engine && briefReadOnly && described && need === "write" && phoneAccess(connection) === "reads"
      ? { ...described, lead: "Read-only", rest: "" }
      : adminSummary && described && need === "admin" && phoneAccess(connection, need) === "reads"
        ? { ...described, lead: `${W.adminNeeded}.`, rest: ` ${adminSummary}` }
        : described;
  if (!words) return null;
  const upgrade = connection.upgrade;
  const showStatus = !compact || phoneAccess(connection, need) !== "reads";
  const status = `${words.lead}${compact ? "" : words.rest}`;
  // Offline, the request may be asked again when it connects: nothing promises how it ends.
  const waiting =
    !engine && phoneAccess(connection, need) === "waiting" && connection.status === "connected";
  const command = engine ? null : shownCommand(connection, redact, need);
  return (
    <View style={[{ gap: S["space-2"] }, style]}>
      {showStatus && (
        <View
          testID={testID}
          accessible
          accessibilityLiveRegion="polite"
          accessibilityLabel={redact(status)}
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
            {!compact && redact(words.rest)}
          </Txt>
        </View>
      )}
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
      {need === "admin" && command && (
        <Button label="Copy approve command" onPress={() => void copyAccess(command)} />
      )}
      {waiting && (
        <ApprovalNote
          command={upgrade.approveNote ? command : null}
          testID={`${testID}-wait`}
          color="text-faint"
        >
          {W.wait}
          {upgrade.requestId ? ` Request ${redact(upgrade.requestId.slice(0, 8))}.` : ""}
          {upgrade.approveNote ? ` ${redact(upgrade.approveNote)}` : ""}
        </ApprovalNote>
      )}
      {need === "admin" &&
        waiting &&
        upgrade.requestId &&
        redact(upgrade.requestId) === upgrade.requestId && (
          <Button label="Copy request id" onPress={() => void copyAccess(upgrade.requestId!)} />
        )}
      {words.action && !cleartextShown && isCleartext(connection.gatewayUrl) && (
        <View
          testID={`${testID}-cleartext`}
          accessible
          accessibilityLabel={`${CLEARTEXT_WORDS.title}. ${CLEARTEXT_WORDS.body}`}
          style={{
            backgroundColor: c["warn-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-3"],
          }}
        >
          <Txt weight="medium" size={S["text-sm"]}>
            {CLEARTEXT_WORDS.title}
          </Txt>
          <Txt size={S["text-sm"]}>{CLEARTEXT_WORDS.body}</Txt>
        </View>
      )}
      {words.action && (
        <Button
          label={words.action}
          disabled={disabled}
          variant={
            words.action === W.request || words.action === "Request admin access"
              ? "primary"
              : "default"
          }
          onPress={() =>
            void send({
              type: "requestAccess",
              ...(need === "admin" ? { tier: "admin" } : {}),
              ...(stamp ? { stamp } : {}),
            }).catch(() => {})
          }
          testID={`${testID}-ask`}
        />
      )}
    </View>
  );
}
