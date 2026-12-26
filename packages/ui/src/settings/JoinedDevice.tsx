// Another device that joined as this person, said on their others until they close it or the device
// is gone, one after the other. Its Remove asks what Paired devices asks. The host keeps which
// device it is and on which engine: a window sends back only the notice's id.
import type { JoinedNotice } from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { inside } from "../computer-title.ts";
import { PHONE_SHEET_WORDS } from "../PhoneCodeSheet.tsx";
import { RailNoticeLine, type RailNotice } from "../RailActions.tsx";
import { PAIRED_WORDS } from "../setup/paired-device-words.ts";
import { PEOPLE_WORDS as W, shownDevice } from "./people-words.ts";

/** What the notice says: the device's own name first, then, on its own line, who made its code. */
const wordsOf = ({ name, by }: JoinedNotice) => {
  const device = shownDevice(name);
  return { device, end: device.endsWith("…") ? "" : ".", made: W.madeCode(by) };
};

/**
 * The notice and the question, for where each stands in the shell, and whether the question is open.
 * `tell`: says what came of Remove. `announce`: says the notice once, as it comes.
 */
export function useJoinedDevice(
  tell: (notice: RailNotice) => void,
  announce: (text: string) => void,
): { notice: ReactNode; question: ReactNode; asking: boolean } {
  const bridge = useBridge();
  const { deviceJoined: joined } = useClawtrateState();
  const [asked, setAsked] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState(false);
  const id = joined?.id;
  useEffect(() => {
    if (joined === undefined) return;
    const { device, end, made } = wordsOf(joined);
    announce(`${W.joinedAsYou} ${device}${end} ${made}`);
    // Once each, by its id: a name read again says nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (joined === undefined) return { notice: null, question: null, asking: false };

  const { device, end, made } = wordsOf(joined);
  const close = () => void bridge.send({ type: "dismissDeviceJoined", id: joined.id });
  const remove = async () => {
    if (removing) return;
    setRemoving(true);
    setFailed(false);
    const came = await bridge
      .invoke({ type: "removeDeviceJoined", id: joined.id })
      .catch(() => null);
    setRemoving(false);
    if (came?.kind !== "done") return setFailed(true);
    close();
    tell({ text: PAIRED_WORDS.removed(device), tone: "info" });
  };
  const notice = (
    <RailNoticeLine
      key={joined.id}
      quiet
      notice={{
        text: "",
        shown: (
          <>
            {W.joinedAsYou} <bdi className="joined-name">{device}</bdi>
            {end}
            <span className="joined-by">{made}</span>
          </>
        ),
        tone: "info",
        stays: true,
        action: {
          label: W.remove,
          keeps: true,
          onSelect: () => {
            setFailed(false);
            setAsked(joined.id);
          },
        },
      }}
      dismiss={close}
    />
  );
  // Gone with its notice: another window closed it, or the device was removed elsewhere.
  if (asked !== joined.id) return { notice, question: null, asking: false };
  const computer = inside(joined.computer) || W.thatComputer;
  const question = (
    <Dialog
      kind="confirm"
      labelledBy="joined-remove-title"
      describedBy="joined-remove-line"
      onClose={() => {
        if (!removing) setAsked(null);
      }}
      testId="joined-remove-confirm"
    >
      <div className="b-confirm">
        <h2 id="joined-remove-title" tabIndex={-1}>
          {PAIRED_WORDS.removeTitle(device)}
        </h2>
        <p id="joined-remove-line">{PAIRED_WORDS.removeLine(device, device, computer)}</p>
        {failed && (
          <p className="form-error" role="alert">
            {PHONE_SHEET_WORDS.removeFailed(device)}
          </p>
        )}
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-b-focus
            disabled={removing}
            onClick={() => setAsked(null)}
          >
            {PAIRED_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={removing || undefined}
            onClick={() => void remove()}
          >
            {removing ? PAIRED_WORDS.removing : failed ? W.tryAgain : PAIRED_WORDS.remove}
          </button>
        </div>
      </div>
    </Dialog>
  );
  return { notice, question, asking: true };
}
