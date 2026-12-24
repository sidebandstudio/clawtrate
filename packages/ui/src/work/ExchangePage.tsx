// "Open full exchange" (#4326): every message between two bots that a task started, in the Work
// pane beside the conversation, or over it where the pane is a drawer. Read only: a file opens, and
// so does the other bot's task; nothing here sends or changes anything.
import { gatewayStamp, type Bot } from "@clawtrate/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import {
  backTo,
  exchangeSignal,
  withNewest,
  type ExchangeRequest,
  type HeldExchange,
} from "../cards/exchange.ts";
import { MessageWords } from "../cards/MessagedCard.tsx";
import { MessageFiles } from "../cards/MessageFiles.tsx";
import { botFor } from "../cards/model.ts";
import { stampTime } from "../format.ts";
import { CloseIcon } from "../icons.tsx";
import { CUT_WORDS } from "../message-words.ts";
import { shownStamp } from "../stamp.ts";
import { ArtifactReader } from "./ArtifactReader.tsx";
import type { ArtifactRequest } from "./artifact-request.ts";
import { choose, WorkLinksContext, type WorkLinks } from "./links.tsx";
import { useFocusAfterLoss } from "./open-focus.ts";
import { ReadingContext } from "./reading.ts";
import "./exchange.css";

/** What couldn't be read: the newest messages, or the ones before those shown. */
type Failed = "newest" | "earlier" | null;

const nothing = () => {};

export function ExchangePage({
  request,
  bots,
  closeRef,
  onClose,
}: {
  request: ExchangeRequest;
  bots: Bot[];
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const { taskKey, me, other } = request;
  const [held, setHeld] = useState<HeldExchange | null>(null);
  const [failed, setFailed] = useState<Failed>(null);
  const [said, setSaid] = useState("");
  const [file, setFile] = useState<{ request: ArtifactRequest; bot: string } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fileTitleRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const earlierRef = useRef<HTMLButtonElement>(null);
  const signal = useClawtrateSelector((state) => exchangeSignal(state, taskKey, other.id));

  const read = useCallback(
    async (before?: HeldExchange["earlier"]) => {
      const page = await bridge.invoke({
        type: "readExchange",
        key: taskKey,
        botId: other.id,
        stamp: gatewayStamp(bridge.getState().connection),
        ...(before && { before }),
      });
      if (page.status === "unsupported") throw new Error("unsupported");
      return page;
    },
    [bridge, taskKey, other.id],
  );
  // The newest page, at first and each time the exchange may have changed. Only the last one asked
  // is taken, so an older answer never takes back a newer message.
  const asked = useRef(0);
  const known = useRef<ReadonlySet<string> | null>(null);
  const readNewest = useCallback(() => {
    const mine = ++asked.current;
    const before = known.current;
    const reading = read().then((page) => (before ? backTo(before, page, read) : page));
    reading.then(
      (page) => {
        if (mine !== asked.current) return;
        const news = before && page.messages.findLast((each) => !before.has(each.id));
        if (news) setSaid(`New message from ${news.botId === me.id ? me.name : other.name}`);
        known.current = new Set([
          ...(known.current ?? []),
          ...page.messages.map((each) => each.id),
        ]);
        setFailed(null);
        setHeld((held) => withNewest(held, page));
      },
      () => mine === asked.current && setFailed("newest"),
    );
  }, [read, me, other]);
  useEffect(() => {
    // While the connection is down, what was read stays as it is.
    if (signal !== null || known.current === null) readNewest();
    return () => {
      asked.current += 1;
    };
  }, [readNewest, signal]);

  // Older messages go in above the ones shown, which stay where they are.
  const kept = useRef<{ row: Element; top: number } | null>(null);
  const readEarlier = () => {
    if (!held?.earlier) return;
    read(held.earlier).then(
      (page) => {
        for (const each of page.messages) known.current = new Set([...known.current!, each.id]);
        const row = listRef.current?.querySelector("ol > li");
        kept.current = row ? { row, top: row.getBoundingClientRect().top } : null;
        setFailed(null);
        setHeld((now) => {
          const has = new Set(now?.messages.map((each) => each.id));
          const older = page.messages.filter((each) => !has.has(each.id));
          return { ...page, messages: [...older, ...(now?.messages ?? [])] };
        });
      },
      () => setFailed("earlier"),
    );
  };
  useLayoutEffect(() => {
    const scroller = listRef.current;
    if (!kept.current || !scroller) return;
    const { row, top } = kept.current;
    kept.current = null;
    scroller.scrollTop += row.getBoundingClientRect().top - top;
  }, [held]);

  // Its title takes the keyboard as it opens, and again when what had it goes.
  useLayoutEffect(() => titleRef.current?.focus({ preventScroll: true }), []);
  useFocusAfterLoss(retryRef, () => titleRef.current);
  useFocusAfterLoss(earlierRef, () => titleRef.current);

  // A file takes the list's place, read from its message's task; Back returns to the list where it
  // was, on the file.
  const left = useRef<{ top: number; from: HTMLElement | null } | null>(null);
  const messages = held?.messages;
  const links = useMemo<WorkLinks>(
    () => ({
      pathsOf: () => ({ paths: [], change: false }),
      openFile: nothing,
      back: null,
      goBack: nothing,
      openArtifact: (asked) => {
        choose();
        const row = document.getElementById(asked.rowId);
        const pressed = document.activeElement;
        const from = pressed instanceof HTMLElement && row?.contains(pressed) ? pressed : row;
        left.current = { top: listRef.current?.scrollTop ?? 0, from };
        const { artifactId } = asked.file;
        const message = messages?.find(
          ({ taskKey, files }) =>
            taskKey === asked.taskKey && files.some((each) => each.artifactId === artifactId),
        );
        setFile({
          bot: message?.botId === me.id ? me.name : other.name,
          request: {
            ...asked,
            openedOn: shownStamp(bridge.getState().connection),
            nonce: 0,
          },
        });
      },
    }),
    [bridge, messages, me, other],
  );
  useLayoutEffect(() => {
    if (file) return fileTitleRef.current?.focus({ preventScroll: true });
    if (!left.current) return;
    const { top, from } = left.current;
    left.current = null;
    if (listRef.current) listRef.current.scrollTop = top;
    (from ?? titleRef.current)?.focus({ preventScroll: true });
  }, [file]);

  const notice = (what: Failed) => (
    <div className="exchange-failed" role="alert" data-testid="exchange-failed">
      <p>Couldn't load this exchange.</p>
      <button
        type="button"
        className="button"
        data-size="sm"
        ref={retryRef}
        onClick={() => {
          setFailed(null);
          (what === "earlier" ? readEarlier : readNewest)();
        }}
      >
        Try again
      </button>
    </div>
  );
  const title = `${me.name} and ${other.name}`;
  return (
    <section
      className="exchange-page"
      aria-labelledby="exchange-title"
      data-testid="exchange"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (file) setFile(null);
        else onClose();
      }}
    >
      <div className="work-top">
        <h2 id="exchange-title" ref={titleRef} tabIndex={-1}>
          {title}
        </h2>
        <button
          type="button"
          className="icon-button work-close"
          data-variant="quiet"
          ref={closeRef}
          onClick={onClose}
          aria-label="Close exchange"
          title="Close (Esc)"
        >
          <CloseIcon />
        </button>
      </div>
      {file && (
        <div className="work-sections">
          {/* The pane keeps its width: only a file open in Library asks for the reading one. */}
          <ReadingContext.Provider value={nothing}>
            <ArtifactReader
              key={file.request.file.artifactId}
              bridge={bridge}
              request={file.request}
              bot={file.bot}
              backLabel="Back to the exchange"
              onBack={() => setFile(null)}
              announce={setSaid}
              headingRef={fileTitleRef}
              wide={false}
              onWide={nothing}
              onShowInChat={nothing}
              alone
            />
          </ReadingContext.Provider>
        </div>
      )}
      <div className="work-sections exchange-scroll" ref={listRef} hidden={file !== null}>
        {held === null ? (
          failed ? (
            notice(failed)
          ) : (
            <p className="work-note" role="status">
              Loading messages…
            </p>
          )
        ) : (
          <>
            {failed === "earlier"
              ? notice(failed)
              : held.earlier && (
                  <button
                    type="button"
                    className="button exchange-earlier"
                    data-size="sm"
                    ref={earlierRef}
                    onClick={readEarlier}
                  >
                    Show earlier messages
                  </button>
                )}
            {held.older && (
              <p className="exchange-older">
                {`Earlier messages aren't shown here. You can find them in ${other.name}'s tasks.`}
              </p>
            )}
            <WorkLinksContext.Provider value={links}>
              <ol aria-label={`Messages between ${title} in this task`}>
                {held.messages.map((message) => {
                  const from = message.botId === me.id ? me : other;
                  return (
                    <Fragment key={message.id}>
                      <li>
                        <Avatar bot={botFor(bots, from.id, from.name)} />
                        <div>
                          <p className="exchange-from">
                            <b>{from.name}</b>
                            <time dateTime={new Date(message.at).toISOString()}>
                              {stampTime(message.at)}
                            </time>
                          </p>
                          {message.text !== "" && (
                            <div className="exchange-words">
                              <MessageWords text={message.text} />
                            </div>
                          )}
                          {message.cut && <p className="exchange-cut">{CUT_WORDS.notice}</p>}
                          <MessageFiles
                            taskKey={message.taskKey}
                            files={message.files}
                            sentAt={message.at}
                          />
                        </div>
                      </li>
                      {message.replyGone && (
                        <li>
                          <Avatar bot={botFor(bots, other.id, other.name)} />
                          <p className="exchange-gone">
                            {`${other.name} replied, but that task is no longer here, so the reply can't be shown.`}
                          </p>
                        </li>
                      )}
                    </Fragment>
                  );
                })}
              </ol>
            </WorkLinksContext.Provider>
            {failed === "newest" && notice(failed)}
          </>
        )}
      </div>
      {request.openTask && !file && (
        <div className="exchange-foot">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => request.openTask?.(request.opener)}
          >
            {`Open in ${other.name}`}
          </button>
        </div>
      )}
      <p className="visually-hidden" role="status">
        {said}
      </p>
    </section>
  );
}
