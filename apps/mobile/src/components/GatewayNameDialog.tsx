import { cleanGatewayName, MAX_GATEWAY_NAME_CHARS } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState } from "react";
import { Modal, ScrollView, TextInput } from "react-native";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

export function GatewayNameDialog({
  address,
  name,
  save,
  close,
}: {
  address: string;
  name: string;
  save: (name: string) => Promise<void>;
  close: () => void;
}) {
  const { c, scheme } = useTheme();
  const [draft, setDraft] = useState(name);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = async () => {
    if (!mounted.current || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      await save(cleanGatewayName(draft));
      if (mounted.current) close();
    } catch {
      if (mounted.current) {
        setFailed(true);
        setSaving(false);
      }
    } finally {
      pending.current = false;
    }
  };
  return (
    <Modal visible presentationStyle="pageSheet" onRequestClose={close}>
      <ScreenFrame style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
          onAccessibilityEscape={close}
        >
          <ClockRow style={{ gap: S["space-3"] }}>
            <Txt accessibilityRole="header" size={22} weight="strong">
              Rename gateway
            </Txt>
            <Txt
              selectable
              size={S["text-sm"]}
              style={{ fontFamily: FONTS.mono }}
              testID="gateway-name-address"
            >
              {address}
            </Txt>
            <Txt color="text-muted">
              The name stays on this iPhone. Leave it empty to show the address.
            </Txt>
          </ClockRow>
          <TextInput
            testID="gateway-name-field"
            accessibilityLabel="Gateway name"
            placeholder="Gateway name"
            placeholderTextColor={c["text-faint"]}
            keyboardAppearance={scheme}
            autoFocus
            selectTextOnFocus
            maxLength={MAX_GATEWAY_NAME_CHARS}
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            editable={!saving}
            value={draft}
            onChangeText={(value) => {
              setDraft(value);
              setFailed(false);
            }}
            onSubmitEditing={() => void submit()}
            style={{
              minHeight: TOUCH.large,
              padding: S["space-3"],
              borderRadius: S["radius-md"],
              backgroundColor: c["bg-inset"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
            }}
          />
          {failed && (
            <Txt accessibilityRole="alert" color="danger">
              Couldn't save the gateway name. Try again.
            </Txt>
          )}
          <Button
            label="Save"
            variant="primary"
            large
            disabled={saving}
            busy={saving}
            onPress={() => void submit()}
            testID="gateway-name-save"
          />
          <Button label="Cancel" variant="quiet" large onPress={close} />
        </ScrollView>
      </ScreenFrame>
    </Modal>
  );
}
