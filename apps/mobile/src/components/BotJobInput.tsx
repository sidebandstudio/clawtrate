import { JOB_TOO_LONG, jobProblem } from "@clawtrate/core";
import type { ComponentRef, Ref } from "react";
import { TextInput } from "react-native";
import { JOB_EXAMPLE } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { useTheme } from "../theme/index.ts";
import { fieldStyle, Txt } from "./ui.tsx";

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
  const { c } = useTheme();
  return (
    <>
      <TextInput
        ref={inputRef}
        testID={id}
        accessibilityLabel={label}
        autoFocus={autoFocus}
        placeholder={JOB_EXAMPLE}
        placeholderTextColor={c["text-faint"]}
        multiline
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        editable={editable}
        value={value}
        onChangeText={onChange}
        onFocus={onFocus}
        onContentSizeChange={onContentSizeChange}
        style={{
          minHeight: 76,
          ...fieldStyle(c),
          textAlignVertical: "top",
        }}
      />
      {/* A long paste stays whole: whatever sends it waits. */}
      {jobProblem(value) === JOB_TOO_LONG && (
        <Txt testID={`${id}-too-long`} color="danger" accessibilityRole="alert">
          {JOB_TOO_LONG}
        </Txt>
      )}
    </>
  );
}
