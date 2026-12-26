// This device's wait for a yes (`connection.join`), where an add is shown: what it waits for, what
// lets it in with no other device, Cancel, Enter link, and how a wait ended. The setup code's sheet,
// the steps of an add over SSH, Connect again's cards and this Mac's own card draw these.
import { joinCommand, type JoinWait } from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type Ref,
  type RefObject,
} from "react";
import { OnTopSince } from "./bots/on-top.ts";
import { useAnnouncer } from "./bots/parts.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { JOIN_WORDS } from "./join-words.ts";

/** What it waits for, said once as it shows, and the administrator's command when the engine sent it. */
export function JoinWaiting({
  join,
  computer,
  title,
}: {
  join: JoinWait;
  computer: string;
  title?: Ref<HTMLParagraphElement>;
}) {
  const [announcer, announce] = useAnnouncer();
  const command = joinCommand(join);
  const [before, option, after] = JOIN_WORDS.ownAddress;
  useEffect(() => announce(JOIN_WORDS.waiting), [announce]);
  return (
    <div className="join-wait" data-testid="join-wait">
      <p className="join-wait-title" ref={title} tabIndex={-1}>
        {JOIN_WORDS.waiting}
      </p>
      {command !== undefined && (
        <>
          <p className="join-wait-line">{JOIN_WORDS.noDevice(computer)}</p>
          <CommandLine command={command} label="Copy command" />
          {join.way === "own-address" && (
            <p className="join-wait-line">
              {before}
              <span className="join-wait-option">{option}</span>
              {after}
            </p>
          )}
          <p className="join-wait-line">{JOIN_WORDS.prints}</p>
        </>
      )}
      {announcer}
    </div>
  );
}

/** A press meant for what was there before comes within this. */
const SETTLE_MS = 500;

/**
 * Whether what draws this has been there for half a second, and its dialog on top of any other for
 * as long: until then a press isn't meant for it.
 */
export function useSettled(): () => boolean {
  const at = useRef(Infinity);
  const onTop = useContext(OnTopSince);
  useLayoutEffect(() => {
    at.current = performance.now();
  }, []);
  return () => performance.now() - Math.max(at.current, onTop()) >= SETTLE_MS;
}

/**
 * What takes the link a command printed when it is opened, not pasted: the wait on screen that shows
 * the command, as Enter link would and then with the link in the field.
 */
export const OpenedLinkTaker = createContext<RefObject<((link: string) => void) | null>>({
  current: null,
});

/**
 * Cancel and, beside the command, Enter link: each ends the wait, and ignores a press in its first
 * half second. `onCancel` left out: only Enter link, where a card has its own Cancel. `onEnter`:
 * with the link, for one that was opened (`OpenedLinkTaker`).
 */
export function JoinButtons({
  join,
  onCancel,
  onEnter,
  size,
}: {
  join: JoinWait;
  onCancel?: (() => void) | undefined;
  onEnter: (link?: string) => void;
  size?: "sm" | undefined;
}) {
  const settled = useSettled();
  const takerRef = useContext(OpenedLinkTaker);
  const enters = join.command !== undefined;
  // With the page it is drawn on, so that a link never goes to a wait that just left it.
  useLayoutEffect(() => {
    if (!enters) return;
    const take = (link: string) => onEnter(link);
    takerRef.current = take;
    return () => {
      if (takerRef.current === take) takerRef.current = null;
    };
  }, [enters, onEnter, takerRef]);
  const button = (label: string, press: () => void) => (
    <button
      type="button"
      className="button"
      data-size={size}
      onClick={() => {
        if (settled()) press();
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      {onCancel && button(JOIN_WORDS.cancel, onCancel)}
      {enters && button(JOIN_WORDS.enter, () => onEnter())}
    </>
  );
}
