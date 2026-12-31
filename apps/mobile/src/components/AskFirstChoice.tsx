// Whether a bot about to be made asks before changes, on New bot and for a bot from a file, as the
// desktop's (packages/ui/src/bots/AskFirstChoice.tsx); and the row such a choice is made in.
import { Pressable, View } from "react-native";
import { ASK_FIRST_CHOICES, ASK_FIRST_LABEL } from "../../../../packages/ui/src/bots/words.ts";
import { FONTS, useTheme } from "../theme/index.ts";
import { CheckIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

/** One of several to choose from. `off`: it can't be chosen, and is drawn so. */
export function RadioRow({
  id,
  title,
  under,
  detail = null,
  warn = false,
  checked,
  disabled,
  off = false,
  onPress,
}: {
  id: string;
  title: string;
  /** An account's own id, under its name. */
  under?: string | undefined;
  detail?: string | null;
  warn?: boolean;
  checked: boolean;
  disabled: boolean;
  off?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={id}
      accessibilityRole="radio"
      accessibilityLabel={[title, under, detail].filter(Boolean).join(", ")}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onPress()}
      style={{
        minHeight: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        backgroundColor: checked ? c["bg-selected"] : c["bg-bubble"],
        borderRadius: 14,
        padding: 12,
      }}
    >
      <View style={{ flex: 1 }}>
        <Txt weight="medium" color={off ? "text-muted" : "text"}>
          {title}
        </Txt>
        {!!under && (
          <Txt size={13} style={{ fontFamily: FONTS.mono }}>
            {under}
          </Txt>
        )}
        {detail !== null && (
          <Txt size={13} color={warn ? "warn" : "text-muted"}>
            {detail}
          </Txt>
        )}
      </View>
      {checked && <CheckIcon color={c.text} />}
    </Pressable>
  );
}

export function AskFirstChoice({
  id,
  value,
  why,
  disabled,
  onChoose,
}: {
  /** Its rows are `<id>-ask-first-…`, and the line under them `<id>-asks-not-yet`. */
  id: string;
  value: "ask" | "full";
  /** That its agent can't ask yet, and what to choose: "ask" is then off. Null where it can. */
  why: string | null;
  disabled: boolean;
  onChoose: (value: "ask" | "full") => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={ASK_FIRST_LABEL} style={{ gap: 4 }}>
      <Txt accessibilityRole="header" size={13} color="text-muted">
        {ASK_FIRST_LABEL}
      </Txt>
      {ASK_FIRST_CHOICES.map((each) => {
        const off = why !== null && each.id === "ask";
        return (
          <RadioRow
            key={each.id}
            id={`${id}-ask-first-${each.id}`}
            title={each.name}
            checked={value === each.id && !off}
            disabled={disabled || off}
            off={off}
            onPress={() => onChoose(each.id)}
          />
        );
      })}
      {why !== null && (
        <Txt testID={`${id}-asks-not-yet`} size={13} color="text-muted">
          {why}
        </Txt>
      )}
    </View>
  );
}
