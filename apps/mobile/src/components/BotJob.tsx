import {
  cleanJob,
  isJobDocument,
  jobDigest,
  jobProblem,
  JOB_CHANGED,
  JOB_TOO_LONG,
  sameStamp,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { JOB_ROW, NOT_SET_YET } from "../../../../packages/ui/src/bots/setup-ask.ts";
import { useKeptRead, useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { botListStamp } from "../../../../packages/ui/src/stamp.ts";
import { pageKey } from "../drafts.ts";
import { confirmDiscard } from "../profile-drafts.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { BotJobInput } from "./BotJobInput.tsx";
import { KeyboardRoom } from "./KeyboardRoom.tsx";
import { Button, Txt } from "./ui.tsx";

type JobRead = { job: string | null; stamp: GatewayStamp };

type Draft = {
  text: string;
  original: string | null;
  masked: boolean;
  scope: string;
  at: number | null;
};

/** What is kept of a draft: where it stands on a connection is each launch's own. */
type Kept = Pick<Draft, "text" | "original" | "masked">;

export function BotJob({
  active = true,
  bot,
  connection,
  scope,
  load,
  onPersonality,
  onSaving,
  onSaved,
}: {
  active?: boolean;
  bot: Bot;
  connection: ConnectionState;
  scope: string | null;
  load: () => Promise<JobRead>;
  onPersonality?: () => void;
  onSaving?: (saving: boolean) => void;
  /** The job is saved: what else shows the files it is kept in reads them again. */
  onSaved?: () => void;
}) {
  const { client, drafts, send, redact } = useRuntime();
  const [place] = useState(() => pageKey("job", connection, bot));
  const [draft, setDraft] = useState((): Draft | null => {
    const page = place ? drafts.page<Kept>(place) : null;
    // No connection's time yet: it takes this one's once the job is read.
    return page && { ...page, scope: "", at: 0 };
  });
  // Hold the field's original read while typing. Save checks its digest and a reconnect reads afresh.
  const [read, retry] = useKeyedRead(
    scope !== null && draft?.at === connection.connectedAt ? draft.scope : scope,
    load,
  );
  const loaded = read.status === "ready" ? read.value : null;
  // Shown while it is read again, but only a finished read is changed.
  const shown = useKeptRead(read, scope && String(connection.connectedAt));
  const last = shown.status === "ready" ? shown.value : null;
  const [saved, setSaved] = useState<{ read: JobRead; job: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A draft the field closed on because the job changed under it: kept here to copy.
  const [kept, setKept] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const job = saved && saved.read === last ? saved.job : (last?.job ?? null);
  const expected = useMemo(() => jobDigest(job), [job]);
  const masked = job !== null && redact(job) !== job;
  const initial = masked ? "" : (job ?? "");
  const changed = draft !== null && draft.text !== initial;
  useLayoutEffect(() => onSaving?.(busy), [busy, onSaving]);
  const keeps = useRef(draft !== null);
  // Before the job is read nothing says whether the words differ from it.
  const settled = draft === null || last !== null;
  useLayoutEffect(() => {
    if (!place || !settled || (!changed && !keeps.current)) return;
    keeps.current = changed;
    const { text, original, masked } = draft ?? {};
    drafts.setPage(place, changed ? { text, original, masked } : null, redact);
  }, [place, settled, changed, draft, drafts, redact]);
  const document = connection.engine === true && isJobDocument(job);
  // A page over the field blocks new edits, but a Save already sent still belongs to it.
  const canEdit =
    !document && (active || busy) && connection.canManage && sameStamp(loaded?.stamp, connection);
  // Until a reconnect reads the job again the field stays, without Save. Taking it away moved the
  // row below under a finger about to press it, and put the keyboard away while typing.
  const waits = draft !== null && read.status === "loading";
  if (draft && connection.status === "connected" && !connection.canManage) {
    setDraft(null);
    setProblem(null);
  } else if (draft && loaded && (document || draft.masked !== masked)) {
    setDraft(null);
    setProblem(JOB_CHANGED);
    if (draft.text.trim() && jobDigest(draft.text) !== draft.original) setKept(draft.text);
  } else if (draft && loaded && draft.original !== expected && cleanJob(draft.text) === job) {
    // Its Save landed after the page closed or the connection went: the job is the draft.
    setDraft(null);
    setProblem(null);
  } else if (draft && loaded && scope && draft.at !== connection.connectedAt) {
    setDraft({ ...draft, at: connection.connectedAt, scope });
  }

  // An event from a field that closed, or a late reply to its Save, belongs to that field.
  const view = useMemo(() => ({ draft, loaded, canEdit }), [draft, loaded, canEdit]);
  const field = useRef<typeof view | null>(null);
  useLayoutEffect(() => {
    field.current = view;
    return () => {
      field.current = null;
    };
  }, [view]);
  const current = () => {
    const now = client.store.get();
    const roster = botListStamp(now.connection, now.discovery);
    return (
      canEdit &&
      field.current === view &&
      now.connection.canManage &&
      sameStamp(loaded?.stamp, roster) &&
      roster?.connectedAt === connection.connectedAt &&
      now.bots.some((row) => row.id === bot.id)
    );
  };
  const editing = () => (waits ? field.current === view : current());
  const say = (text: string) =>
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
  const showProblem = (text: string) => {
    setProblem(text);
    say(text);
  };
  const save = async () => {
    if (pending.current || !draft || draft.text === initial || !loaded || !current()) return;
    const wrong = jobProblem(draft.text);
    // The field says itself that it is too long.
    if (wrong !== null) return wrong === JOB_TOO_LONG ? say(wrong) : showProblem(wrong);
    const next = cleanJob(draft.text);
    pending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const result = await send({
        type: "setBotJob",
        botId: bot.id,
        job: next,
        stamp: loaded.stamp,
        expected,
      });
      if (!current()) return;
      field.current = null;
      setSaved({ read: loaded, job: result.job });
      setDraft(null);
      setKept(null);
      say("Saved");
      onSaved?.();
    } catch (error) {
      if (!current()) return;
      if (error instanceof Error && error.message === JOB_CHANGED) {
        field.current = null;
        setProblem(JOB_CHANGED);
        say("The saved job changed.");
        retry();
      } else showProblem("Couldn't save what it's for.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  // With no read to show, the heading would sit alone over whatever comes next.
  if (scope === null && draft === null) return null;
  const conflict =
    draft !== null && loaded !== null && (draft.original !== expected || problem === JOB_CHANGED);
  const value = (
    <Txt testID="bot-job-value" color={job?.trim() ? "text" : "text-muted"}>
      {job?.trim() ? redact(job) : NOT_SET_YET}
    </Txt>
  );
  const keptDraft = kept !== null && (
    <>
      <Txt accessibilityRole="alert">
        The Personality was changed somewhere else, so your draft wasn't saved. You can copy it
        here.
      </Txt>
      <Txt selectable color="text-muted" testID="bot-job-draft">
        {kept}
      </Txt>
    </>
  );
  return (
    <View style={{ gap: S["space-2"] }} testID="bot-job">
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        {JOB_ROW}
      </Txt>
      {draft !== null && active && (canEdit || waits) ? (
        <>
          {conflict && (
            <>
              <Txt accessibilityRole="alert">
                The saved job changed. Save to replace it with your draft.
              </Txt>
              {value}
            </>
          )}
          <KeyboardRoom style={{ gap: S["space-2"] }}>
            <BotJobInput
              id="bot-job-field"
              label={`What ${redact(bot.name)} is for`}
              value={draft.text}
              onChange={(job) => {
                if (!editing() || pending.current) return;
                setDraft({ ...draft, text: job });
                setProblem(null);
              }}
              editable={!busy}
              autoFocus={!conflict}
            />
            {draft.masked && (
              <Txt color="text-muted" testID="bot-job-masked">
                Part of it is hidden on this phone, so type all of what it's for again.
              </Txt>
            )}
            {problem && problem !== JOB_CHANGED && (
              <Txt color="danger" accessibilityRole="alert">
                {problem}
              </Txt>
            )}
            <Button
              label="Save"
              testID="bot-job-save"
              onPress={() => void save()}
              busy={busy}
              disabled={busy || !canEdit || draft.text === initial}
            />
          </KeyboardRoom>
          <Button
            label="Cancel"
            disabled={busy}
            onPress={() => {
              if (!editing() || pending.current) return;
              const discard = () => {
                if (field.current?.draft !== draft || pending.current) return;
                field.current = null;
                setDraft(null);
                setProblem(null);
              };
              if (!changed) return discard();
              confirmDiscard("Your changes to this bot's job haven't been saved.", discard);
            }}
          />
        </>
      ) : document && onPersonality ? (
        <>
          <Button label="View personality" testID="bot-job-personality" onPress={onPersonality} />
          {keptDraft}
        </>
      ) : last ? (
        <>
          {value}
          {problem === JOB_CHANGED && <Txt accessibilityRole="alert">{problem}</Txt>}
          {keptDraft}
          {active && canEdit && scope !== null && (
            <Button
              label="Change"
              testID="bot-job-change"
              spoken={`Change what ${redact(bot.name)} is for`}
              onPress={() => {
                if (!current() || pending.current) return;
                field.current = null;
                setDraft({
                  text: initial,
                  masked,
                  original: expected,
                  scope,
                  at: connection.connectedAt,
                });
                setProblem(null);
              }}
            />
          )}
        </>
      ) : read.status === "error" ? (
        <>
          <Txt color="text-muted">Couldn't load what it's for.</Txt>
          <Button label="Try again" onPress={retry} />
        </>
      ) : (
        <Txt color="text-muted">Loading…</Txt>
      )}
      {!connection.canManage && !waits && (
        <Access
          connection={connection}
          testID="bot-job-access"
          need="admin"
          adminSummary="Creating a bot changes the gateway's settings."
        />
      )}
    </View>
  );
}
