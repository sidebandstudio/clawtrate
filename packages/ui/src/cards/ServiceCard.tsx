// What waits for the person from Slack or Discord, in the chat it came to (#4187): a message that
// got here late, with Answer and Don't answer, and a reply others there would see, with exactly what
// would be posted, where, and Post and Don't post. Post names the reply it showed (its digest), so
// the engine posts that one or none. Only the person whose link it is is ever told of one.

import type { ServiceWaitCard, ServiceWaitDecision } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { OpenPlace } from "../connections/ServiceDialogs.tsx";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import { FileIcon } from "./parts.tsx";
import {
  postPlace,
  pressWords,
  serviceCard,
  readFirstLine,
  SERVICE_CARD_WORDS as WORDS,
  writtenLine,
} from "./service-card-words.ts";
import type { ServiceWaits, ShownWait } from "./service-waits.ts";

type Reply = NonNullable<ServiceWaitCard["reply"]>;

/** Exactly what others there would see: the words, and the files that go with them. */
function ReplyPosted({
  reply,
  cut,
  open,
  onAll,
}: {
  reply: Reply;
  /** Its start, while only that is shown. */
  cut: string | null;
  /** Whether it still waits for a yes, which comes after reading all of it. */
  open: boolean;
  onAll: () => void;
}) {
  const words = useRef<HTMLParagraphElement>(null);
  const opened = useRef(false);
  // Read on from the words, once the button that showed the rest is gone.
  useLayoutEffect(() => {
    if (cut !== null || !opened.current) return;
    opened.current = false;
    words.current?.focus({ preventScroll: true });
  }, [cut]);
  const going = reply.files.filter(({ stays }) => !stays);
  return (
    <article className="mail-letter" aria-label={WORDS.reply}>
      {reply.text !== "" && (
        <p className="service-text" tabIndex={-1} ref={words}>
          {cut ?? reply.text}
          {cut !== null && "…"}
        </p>
      )}
      {cut !== null && (
        <p className="service-start">
          {open ? `${WORDS.onlyStart} ${WORDS.readFirst}` : WORDS.onlyStart}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              opened.current = true;
              onAll();
            }}
          >
            {WORDS.showAll}
          </button>
        </p>
      )}
      {going.length > 0 && (
        <ul className="message-files" aria-label={WORDS.files}>
          {going.map(({ id, name }) => (
            <li key={id}>
              <FileIcon />
              <span className="message-file-name">{name}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

type Failed = { error: unknown; digest: string | undefined };

export function ServiceCardView({
  wait,
  domId,
  decide,
}: {
  wait: ShownWait;
  domId: string;
  decide: ServiceWaits["decide"];
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  /** The digest of the long reply that was opened whole: another one starts folded. */
  const [opened, setOpened] = useState<string | null>(null);
  const { gone, reply, stands } = wait;
  const { open, again, hidden, title, line, shown, cut, stays } = serviceCard(wait, opened);

  // A press, here or on another device, takes the buttons away: focus that was in the card goes to
  // what became of it, or to Try again.
  const focusInside = useRef(false);
  const result = useRef<HTMLElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const drawn = `${stands} ${gone} ${again}`;
  const before = useRef(drawn);
  useLayoutEffect(() => {
    if (before.current === drawn) return;
    before.current = drawn;
    if (focusInside.current) (retry.current ?? result.current)?.focus({ preventScroll: true });
  }, [drawn]);
  const track = {
    onFocus: () => (focusInside.current = true),
    onBlur: (event: FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        focusInside.current = false;
    },
  };

  const press = async (decision: ServiceWaitDecision) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await decide(wait, decision);
    } catch (error) {
      setFailed({ error, digest: reply?.digest });
    } finally {
      setBusy(false);
    }
  };
  // A press leaves the buttons focusable: turning one off drops the focus it has.
  const off = { disabled: !env.connected, "aria-disabled": busy || undefined };
  const button = (label: string, decision: ServiceWaitDecision, primary = false) => (
    <DecideButton
      type="button"
      className="button"
      {...(primary && { "data-variant": "primary" })}
      {...off}
      onClick={() => void press(decision)}
    >
      {label}
    </DecideButton>
  );

  const card = (title: string, state: string, body: ReactNode) => (
    <section
      className="card request service-card"
      data-kind="approval"
      data-state={state}
      data-testid="service-card"
      id={domId}
      aria-labelledby={`${domId}-title`}
      {...track}
    >
      <header className="request-head">
        <h2
          className="request-title"
          id={`${domId}-title`}
          {...(!open && {
            tabIndex: -1,
            ref: (node: HTMLElement | null) => {
              result.current = node;
            },
          })}
        >
          {title}
        </h2>
      </header>
      {body}
    </section>
  );
  const problem = failed !== null && (open || again) && (
    <p className="request-ended" role="alert">
      {pressWords(failed.error, failed.digest !== reply?.digest)}
    </p>
  );

  if (open && stands === "start")
    return card(
      title,
      "pending",
      <>
        <p className="request-summary mail-line">{line}</p>
        <div className="request-actions">
          {button(WORDS.answer, "answer", true)}
          {button(WORDS.dontAnswer, "dismiss")}
        </div>
        {problem}
      </>,
    );

  // Nothing more to say or press: one line, under the answer that stands there.
  if (!open && line === null)
    return (
      <p
        className="request-always"
        data-testid="service-card"
        data-state={gone ? "ended" : stands}
        id={domId}
        role="status"
        tabIndex={-1}
        ref={(node) => {
          result.current = node;
        }}
        {...track}
      >
        {title}
      </p>
    );

  return card(
    title,
    open ? "pending" : gone ? "ended" : stands,
    <>
      <p className="request-summary mail-line" role={open ? undefined : "status"}>
        {line}
      </p>
      {open && wait.link && <OpenPlace at={wait.link} name={postPlace(wait)} />}
      {shown && (
        <ReplyPosted
          reply={shown}
          cut={cut}
          open={open && !hidden}
          onAll={() => setOpened(shown.digest)}
        />
      )}
      {shown && wait.read && (
        <p className="request-foot">{writtenLine({ place: wait.place, read: wait.read })}</p>
      )}
      {stays !== null && <p className="request-foot">{stays}</p>}
      {hidden && <p className="request-foot">{WORDS.hidden}</p>}
      {open && wait.readFirst && <p className="request-foot">{readFirstLine(wait.readFirst)}</p>}
      {open && (
        <div className="request-actions">
          {cut === null && !hidden && button(WORDS.post, "post", true)}
          {button(WORDS.dontPost, "dismiss")}
        </div>
      )}
      {again && (
        <div className="request-actions">
          <DecideButton
            type="button"
            className="button"
            data-variant="primary"
            ref={retry}
            {...off}
            onClick={() => void press("again")}
          >
            {WORDS.tryAgain}
          </DecideButton>
        </div>
      )}
      {problem}
    </>,
  );
}
