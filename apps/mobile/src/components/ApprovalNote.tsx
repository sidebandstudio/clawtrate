import { OPENCLAW_PROFILE_LINE } from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { S } from "../theme/index.ts";
import { RoundButton, Txt } from "./ui.tsx";

export function ApprovalNote({
  command,
  testID,
  children,
  color = "text-muted",
}: {
  command: string | null;
  testID: string;
  children: ReactNode;
  color?: "text-muted" | "text-faint";
}) {
  const [open, setOpen] = useState(false);
  const profile = command?.startsWith("openclaw devices ");
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
        <Txt size={S["text-sm"]} color={color} testID={testID} style={{ flex: 1 }}>
          {children}
        </Txt>
        {profile && (
          <RoundButton
            label="About OpenClaw profiles"
            expanded={open}
            small
            onPress={() => setOpen(!open)}
          >
            <Txt weight="strong" color="text-muted">
              i
            </Txt>
          </RoundButton>
        )}
      </View>
      {profile && open && (
        <Txt size={S["text-sm"]} color="text-muted">
          {OPENCLAW_PROFILE_LINE.replace("--profile <name>", "-\u2060-\u2060profile\u00a0<name>")}
        </Txt>
      )}
    </>
  );
}
