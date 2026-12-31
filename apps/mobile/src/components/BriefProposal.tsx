import { gatewayStamp, validTimeZone } from "@clawtrate/core";
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { disabled, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { useMemo, useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";
import {
  changesFrom,
  draftFor,
  proposedWords,
  QUIET_WORDS,
  useProposal,
  type Choice,
} from "../../../../packages/ui/src/brief/proposals.ts";
import { problems, WEEK_DAYS } from "../../../../packages/ui/src/routines/draft.ts";
import { zoneCity } from "../../../../packages/ui/src/routines/schedule.ts";
import { scheduleLine } from "../../../../packages/ui/src/routines/words.ts";
import { elsewhere } from "../presentation/composer.ts";
import { allTimeZones } from "../presentation/routines.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import type { ChatRow } from "../transcript.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, NATIVE_ACCENT, Txt, useSpoken } from "./ui.tsx";

export function BriefProposal({
  row,
  taskKey,
}: {
  row: Extract<ChatRow, { kind: "brief-proposal" }>;
  taskKey: string;
}) {
  const { send, session, redact, readOn } = useRuntime();
  const { connection, routines, transcripts } = useClawtrateState();
  const { c, scheme } = useTheme();
  const items = transcripts[taskKey]?.items;
  const connected =
    connection.status === "connected" &&
    !!items &&
    !elsewhere(readOn(items), gatewayStamp(connection));
  const card = useProposal(
    { taskKey, connection, connected, invoke: send },
    session,
    routines.revision,
    row.line,
    row.bot,
    row.messageId,
  );
  const [draft, setDraft] = useState<{ choice: Choice; change: string | null } | null>(null);
  const [editing, setEditing] = useState(false);
  const zones = useMemo(() => (editing ? allTimeZones() : []), [editing]);
  useSpoken(card && !("id" in card) && card.note && redact(card.note));
  if (!card) return null;
  if ("id" in card)
    return (
      <Txt testID={card.id} color="text-muted">
        {redact(card.text)}
        {card.update && " " + card.update}
      </Txt>
    );

  const { routine, busy, now } = card;
  const choice = draft?.choice ?? card.start;
  const change = routine?.change ?? null;
  const stale = draft !== null && draft.change !== change;
  const set = (part: Partial<Choice>) =>
    setDraft({ choice: { ...choice, ...part }, change: draft ? draft.change : change });
  const zone = validTimeZone(choice.tz);
  const problem =
    problems(draftFor(choice, now), now).when ?? (!zone ? "Choose a time zone." : null);
  const unchanged =
    routine && !problem && Object.keys(changesFrom(routine, choice, now)).length === 0;
  const where = routine?.target === "isolated" ? "a new task" : "this chat";
  const field = {
    editable: !busy,
    autoCorrect: false,
    selectTextOnFocus: true,
    returnKeyType: "done" as const,
    style: {
      fontFamily: FONTS.regular,
      fontSize: TOUCH.bodyText,
      minHeight: TOUCH.taskRow,
      backgroundColor: c["bg-inset"],
      color: c.text,
      borderRadius: S["radius-md"],
      padding: S["space-3"],
    },
  };
  const query = choice.tz.trim().toLowerCase();
  const at = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(choice.time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    <RequestFrame testID="proposal">
      <Txt weight="strong" size={S["text-lg"]} accessibilityRole="header">
        {card.title}
      </Txt>
      {routine && (
        <Txt testID="proposal-now" color="text-muted">
          {routine.enabled ? "Now" : "Paused"} · {redact(scheduleLine(routine).text)}
        </Txt>
      )}
      {!problem && (
        <Txt testID="proposal-schedule">
          {redact(row.bot)} ·{" "}
          {proposedWords({ days: choice.days, time: choice.time, timeZone: choice.tz })}
        </Txt>
      )}
      <Txt testID="proposal-reads">Reads · {card.reads}</Txt>
      <Txt testID="proposal-quiet" color="text-muted">
        {QUIET_WORDS}
      </Txt>
      <Txt testID="proposal-where">
        Sends to {where}
        {choice.phone ? " and your phone" : ""}.
      </Txt>
      <Button
        testID="proposal-edit"
        disabled={busy}
        label={editing ? "Done editing" : "Edit schedule"}
        onPress={() => setEditing(!editing)}
      />
      {editing && (
        <>
          <Txt weight="medium">Days</Txt>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
            {WEEK_DAYS.map(([day, label]) => {
              const checked = choice.days.includes(day);
              return (
                <Pressable
                  key={day}
                  testID={`proposal-day-${day}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked, disabled: busy }}
                  disabled={busy}
                  onPress={() =>
                    set({
                      days: checked
                        ? choice.days.filter((each) => each !== day)
                        : [...choice.days, day],
                    })
                  }
                  style={{
                    minWidth: TOUCH.taskRow,
                    minHeight: TOUCH.taskRow,
                    justifyContent: "center",
                    alignItems: "center",
                    paddingHorizontal: S["space-3"],
                    borderRadius: S["radius-md"],
                    backgroundColor: checked ? c["bg-inverse"] : c["button-fill"],
                  }}
                >
                  <Txt color={checked ? "text-inverse" : "text"}>{label}</Txt>
                </Pressable>
              );
            })}
          </View>
          <Txt weight="medium">Time</Txt>
          {/* Unlike the editor's form, the chat's list passes the screen's safe area to the picker,
          which the system would then draw lower than the space laid out for it. */}
          <Host matchContents ignoreSafeArea="all" colorScheme={scheme}>
            <DatePicker
              testID="proposal-time"
              title="Time"
              displayedComponents={["hourAndMinute"]}
              {...(at && { selection: new Date(2000, 0, 1, Number(at[1]), Number(at[2])) })}
              onDateChange={(date) =>
                set({ time: `${pad(date.getHours())}:${pad(date.getMinutes())}` })
              }
              modifiers={[labelsHidden(), tint(NATIVE_ACCENT), disabled(busy)]}
            />
          </Host>
          <Txt weight="medium">Time zone</Txt>
          <TextInput
            {...field}
            testID="proposal-zone"
            accessibilityLabel="Time zone"
            autoCapitalize="none"
            placeholder="City or time zone"
            placeholderTextColor={c["text-faint"]}
            value={choice.tz}
            onChangeText={(tz) => set({ tz })}
          />
          {!zone &&
            zones
              .filter(
                (each) =>
                  each.toLowerCase().includes(query) ||
                  zoneCity(each).toLowerCase().includes(query),
              )
              .slice(0, 5)
              .map((each) => (
                <Button key={each} label={each} disabled={busy} onPress={() => set({ tz: each })} />
              ))}
          <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
            <Txt style={{ flex: 1 }}>Also send to your phone</Txt>
            <Switch
              testID="proposal-phone"
              accessibilityLabel="Also send to your phone"
              disabled={busy}
              value={choice.phone}
              onValueChange={(phone) => set({ phone })}
            />
          </View>
        </>
      )}
      {stale ? (
        <>
          <Txt accessibilityRole="alert">This brief changed while you were editing it.</Txt>
          <Button label="Start over" onPress={() => setDraft(null)} />
        </>
      ) : (
        (problem || card.note || !connected) && (
          <Txt testID="proposal-note" accessibilityRole="alert">
            {problem ?? (card.note ? redact(card.note) : "Reconnect to save this brief.")}
          </Txt>
        )
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
        <Button testID="proposal-cancel" label="Cancel" disabled={busy} onPress={card.cancel} />
        <Button
          testID="proposal-confirm"
          label={card.confirm}
          variant="primary"
          busy={busy}
          disabled={busy || !connected || !!problem || stale || !!unchanged}
          onPress={() => card.submit(choice)}
        />
      </View>
    </RequestFrame>
  );
}
