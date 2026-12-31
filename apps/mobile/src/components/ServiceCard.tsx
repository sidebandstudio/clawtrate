import {
  createStore,
  gatewayStamp,
  type ClawtrateState,
  type GatewayStamp,
  type ServiceWaitDecision,
  type Task,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { PRESS_LOST } from "../../../../packages/ui/src/cards/mail-words.ts";
import {
  pressWords,
  readFirstLine,
  serviceCard,
  SERVICE_CARD_WORDS as WORDS,
  writtenLine,
} from "../../../../packages/ui/src/cards/service-card-words.ts";
import {
  useServiceWaits,
  type ShownWait,
} from "../../../../packages/ui/src/cards/service-waits.ts";
import { elsewhere, sendWait } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH } from "../theme/index.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt, useSpoken } from "./ui.tsx";

type Press = {
  busy?: ServiceWaitDecision;
  failed?: string;
  hello: number | undefined;
  digest: string | undefined;
  stands: ShownWait["stands"];
};

export function useServiceCards(state: ClawtrateState, task: Task | null, opened: GatewayStamp) {
  const { send } = useRuntime();
  const { connection, serviceLinks } = state;
  const here = task && !elsewhere(opened, gatewayStamp(connection)) ? task : null;
  const own = serviceLinks?.links.some((link) => link.botId === here?.botId && link.by === null);
  const cards = useServiceWaits(
    here,
    here ? state.transcripts[here.key]?.runs : undefined,
    connection,
    own && connection.canManage ? serviceLinks : undefined,
    send,
  );
  // The list can unmount a card while its press is out. Keep the lock for this visit to the chat.
  const [presses] = useState(() => createStore<Record<number, Press>>({}));
  const actions = useSyncExternalStore(presses.subscribe, presses.get);
  return useMemo(() => ({ ...cards, presses, actions, opened }), [cards, presses, actions, opened]);
}

function hidesWords(
  { reply, place, workspace, readFirst }: ShownWait,
  redact: (text: string) => string,
) {
  const hidden = (text: string) => redact(text) !== text;
  return (
    reply?.hidden ||
    hidden(reply?.text ?? "") ||
    hidden(place ?? "") ||
    hidden(workspace ?? "") ||
    readFirst?.accounts.some(hidden) ||
    reply?.files.some(({ name }) => hidden(name))
  );
}

export function ServiceCard({
  wait,
  services,
  enabled,
}: {
  wait: ShownWait;
  services: ReturnType<typeof useServiceCards>;
  enabled: boolean;
}) {
  const { client, redact } = useRuntime();
  const [opened, setOpened] = useState<string | null>(null);
  const { seq, stands, reply } = wait;
  const { title, line, open, again, shown, cut, stays } = serviceCard(wait, opened);
  const hidden = (open || again) && hidesWords(wait, redact);
  const { presses, actions, decide, readHello } = services;
  const action = actions[seq];
  const changed = action && action.digest !== reply?.digest;
  const problem =
    action?.failed && action.hello === readHello && action.stands === stands && (open || again)
      ? changed
        ? WORDS.changed
        : action.failed
      : null;
  useSpoken(problem);
  const lost = problem === PRESS_LOST;
  const live = useRef<ShownWait | null>(null);
  useLayoutEffect(() => {
    live.current = enabled ? wait : null;
    return () => {
      live.current = null;
    };
  }, [enabled, wait]);

  const press = async (decision: ServiceWaitDecision) => {
    const state = client.store.get();
    if (
      !enabled ||
      live.current !== wait ||
      presses.get()[seq] !== action ||
      action?.busy ||
      lost ||
      state.connection.status !== "connected" ||
      !state.connection.canManage ||
      sendWait(services.opened, state) !== null
    )
      return;
    if (decision !== "dismiss" && hidesWords(wait, redact)) return;
    const update = (next: Partial<Press>) =>
      presses.update((all) => ({
        ...all,
        [seq]: { hello: readHello, digest: reply?.digest, stands, ...next },
      }));
    update({ busy: decision });
    try {
      await decide(wait, decision);
      update({});
      if (live.current === wait)
        void Haptics.notificationAsync(
          decision === "dismiss"
            ? Haptics.NotificationFeedbackType.Warning
            : Haptics.NotificationFeedbackType.Success,
        ).catch(() => {});
    } catch (error) {
      update({ failed: pressWords(error, false) });
    }
  };
  // A held button takes its latest handler on release. The digest names IDs, not their labels.
  const button = (label: string, decision: ServiceWaitDecision) => (
    <Button
      key={JSON.stringify([
        seq,
        decision,
        reply?.digest,
        wait.service,
        wait.workspace,
        wait.place,
        wait.direct,
        reply?.files,
      ])}
      testID={`service-${decision}`}
      label={label}
      style={{ minHeight: TOUCH.taskRow }}
      variant={decision === "dismiss" ? "default" : "primary"}
      disabled={!enabled || !!action?.busy}
      busy={action?.busy === decision}
      onPress={() => void press(decision)}
    />
  );
  const note = (text: string) => (
    <Txt size={S["text-sm"]} color="text-muted">
      {redact(text)}
    </Txt>
  );
  const text = shown && redact(shown.text);
  const folded = cut !== null && !again && text === shown?.text;
  const going = shown?.files.filter(({ stays }) => !stays);
  const late = stands === "start";
  return (
    <RequestFrame testID="service-card" folded={!open && !again}>
      <Txt accessibilityRole={open ? "header" : "alert"} weight="strong" size={S["text-lg"]}>
        {redact(title)}
      </Txt>
      {line && note(line)}
      {!!text && (
        <Txt testID="service-reply" accessibilityLabel={text}>
          {folded ? `${cut}…` : text}
        </Txt>
      )}
      {folded && shown && (
        <>
          {note(hidden || !open ? WORDS.onlyStart : `${WORDS.onlyStart} ${WORDS.readFirst}`)}
          <Button
            testID="service-all"
            label={WORDS.showAll}
            onPress={() => setOpened(shown.digest)}
          />
        </>
      )}
      {going && going.length > 0 && (
        <View style={{ gap: S["space-1"] }}>
          {note(WORDS.files)}
          {going.map(({ id, name }) => (
            <Txt key={id}>{redact(name)}</Txt>
          ))}
        </View>
      )}
      {shown && wait.read && note(writtenLine({ place: wait.place, read: wait.read }))}
      {stays && note(stays)}
      {hidden && note(WORDS.hidden)}
      {open && wait.readFirst && note(readFirstLine(wait.readFirst))}
      {(open || again) && !lost && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {!hidden &&
            !folded &&
            (late
              ? button(WORDS.answer, "answer")
              : shown && (again ? button(WORDS.tryAgain, "again") : button(WORDS.post, "post")))}
          {open && button(late ? WORDS.dontAnswer : WORDS.dontPost, "dismiss")}
        </View>
      )}
      {problem && (
        <Txt accessibilityRole="alert" size={S["text-sm"]} color="danger">
          {problem}
        </Txt>
      )}
    </RequestFrame>
  );
}
