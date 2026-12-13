import { MAX_BOT_JOB_CHARS } from "@clawtrate/core";
import type { ComponentRef, Ref } from "react";
import { TextInput } from "react-native";
import { JOB_EXAMPLE } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { FONTS, S, useTheme } from "../theme/index.ts";

export function BotJobInput({
  inputRef,
  id,
  label,
  value,
  onChange,
  autoFocus = false,
  editable = true,
  onFocus,
  onContentSizeChange,
}: {
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  editable?: boolean;
  /** It took the focus, or grew: a screen keeps it in view. */
  onFocus?: () => void;
  onContentSizeChange?: () => void;
}) {
  const { c, scheme } = useTheme();
  return (
    <TextInput
      ref={inputRef}
      testID={id}
      accessibilityLabel={label}
      autoFocus={autoFocus}
      placeholder={JOB_EXAMPLE}
      placeholderTextColor={c["text-faint"]}
      keyboardAppearance={scheme}
      multiline
      returnKeyType="done"
      submitBehavior="blurAndSubmit"
      maxLength={MAX_BOT_JOB_CHARS}
      editable={editable}
      value={value}
      onChangeText={onChange}
      onFocus={onFocus}
      onContentSizeChange={onContentSizeChange}
      style={{
        minHeight: 76,
        borderRadius: S["radius-md"],
        backgroundColor: c["bg-inset"],
        color: c.text,
        fontFamily: FONTS.regular,
        fontSize: S["text-base"],
        padding: S["space-3"],
        textAlignVertical: "top",
      }}
    />
  );
}
