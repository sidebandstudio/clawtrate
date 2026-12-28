import {
  APP_ICONS,
  APP_NAME_MAX_CHARS,
  APP_TINTS,
  AVATAR_COLORS,
  type AppSummary,
} from "@clawtrate/core";
import { useState } from "react";
import { COLOR_WORDS } from "../bots/avatar-words.ts";
import { onRadioKeys } from "../bots/AvatarPicker.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { CloseIcon } from "../icons.tsx";
import { AppGlyph, AppTile } from "./AppTile.tsx";
import { APP_WORDS } from "./words.ts";

/** An app's name and picture, saved together. */
export function AppLookSheet({
  app,
  onSave,
  onClose,
}: {
  app: AppSummary;
  onSave: (look: Partial<Pick<AppSummary, "name" | "icon" | "tint">>) => Promise<unknown>;
  onClose: () => void;
}) {
  const [original] = useState(app);
  const [name, setName] = useState(app.name);
  const [icon, setIcon] = useState(app.icon);
  const [tint, setTint] = useState(app.tint);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const save = async () => {
    if (saving || name.trim() === "") return;
    setSaving(true);
    setRefused(null);
    try {
      const changes = {
        ...(name.trim() !== original.name && { name: name.trim() }),
        ...(icon !== original.icon && { icon }),
        ...(tint !== original.tint && { tint }),
      };
      if (Object.keys(changes).length) await onSave(changes);
      onClose();
    } catch (failure) {
      setSaving(false);
      setRefused(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <Dialog
      kind="create"
      labelledBy="a-look-title"
      onClose={() => {
        if (!saving) onClose();
      }}
      testId="app-look"
    >
      <form
        className="b-sheet a-look"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <header className="b-head">
          <h2 id="a-look-title" tabIndex={-1}>
            {APP_WORDS.rename}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            disabled={saving}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          <div className="a-look-name">
            <AppTile icon={icon} tint={tint} />
            <input
              className="input"
              data-b-focus=""
              aria-label="Name"
              value={name}
              maxLength={APP_NAME_MAX_CHARS}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <p className="b-label" id="a-look-colour">
            Colour
          </p>
          <div
            className="b-colors"
            role="radiogroup"
            aria-labelledby="a-look-colour"
            onKeyDown={onRadioKeys(APP_TINTS, tint, setTint)}
          >
            {APP_TINTS.map((each) => (
              <button
                key={each}
                type="button"
                className="b-color"
                role="radio"
                aria-checked={each === tint}
                tabIndex={each === tint ? 0 : -1}
                aria-label={COLOR_WORDS[each]}
                style={{ ["--swatch" as string]: AVATAR_COLORS[each] }}
                onClick={() => setTint(each)}
              />
            ))}
          </div>
          <p className="b-label" id="a-look-icon">
            Icon
          </p>
          <div
            className="a-look-icons"
            role="radiogroup"
            aria-labelledby="a-look-icon"
            onKeyDown={onRadioKeys(APP_ICONS, icon, setIcon)}
          >
            {APP_ICONS.map((each) => (
              <button
                key={each}
                type="button"
                className="b-shape"
                role="radio"
                aria-checked={each === icon}
                tabIndex={each === icon ? 0 : -1}
                aria-label={each}
                title={each}
                onClick={() => setIcon(each)}
              >
                <AppGlyph icon={each} />
              </button>
            ))}
          </div>
          {refused && (
            <p className="form-error" role="alert">
              {refused}
            </p>
          )}
        </div>
        <footer className="b-foot">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={saving || name.trim() === ""}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
