// Edit picture (bots.md section 8): the Work pane's picture opens the same
// picker New bot has. Save sends the picture, with the one the dialog opened on,
// to the gateway's bots plugin, or without it to the gateway's settings as read
// when the dialog opened (`bot-picture.ts`), and closes once the gateway's bot
// list shows it. The pane owns the dialog: it opens it for one bot, and closes it
// when that bot, the connection or admin access goes.

import { PICTURE_REFUSED, pictureDigest, type Bot, type GatewayStamp } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import {
  AvatarPicker,
  PicturePreview,
  draftOf,
  pictureFor,
  type PictureDraft,
} from "./AvatarPicker.tsx";
import { Dialog } from "./Dialog.tsx";
import { atStart } from "../format.ts";

/** What the foot says when a save did not land. Fixed words: the gateway's own stay in its log. */
export const PICTURE_NOT_SAVED = "Couldn't save the picture. Your changes are still here.";
export const PICTURE_NOT_CONFIRMED = "The gateway hasn't confirmed this picture yet.";

const REFUSED: readonly string[] = Object.values(PICTURE_REFUSED);

/** Refusals that pressing again would only meet again: Save stays off until the choice changes. */
const REPEATS: ReadonlySet<string> = new Set([
  PICTURE_REFUSED.authority,
  PICTURE_REFUSED.bot,
  PICTURE_REFUSED.missing,
  PICTURE_REFUSED.unavailable,
  PICTURE_REFUSED["uploads-disabled"],
  PICTURE_REFUSED["picture-elsewhere"],
]);

/**
 * The foot's words for a save that failed: a refusal in the host's own `PICTURE_REFUSED` as it is.
 * In the desktop app the host's error arrives after Electron's own words ("Error invoking remote
 * method 'clawtrate:command': PictureSaveRefused: …"), so the refusal is what ends the message
 * after the host's own error name; any other text that happens to end in a sentence is not one.
 */
export function pictureProblem(error: unknown): string {
  const said = error instanceof Error ? error.message : "";
  const refusal = REFUSED.find(
    (words) => said === words || said.endsWith(`PictureSaveRefused: ${words}`),
  );
  if (refusal) return refusal;
  return /needs admin access\.$/.test(said) ? PICTURE_REFUSED.authority : PICTURE_NOT_SAVED;
}

const same = (a: PictureDraft, b: PictureDraft) =>
  a.upload === b.upload &&
  (a.upload !== null || JSON.stringify(a.choice) === JSON.stringify(b.choice));

export function EditPicture({
  bot,
  stamp,
  canSave,
  on,
  onClose,
  onSaved,
}: {
  bot: Bot;
  /** Where the pane is read now (`GatewayStamp`): nothing is written anywhere else. */
  stamp: GatewayStamp;
  /** Admin access on a live connection: what saving needs. */
  canSave: boolean;
  /** On the engine, the machine the bot lives on. */
  on?: string | undefined;
  onClose: () => void;
  /** Told once the gateway's list shows the picture, after the dialog has gone. */
  onSaved: () => void;
}) {
  const bridge = useBridge();
  const [initial] = useState(() => draftOf(bot));
  // The picture the dialog opened on: the save is refused if the gateway has another by then.
  const [shown] = useState(() => bot.avatarUrl);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The choice a refusal that will come again was met on: Save is off until the choice changes.
  const [stuckOn, setStuckOn] = useState<PictureDraft | null>(null);
  const stuck = stuckOn !== null && same(draft, stuckOn);
  const choose = (next: PictureDraft) => {
    setDraft(next);
    if (stuckOn !== null && !same(next, stuckOn)) {
      setStuckOn(null);
      setProblem(null);
      // What refused it may have changed since: the next press writes under a fresh read.
      readSettings();
    }
  };
  const previewRef = useRef<HTMLSpanElement>(null);
  // Whether this opening still stands: not once it is closed or replaced, and not without access.
  // Layout effects, so the guard changes as the dialog is committed, before a save can resume.
  const live = useRef(true);
  const allowed = useRef(canSave);
  // The gateway's identity as the pane has it now, sent with the picture for the host to check.
  const gateway = useRef(stamp.gatewayId);
  useLayoutEffect(() => {
    gateway.current = stamp.gatewayId;
  }, [stamp.gatewayId]);
  // The host's target as the dialog opened: a Connect, Disconnect or switch since refuses the save.
  const [target] = useState(stamp.target);
  useLayoutEffect(() => {
    allowed.current = canSave;
  }, [canSave]);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const stands = () => live.current && allowed.current;
  // The settings a save writes under where the gateway has no bots plugin: read as the dialog
  // opens, and again after a refusal; null where the plugin saves or the read failed.
  const reading = useRef<Promise<string | null>>(Promise.resolve(null));
  const readSettings = () => {
    reading.current = canSave
      ? bridge
          .invoke({
            type: "readBotPicture",
            botId: bot.id,
            stamp: { gatewayId: gateway.current, target },
          })
          .then(
            ({ read }) => read,
            () => null,
          )
      : Promise.resolve(null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the dialog opens
  useEffect(readSettings, []);
  const unchanged = same(draft, initial);
  const save = async () => {
    if (saving || busy || unchanged || stuck || !canSave) return;
    setSaving(true);
    setProblem(null);
    const tried = draft;
    try {
      const avatar = await pictureFor(draft, previewRef.current?.querySelector("svg"));
      if (!stands()) return;
      if (!avatar) throw new Error("not drawn");
      const read = await reading.current;
      if (!stands()) return;
      const { confirmed } = await bridge.invoke({
        type: "setBotPicture",
        botId: bot.id,
        avatar,
        expected: pictureDigest(shown),
        stamp: { gatewayId: gateway.current, target },
        read,
      });
      if (!stands()) return;
      if (!confirmed) {
        setProblem(
          on === undefined
            ? PICTURE_NOT_CONFIRMED
            : `${atStart(on)} hasn't confirmed this picture yet.`,
        );
        setSaving(false);
        return;
      }
      onSaved();
      onClose();
    } catch (error) {
      if (!stands()) return;
      const words = pictureProblem(error);
      setProblem(words);
      setSaving(false);
      if (REPEATS.has(words)) setStuckOn(tried);
      else readSettings();
    }
  };
  return (
    <Dialog kind="picture" labelledBy="picture-title" onClose={onClose} testId="edit-picture">
      <div className="b-sheet">
        <header className="b-head">
          <h2 id="picture-title" tabIndex={-1}>
            {bot.name}'s picture
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          <PicturePreview
            draft={draft}
            label={`${bot.name}'s new picture`}
            previewRef={previewRef}
          />
          <AvatarPicker draft={draft} onChange={choose} onBusy={setBusy} frozen={saving} />
        </div>
        <footer className="b-foot">
          {problem && (
            <p className="b-field-error" role="alert" style={{ textAlign: "center", margin: 0 }}>
              {problem}
            </p>
          )}
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={saving || busy || unchanged || stuck || !canSave}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}
