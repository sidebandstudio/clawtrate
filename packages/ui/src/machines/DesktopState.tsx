// The gateway's own desktop, on the page where a bot's machine is set (work-pane.md section 16,
// moved from the Computer tab's Machine card, #1440): its line only when it isn't available or a
// prepare of it failed, with the gateway's reason behind an "i", and "Prepare it again". The
// same read as before (`readMachine`, `computer.status`), asked when the page opens; the prepare
// is its own request, one at a time. A failure a prepare found is kept by the bot's settings while
// they live (the gateway gives the reason only to the prepare), and opened again, the page offers
// Prepare it again beside it.

import {
  computerWords as words,
  mainTaskKey,
  type ClawtrateBridge,
  type MachineFacts,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  afterRead,
  desktopLine,
  prepareResult,
  type PrepareTried,
} from "../work/computer-plain.ts";

/** A failed prepare, and the opening of the page it was found in. */
export type DesktopKept = { tried: PrepareTried; showing: number } | null;

export function DesktopState({
  bridge,
  botId,
  online,
  showing,
  kept,
  onKeep,
}: {
  bridge: ClawtrateBridge;
  botId: string;
  /** Connected, with the page open: nothing is asked otherwise. */
  online: boolean;
  /** Which opening of the page this is. */
  showing: number;
  kept: DesktopKept;
  onKeep: (next: (before: DesktopKept) => DesktopKept) => void;
}) {
  const [desktop, setDesktop] = useState<MachineFacts["desktop"]>(null);
  const [preparing, setPreparing] = useState(false);
  // Reads are numbered as they start: only the newest one's answer is kept, and a kept failure is
  // ended only by a read begun after the prepare answered.
  const started = useRef(0);
  const triedAt = useRef(0);
  const ask = (probe: boolean) =>
    bridge.invoke({ type: "readMachine", key: mainTaskKey(botId), nodes: [], probe });

  useEffect(() => {
    if (!online) return;
    const seq = ++started.current;
    bridge.invoke({ type: "readMachine", key: mainTaskKey(botId), nodes: [], probe: false }).then(
      (answer) => {
        if (seq !== started.current) return;
        setDesktop(answer.desktop);
        const newer = seq > triedAt.current;
        onKeep((before) =>
          before && afterRead(before.tried, answer.desktop, newer) === null ? null : before,
        );
      },
      () => {},
    );
    // Leaving the page, the bot or the connection: what is still out is no longer asked for.
    return () => {
      started.current += 1;
      setPreparing(false);
    };
    // `onKeep` is the owner's setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, botId, online]);

  const prepare = () => {
    if (!online || preparing) return;
    setPreparing(true);
    const seq = ++started.current;
    const found = (result: PrepareTried | null, answer: MachineFacts["desktop"] | undefined) => {
      if (seq !== started.current) return;
      triedAt.current = seq;
      setPreparing(false);
      onKeep(() => (result ? { tried: result, showing } : null));
      if (answer !== undefined) setDesktop(answer);
    };
    ask(true).then(
      (answer) => found(prepareResult(answer.desktop), answer.desktop),
      (error: unknown) =>
        found({ reason: error instanceof Error ? error.message : null }, undefined),
    );
  };

  const line = desktopLine(desktop, kept?.tried ?? null, kept !== null && kept.showing !== showing);
  if (!line) return null;
  const id = `desktop-${line.kind}`;
  return (
    <div
      className="computer-failure"
      data-testid={line.kind === "prepare-failed" ? "desktop-prepare-failed" : "desktop-state"}
    >
      <p className="files-alert" role="alert">
        <span>
          {line.kind === "prepare-failed"
            ? words.prepareFailedLine
            : "The gateway's desktop isn't available."}
          {line.detail && (
            <>
              {" "}
              <InfoTip id={`${id}-why`} about="the gateway's reason" />
            </>
          )}
        </span>
        {(line.kind === "unavailable" || line.again) && (
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={preparing}
            onClick={prepare}
          >
            {preparing ? "Preparing…" : "Prepare it again"}
          </button>
        )}
      </p>
      {line.detail && <InfoCard id={`${id}-why`}>{line.detail}</InfoCard>}
    </div>
  );
}
