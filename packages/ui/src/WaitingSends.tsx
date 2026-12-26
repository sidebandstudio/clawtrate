// The messages that came back and wait for the box to be free (#5864), at the end of their chat: with
// their words, the bot they go to and why they are back. Each goes into the box by itself once that
// is free. Until then, and in a chat with no box, it can be copied or deleted here, and sent again
// where all of it is left and the chat takes messages.
import {
  HostReplyLost,
  newSendId,
  randomId,
  refusedFiles,
  unansweredSend,
  withThreadLinks,
  type LinkedThread,
} from "@clawtrate/core";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useBridge } from "./bridge.tsx";
import {
  composedText,
  MISSING_CHIP,
  missingFilesReason,
  refusedTitle,
  unconfirmedNewTask,
  whyCameBack,
  type Notice,
} from "./Composer.tsx";
import { CopyFace, useCopied } from "./copied.tsx";
import { size } from "./file-limits.ts";
import { HAND_TO_WORDS } from "./hand-to.ts";
import { FileIcon } from "./icons.tsx";
import {
  keepSend,
  keptSendsVersion,
  onKeptSends,
  recoverSends,
  waitingSends,
  withWaiting,
  type KeptSend,
  type KeptSendFile,
  type WaitingSend,
} from "./kept-sends.ts";
import { MessageWords } from "./MessageBoundary.tsx";
import { SentReplyQuotes } from "./ReplyQuotes.tsx";
import { PersonText } from "./whole-text.tsx";

/** What waits in the chat of the drafts `keys`, the first pressed first. */
export function useWaitingSends(keys: readonly string[]): WaitingSend[] {
  const version = useSyncExternalStore(onKeptSends, keptSendsVersion, keptSendsVersion);
  const names = keys.join("\n");
  return useMemo(() => (version < 0 ? [] : waitingSends(names.split("\n"))), [names, version]);
}

const chipsOf = ({ chips }: KeptSend) => chips.map((chip) => ({ ...chip, description: null }));
const wordsOf = (send: KeptSend, links: readonly LinkedThread[]) =>
  composedText(chipsOf(send), send.quotes, withThreadLinks(send.text, links));
const repliesOf = ({ quotes }: KeptSend) =>
  quotes.flatMap(({ reply, text, cut }) =>
    reply ? [{ ...reply, text, ...(cut && { cut }) }] : [],
  );
const missingOf = ({ name, info, missing = "gone" }: KeptSendFile) => ({
  name,
  ...(info === null && { missing }),
});

const FILE_MISSING = "A file from this message is missing.";
const BACK_TO_BOX = "The message goes back to the message box once that is empty.";

type Chat = {
  taskKey: string;
  bot: { id: string; name: string };
  /** The chat's draft, and beside it that of its stand-in while it has one. */
  keys: readonly string[];
  /** It has a box, so what waits can go from here too. */
  box: boolean;
  connected: boolean;
  onAnnounce: (text: string) => void;
  onNotice: (notice: Omit<Notice, "id">) => void;
};

export function WaitingSends({ waiting, ...chat }: Chat & { waiting: readonly WaitingSend[] }) {
  const bridge = useBridge();
  const { taskKey, box, connected } = chat;
  const names = chat.keys.join("\n");
  // The box asks for those it takes back. With none, what was on its way at the end of the app is
  // asked for here, and stays.
  useEffect(() => {
    if (box) return;
    const ask = ({ id }: KeptSend) => bridge.invoke({ type: "findSent", key: taskKey, sendId: id });
    void recoverSends(
      names.split("\n"),
      ask,
      (send, became) => (became.found === "sent" ? null : (send.said ?? whyCameBack(became))),
      () => {},
    );
  }, [bridge, names, taskKey, box, connected]);
  return waiting.map((each) => <WaitingRow key={each.name} waiting={each} {...chat} />);
}

function WaitingRow({ waiting: { name, send }, ...chat }: Chat & { waiting: WaitingSend }) {
  const bridge = useBridge();
  const { connected, onAnnounce, onNotice } = chat;
  const [busy, setBusy] = useState(false);
  const { copied, copy } = useCopied();
  const [links, setLinks] = useState<readonly LinkedThread[]>([]);
  const tasks = send.tasks.join("\n");
  useEffect(() => {
    if (tasks === "") return;
    let drawn = true;
    void bridge.invoke({ type: "linkTasks", keys: tasks.split("\n") }).then(
      (read) => drawn && setLinks(read),
      () => {},
    );
    return () => void (drawn = false);
  }, [bridge, tasks, connected]);
  const words = wordsOf(send, links);
  const replies = repliesOf(send);
  const missing = missingFilesReason(send.files.map(missingOf));
  // What the box says of its files is said there: nothing can be added to them here.
  const reason = send.said.reason === missing ? null : send.said.reason;
  const bubble = (shown: ReactNode) => (
    <div className="msg" data-role="user" data-pending="held" role="group" aria-label="You">
      <div className="bubble">{shown}</div>
    </div>
  );
  const act = async (work: Parameters<typeof withWaiting>[2]) => {
    setBusy(true);
    try {
      await withWaiting(name, send, work);
    } catch (error) {
      // Nothing went: it waits as it did.
      const reason = error instanceof Error ? error.message : String(error);
      onNotice({ title: refusedTitle(null, false), reason });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="turn" data-role="user" data-testid="waiting-send">
      {send.handTo && (
        <div className="msg-caption" data-over="">
          <span>{`${HAND_TO_WORDS.chip} ${send.handTo.name}`}</span>
        </div>
      )}
      {replies.length > 0 && <SentReplyQuotes messageKey={send.id} quotes={replies} />}
      {send.files.length > 0 && (
        <div className="sent-files">
          {send.files.map(({ name, bytes, info, missing = "gone" }, at) => (
            <p key={at} className="sent-file">
              <FileIcon aria-hidden="true" />
              <span className="sent-file-name">{name}</span>
              <span className="sent-file-size">{size(bytes)}</span>
              {info === null && <span className="sent-file-note">{MISSING_CHIP[missing]}</span>}
            </p>
          ))}
        </div>
      )}
      {words.trim() !== "" && (
        <MessageWords text={words} person bubble={bubble}>
          <PersonText text={words} bubble={bubble} />
        </MessageWords>
      )}
      <div className="msg-caption" data-tone="danger">
        <span>{send.said.title}</span>
        {reason !== null && <span>{reason}</span>}
        {missing !== null && <span>{`${FILE_MISSING}${chat.box ? ` ${BACK_TO_BOX}` : ""}`}</span>}
        {words.trim() !== "" && (
          <button
            type="button"
            className="link-button"
            onClick={() =>
              void copy(words).then((result) =>
                onAnnounce(result === "copied" ? "Copied message" : "Couldn't copy."),
              )
            }
          >
            <CopyFace copied={copied}>Copy</CopyFace>
          </button>
        )}
        {chat.box && missing === null && (
          <button
            type="button"
            className="link-button"
            disabled={busy || !connected}
            onClick={() => void act((now, forget) => sendAgain(now, forget, bridge, chat))}
          >
            Resend
          </button>
        )}
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() =>
            void act((now, forget) => {
              forget();
              const attachmentIds = now.files.flatMap(({ info }) => (info ? [info.id] : []));
              if (attachmentIds.length > 0)
                void bridge.send({ type: "releaseAttachments", attachmentIds });
            })
          }
        >
          Delete
        </button>
      </div>
    </div>
  );
}

/**
 * Sends `old` to the bot it was meant for, under a new id, once its own can't bring it any more.
 * Throws with nothing sent. Refused later, it waits here again with why.
 */
async function sendAgain(
  old: KeptSend,
  forget: () => boolean,
  bridge: ReturnType<typeof useBridge>,
  { taskKey, bot, keys, onAnnounce, onNotice }: Chat,
): Promise<void> {
  const newTask = old.newTask === true;
  if (!newTask) {
    const became = await bridge.invoke({ type: "findSent", key: taskKey, sendId: old.id });
    if (became.found === "sent") return void forget();
  }
  const links =
    old.tasks.length > 0
      ? await bridge.invoke({ type: "linkTasks", keys: old.tasks, refuseUnlisted: true })
      : [];
  if (links.length < old.tasks.length)
    throw new Error("Its tasks couldn't be read. Send it again.");
  if (!forget()) return;
  const { said: _said, ...held } = old;
  const { handTo, files } = held;
  const send = { ...held, id: handTo ? randomId() : newSendId(), at: Date.now() };
  const kept = keepSend(keys[0]!, { ...send, emptied: true });
  const text = wordsOf(send, links);
  const infos = files.flatMap(({ info }) => (info ? [info] : []));
  const quotes = repliesOf(send);
  const withIt = {
    ...(links.length > 0 && { linkKeys: links.map(({ link }) => link.key) }),
    ...(kept.kept() && { kept: true as const }),
  };
  const message = {
    ...{ type: "sendMessage" as const, key: taskKey, text, mode: "auto" as const },
    ...{ attachmentIds: infos.map(({ id }) => id), sendId: send.id },
    ...(handTo
      ? { handTo: handTo.botId }
      : {
          ...(infos.length > 0 && { engineFiles: infos }),
          ...(quotes.length > 0 && { quotes }),
        }),
    ...withIt,
  };
  const goes = async () => {
    if (!newTask) {
      await bridge.invoke(message);
      if (handTo) onAnnounce(HAND_TO_WORDS.sent(handTo.name));
      return;
    }
    const create = { type: "createTask" as const, botId: bot.id, text, label: null, ...withIt };
    const { key } = await bridge.invoke(create);
    // The new task runs on its own; this viewer stays on this one.
    void bridge.send({ type: "closeSession", key });
    onAnnounce("Started as a new task");
  };
  // Not waited for: the row is the message's own from here on.
  void goes().then(kept.settled, (error: unknown) => {
    if (unansweredSend(error)) {
      if (newTask) onNotice(unconfirmedNewTask(error, bot.name));
      return kept.settled();
    }
    // The browser lost its host, which may have it: it is asked for once that is back.
    if (error instanceof HostReplyLost && kept.leaves()) return;
    const became = refusedFiles(error);
    const back = files.map((file): KeptSendFile => {
      const now = became?.kept.find(({ id }) => id === file.info?.id);
      if (now) return { ...file, info: now.file };
      const lost = became?.missing.find(({ id }) => id === file.info?.id);
      return lost ? { ...file, info: null, missing: lost.why } : file;
    });
    const reason =
      missingFilesReason(back.map(missingOf)) ??
      (error instanceof Error ? error.message : String(error));
    // With no room to say why, it is asked for once more, as one this page left.
    if (!kept.waits({ title: refusedTitle(error, newTask), reason }, back)) kept.leaves();
  });
}
