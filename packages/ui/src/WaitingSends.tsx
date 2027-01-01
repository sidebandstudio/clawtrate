// The messages that came back and wait for the box to be free (#5864), at the end of their chat: with
// their words, the bot they go to and why they are back. Each goes into the box by itself once that
// is free, and is sent from there. Until then, and in a chat with no box, it can be copied or
// deleted here, and one that Cancel left here can be sent (#6500). One whose engine is slow to say
// whether it arrived stands here too, to be read and copied meanwhile. So does a new bot's first
// request that nobody can say of: it never goes into the box or out by itself, and is there until the
// engine can say, or the person sends it again.
import {
  gatewayStamp,
  unansweredSend,
  withThreadLinks,
  type Bot,
  type LinkedThread,
} from "@clawtrate/core";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useBridge, useClawtrateSelector } from "./bridge.tsx";
import { useRetryUpdate } from "./bots/retry-update.tsx";
import { retryPlace, retryTarget } from "./bots/retry-target.ts";
import {
  composedText,
  isSecondClick,
  MISSING_CHIP,
  missingFilesReason,
  sendCanceled,
  unkeptNote,
  whyCameBack,
} from "./Composer.tsx";
import { CopyFace, useCopied } from "./copied.tsx";
import { messageFileDetail, messageFilePlaces } from "./same-name-files.ts";
import { HAND_TO_WORDS } from "./hand-to.ts";
import { FileIcon } from "./icons.tsx";
import { heldOf, letGoIds } from "./kept-files.ts";
import {
  askOf,
  endWaiting,
  keptSendsVersion,
  onKeptSends,
  recoverSends,
  sendUnsure,
  waitingSends,
  type KeptSend,
  type KeptSendFile,
  type WaitingSend,
} from "./kept-sends.ts";
import { MessageWords } from "./MessageBoundary.tsx";
import { SentReplyQuotes } from "./ReplyQuotes.tsx";
import { PersonText } from "./whole-text.tsx";

/**
 * What waits in the chat of the drafts `keys`, the first pressed first. One that Edit was taking
 * out isn't drawn a second time while `inChat` finds it there.
 */
export function useWaitingSends(
  keys: readonly string[],
  inChat: (messageId: string) => boolean = () => false,
): WaitingSend[] {
  const version = useSyncExternalStore(onKeptSends, keptSendsVersion, keptSendsVersion);
  const names = keys.join("\n");
  const all = useMemo(() => (version < 0 ? [] : waitingSends(names.split("\n"))), [names, version]);
  // A first request the chat shows, on its way again or there by now, isn't drawn beside itself.
  return all.filter(({ unsure, send: { id, edit } }) =>
    unsure ? !inChat(id) : edit === undefined || !inChat(edit),
  );
}

/** Its engine goes by its id: sent again, it is there once. */
const AGAIN = "Try again";
/** No engine has said that. */
const AGAIN_TWICE = "Send again. It may arrive twice.";

const chipsOf = ({ chips }: KeptSend) => chips.map((chip) => ({ ...chip, description: null }));
const wordsOf = (send: KeptSend, links: readonly LinkedThread[]) =>
  composedText(chipsOf(send), send.quotes, withThreadLinks(send.text, links));
const repliesOf = ({ quotes }: KeptSend) =>
  quotes.flatMap(({ reply, text, cut }) =>
    reply ? [{ ...reply, text, ...(cut && { cut }) }] : [],
  );
const missingOf = ({ name, info, held, missing = "gone" }: KeptSendFile) => ({
  name,
  ...(info === null && !held && { missing }),
});

const FILE_MISSING = "A file from this message is missing.";
/** How a reason ends that is said beside the box. The row says itself where its message goes. */
const BACK_HERE = / (?:Your message is|Yours is|It's) back here\.$/;
const BACK_TO_BOX = "goes back to the message box once that's empty.";

type Chat = {
  bot: Pick<Bot, "id" | "worksOn">;
  taskKey: string;
  /** The chat's draft, and beside it that of its stand-in while it has one. */
  keys: readonly string[];
  /** It has a box, which takes what waits here. */
  box: boolean;
  connected: boolean;
  onAnnounce: (text: string) => void;
};

export function WaitingSends({ waiting, ...chat }: Chat & { waiting: readonly WaitingSend[] }) {
  const bridge = useBridge();
  const { taskKey, box, connected } = chat;
  const names = chat.keys.join("\n");
  // The box asks for those it takes back. With none, what was on its way at the end of the app is
  // asked for here, and stays.
  useEffect(() => {
    if (box) return;
    const ask = (send: KeptSend) => bridge.invoke(askOf(taskKey, send));
    return recoverSends(
      names.split("\n"),
      connected,
      ask,
      (send, became) => {
        if (became.found !== "sent") return send.said ?? whyCameBack(became);
        letGoIds(heldOf(send.files), bridge);
        return null;
      },
      () => {},
    );
  }, [bridge, names, taskKey, box, connected]);
  return waiting.map((each) => <WaitingRow key={each.name} waiting={each} {...chat} />);
}

function WaitingRow({
  waiting: { name, send, asked, unsure },
  ...chat
}: Chat & { waiting: WaitingSend }) {
  const bridge = useBridge();
  const { box, connected, onAnnounce, bot } = chat;
  const connection = useClawtrateSelector((s) => s.connection);
  const accounts = useClawtrateSelector((s) => s.accounts);
  const machines = useClawtrateSelector((s) => s.workMachines);
  const binding = accounts.bindings.find((each) => each.botId === bot.id);
  const retryOn = retryTarget(connection, bot, binding, machines);
  const update = useRetryUpdate(connection, machines);
  const [refusal, setRefusal] = useState<string | null>(null);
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
  // What the person wrote: their comment on each quote, as the row draws it, and then the words.
  const own = [...replies.map(({ comment }) => comment), words]
    .filter((each) => each.trim() !== "")
    .join("\n\n");
  const places = messageFilePlaces(send.files);
  const missing = missingFilesReason(send.files.map(missingOf));
  // What the box says of its files is said there: nothing can be added to them here. And nothing is
  // being checked with no connection.
  const reason =
    send.said.reason === missing || (asked && !connected)
      ? null
      : (send.said.reason?.replace(BACK_HERE, "") ?? null);
  const bubble = (shown: ReactNode) => (
    <div className="msg" data-role="user" data-pending="held" role="group" aria-label="You">
      <div className="bubble">{shown}</div>
    </div>
  );
  const sendAgain = () =>
    retryOn &&
    sendUnsure(name, send, () =>
      bridge
        .invoke({
          ...{ type: "sendSetupMessage", key: chat.taskKey, text: send.text, id: send.id },
          ...{ stamp: gatewayStamp(connection), kept: true, again: true, retryOn },
        })
        .then(
          () => true,
          (error: unknown) => {
            if (unansweredSend(error)) return true;
            setRefusal(error instanceof Error ? error.message : String(error));
            return false;
          },
        ),
    );
  const drop = async () => {
    if (!(await endWaiting(name, send))) return;
    const engines = send.files.flatMap(({ info }) => (info ? [info.id] : []));
    letGoIds([...engines, ...heldOf(send.files)], bridge);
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
          {send.files.map((file, at) => (
            <p key={at} className="sent-file">
              <FileIcon aria-hidden="true" />
              <span className="sent-file-name">{file.name}</span>
              <span className="sent-file-size">{messageFileDetail(file.bytes, places[at])}</span>
              {file.info === null && !file.held && (
                <span className="sent-file-note">{MISSING_CHIP[file.missing ?? "gone"]}</span>
              )}
              {file.held && file.unkept && (
                <span className="sent-file-note">{unkeptNote(file.unkept)}</span>
              )}
            </p>
          ))}
        </div>
      )}
      {words.trim() !== "" && (
        <MessageWords text={words} person bubble={bubble}>
          <PersonText text={words} bubble={bubble} />
        </MessageWords>
      )}
      <div className="msg-caption" data-tone={asked ? undefined : "danger"}>
        <span>{send.said.title}</span>
        {reason !== null && <span>{reason}</span>}
        {!asked && missing !== null && <span>{FILE_MISSING}</span>}
        {!asked && !unsure && box && (
          // Behind the sentence of a file "It" would be that.
          <span>{`${missing === null ? "It" : "The message"} ${BACK_TO_BOX}`}</span>
        )}
        {own !== "" && (
          <button
            type="button"
            className="link-button"
            onClick={() =>
              void copy(own).then((result) =>
                onAnnounce(result === "copied" ? "Copied message" : "Couldn't copy."),
              )
            }
          >
            <CopyFace copied={copied}>Copy</CopyFace>
          </button>
        )}
        {unsure && refusal && (
          <span role="alert">
            {refusal} {retryPlace(retryOn, binding, accounts.accounts, machines, connection)}
          </span>
        )}
        {unsure && update && <span>{update}</span>}
        {unsure && retryOn && (
          <button
            type="button"
            className="link-button"
            disabled={!connected}
            onClick={() => void sendAgain()}
          >
            {send.repeats ? AGAIN : AGAIN_TWICE}
          </button>
        )}
        {send.canceled && box && (
          <button
            type="button"
            className="link-button"
            disabled={!connected}
            onClick={(event) =>
              !isSecondClick(event) && void sendCanceled(bridge, chat.taskKey, { name, send })
            }
          >
            Send
          </button>
        )}
        {!asked && (
          <button
            type="button"
            className="link-button"
            onClick={(event) => !isSecondClick(event) && void drop()}
          >
            Delete
          </button>
        )}
      </div>
    </div>
  );
}
