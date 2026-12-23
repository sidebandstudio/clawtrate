// This device's wait for a yes (`connection.join`), where an add is shown: what it waits for, what
// lets it in with no other device, Cancel, and how a wait ended. The setup code's sheet, the steps
// of an add over SSH, Connect again's cards and this Mac's own card draw these.
import { joinCommand, type JoinWait } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, type Ref } from "react";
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
        </>
      )}
      {announcer}
    </div>
  );
}

/** A press meant for what was there before comes within this. */
const SETTLE_MS = 500;

/** Whether what draws this has been there for half a second: until then a press isn't meant for it. */
export function useSettled(): () => boolean {
  const at = useRef(Infinity);
  useLayoutEffect(() => {
    at.current = performance.now();
  }, []);
  return () => performance.now() - at.current >= SETTLE_MS;
}

/** Cancel, which ignores a press in its first half second. */
export function JoinCancel({ onCancel, size }: { onCancel: () => void; size?: "sm" | undefined }) {
  const settled = useSettled();
  return (
    <button
      type="button"
      className="button"
      data-size={size}
      onClick={() => {
        if (settled()) onCancel();
      }}
    >
      {JOIN_WORDS.cancel}
    </button>
  );
}
