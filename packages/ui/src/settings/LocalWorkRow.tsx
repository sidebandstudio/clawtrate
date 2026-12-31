// Independent of the computer selected in the sidebar and its list of work machines.
import type { LocalWorkHome } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { LaptopIcon } from "../setup/machine-icons.tsx";
import { PAGE_TITLE, SettingsCard, SettingsGroup, SettingsRow } from "./parts.tsx";

export function LocalWorkRow() {
  const { localWork } = useBridge();
  const [home, setHome] = useState<LocalWorkHome | null>(null);
  const [confirmed, setConfirmed] = useState<LocalWorkHome | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const leaving = useRef(false);
  const revision = useRef(0);
  useEffect(() => {
    if (!localWork) return;
    const read = () => {
      if (leaving.current) return;
      const when = ++revision.current;
      void localWork({ kind: "read" }).then(
        (next) => {
          if (when !== revision.current || next === "unavailable") return;
          setConfirmed((previous) =>
            previous && next && previous.id === next.id && previous.name === next.name
              ? previous
              : null,
          );
          setHome(next);
        },
        () => {},
      );
    };
    read();
    globalThis.addEventListener?.("clawtrate-work-changed", read);
    // The other computer can also remove this Mac.
    const timer = setInterval(read, 10000);
    return () => {
      ++revision.current;
      clearInterval(timer);
      globalThis.removeEventListener?.("clawtrate-work-changed", read);
    };
  }, [localWork]);
  if (!localWork || !home) return null;
  const stop = async () => {
    if (leaving.current || !confirmed) return;
    leaving.current = true;
    ++revision.current;
    setBusy(true);
    try {
      const next = await localWork({ kind: "leave", home: confirmed });
      if (next === "unavailable") setFailed(true);
      else {
        setConfirmed(null);
        setHome(next);
      }
    } catch {
      setFailed(true);
    } finally {
      leaving.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsGroup>
        <SettingsCard>
          <SettingsRow
            icon={<LaptopIcon />}
            tile
            title={home.name}
            line="This Mac joined to run its bots."
          >
            <button
              type="button"
              className="button"
              onClick={() => {
                setConfirmed(home);
                setFailed(false);
              }}
            >
              Leave
            </button>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
      {confirmed && (
        <Dialog
          kind="confirm"
          role="alertdialog"
          testId="leave-work"
          labelledBy="leave-work-title"
          describedBy="leave-work-line"
          fallbackFocus={PAGE_TITLE}
          onClose={() => {
            if (!leaving.current) setConfirmed(null);
          }}
        >
          <div className="b-confirm">
            <h2 id="leave-work-title">Stop letting bots from {confirmed.name} work on this Mac?</h2>
            <p id="leave-work-line">Any runs from {confirmed.name} on this Mac will stop.</p>
            {failed && (
              <p role="alert" className="form-error">
                Couldn’t confirm that this Mac left. Check Computers and try again.
              </p>
            )}
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-b-focus
                disabled={busy}
                onClick={() => setConfirmed(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                data-tone="danger"
                aria-disabled={busy || undefined}
                onClick={() => void stop()}
              >
                {busy ? "Stopping…" : "Stop"}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
