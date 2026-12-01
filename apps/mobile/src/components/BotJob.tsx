import {
  cleanJob,
  NEEDS_A_JOB,
  sameStamp,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { JOB_ROW, NOT_SET_YET } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { BotJobInput } from "./BotJobInput.tsx";
import { Button, Txt } from "./ui.tsx";

type JobRead = { job: string | null; stamp: GatewayStamp };

export function BotJob({
  bot,
  connection,
  scope,
  load,
}: {
  bot: Bot;
  connection: ConnectionState;
  scope: string | null;
  load: () => Promise<JobRead>;
}) {
  const { client, send, redact } = useRuntime();
  const [read, retry] = useKeyedRead(scope, load);
  const [saved, setSaved] = useState<JobRead | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // What the field opened with. Save stays off until the text differs from it, and a job this
  // phone masks (a token-shaped value shown as dots) opens empty: its masked words are never
  // written back over the person's own (#1520).
  const [opened, setOpened] = useState<{ text: string; masked: boolean }>({
    text: "",
    masked: false,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const shown = saved ?? (read.status === "ready" ? read.value : null);
  const canEdit = scope !== null && connection.canAdmin && sameStamp(shown?.stamp, connection);
  const say = (text: string) =>
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
  const showProblem = (text: string) => {
    setProblem(text);
    say(text);
  };
  const save = async () => {
    const now = client.store.get().connection;
    if (
      pending.current ||
      draft === null ||
      draft === opened.text ||
      !canEdit ||
      !shown ||
      now.status !== "connected" ||
      now.connectedAt !== connection.connectedAt ||
      !now.canAdmin ||
      !sameStamp(shown.stamp, now)
    )
      return;
    const job = cleanJob(draft);
    if (!job) return showProblem(NEEDS_A_JOB);
    pending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const result = await send({ type: "setBotJob", botId: bot.id, job, stamp: shown.stamp });
      setSaved({ ...shown, job: result.job });
      setDraft(null);
      say("Saved");
    } catch {
      showProblem("Couldn't save what it's for.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: S["space-2"] }} testID="bot-job">
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        {JOB_ROW}
      </Txt>
      {draft !== null && canEdit ? (
        <>
          <BotJobInput
            id="bot-job-field"
            label={`What ${redact(bot.name)} is for`}
            value={draft}
            onChange={(job) => {
              setDraft(job);
              setProblem(null);
            }}
            editable={!busy}
            autoFocus
          />
          {opened.masked && (
            <Txt color="text-muted" testID="bot-job-masked">
              Part of it is hidden on this phone, so type all of what it's for again.
            </Txt>
          )}
          {problem && (
            <Txt color="danger" accessibilityRole="alert">
              {problem}
            </Txt>
          )}
          <Button
            label="Save"
            testID="bot-job-save"
            onPress={() => void save()}
            busy={busy}
            disabled={busy || draft === opened.text}
          />
          <Button
            label="Cancel"
            disabled={busy}
            onPress={() => {
              setDraft(null);
              setProblem(null);
            }}
          />
        </>
      ) : shown ? (
        <>
          <Txt testID="bot-job-value">{shown.job === null ? NOT_SET_YET : redact(shown.job)}</Txt>
          {canEdit && (
            <Button
              label="Change"
              testID="bot-job-change"
              spoken={`Change what ${redact(bot.name)} is for`}
              onPress={() => {
                const job = shown.job ?? "";
                const masked = redact(job) !== job;
                const text = masked ? "" : job;
                setOpened({ text, masked });
                setDraft(text);
              }}
            />
          )}
        </>
      ) : scope === null ? null : read.status === "error" ? (
        <>
          <Txt color="text-muted">Couldn't load what it's for.</Txt>
          <Button label="Try again" onPress={retry} />
        </>
      ) : (
        <Txt color="text-muted">Loading…</Txt>
      )}
      {scope !== null && !connection.canAdmin && (
        <Access connection={connection} testID="bot-job-access" need="admin" />
      )}
    </View>
  );
}
