import { ASK_IMAGE_COUNT } from "@clawtrate/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { haptic } from "../../haptics.ts";
import { CloseIcon, PictureIcon } from "../../icons.tsx";
import { pastedFrom } from "../../pasted.ts";
import { fitReferences, UNREADABLE, type Reference } from "./picture.ts";
import { themePanel } from "../theme-panel.ts";
import { readMoving } from "../moving-read.ts";
import { checkReferenceCount, movingReference, unsupportedWith } from "./moving-reference.ts";
import type { ThemeDesignerHost } from "./host.ts";
import type { DesignerSession, DesignerState } from "./session.ts";

/** The visible Appearance pane accepts pictures anywhere, including over the gallery. */
export function useReferences(
  session: DesignerSession,
  studio: DesignerState,
  host: ThemeDesignerHost,
  recipient?: string,
  sharingIllustration = false,
) {
  const anchor = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, drag] = useState(false);
  const [failure, fail] = useState("");
  const [reading, setReading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState<{ mark: string; line: string }>();
  const photos = studio.references;
  const note = saved && host.hasWallpaper?.() && host.mark() === saved.mark ? saved.line : "";
  const busy = reading || studio.asking;
  const to = studio.sendingTo ?? recipient;
  const many = photos.length > 1;
  // A moving wallpaper is never sent: only pictures that would be count against a text-only model.
  const unsupported = unsupportedWith(photos, to);
  // Only moving wallpapers attached: nothing of them is shared.
  const local = photos.length > 0 && photos.every((photo) => photo.moving);

  function reveal() {
    requestAnimationFrame(() => {
      const form = anchor.current;
      if (!form) return;
      const bounds = form.getBoundingClientRect();
      if (bounds.top < 80 || bounds.bottom > innerHeight - 12)
        form.scrollIntoView({ block: "center", behavior: "instant" });
      form.querySelector("textarea")?.focus({ preventScroll: true });
    });
  }

  async function prepare(action: (active: () => boolean) => Promise<void>) {
    if (session.get().asking || pending.current) return;
    const job = new AbortController();
    pending.current = job;
    setReading(true);
    fail("");
    try {
      await action(
        () => !job.signal.aborted && session.get().references === photos && !session.get().asking,
      );
    } catch (error) {
      if (!job.signal.aborted) fail(error instanceof Error ? error.message : UNREADABLE);
    } finally {
      if (!job.signal.aborted) {
        pending.current = null;
        setReading(false);
        reveal();
      }
    }
  }

  function update(files: File[], remove?: number) {
    setSaved(undefined);
    return prepare(async (active) => {
      const kept = photos.filter((_, i) => i !== remove);
      // Past the four references, nothing is read: the limit comes before any decoding.
      checkReferenceCount(kept.length, files.length);
      // A moving file (#3353) is read as its loop, within its limits; every other is a picture.
      const moving: Reference[] = [];
      const stills: File[] = [];
      for (const file of files) {
        const read = await readMoving(file);
        if (read) moving.push(await movingReference(read));
        else stills.push(file);
      }
      const references = await fitReferences([...kept, ...moving], stills);
      if (!active()) return;
      session.attach(references);
      // A step for each batch of pictures taken in, one of several removed included; the last one
      // removed is none.
      if (references.length > 0) haptic("align");
    });
  }

  function install() {
    const url = photos.length === 1 && photos[0]?.wallpaper;
    if (!url || !themePanel.allowsChoice()) return;
    void prepare(async (active) => {
      const result = await host.wallpaper?.(url, active, photos[0]?.moving);
      if (!result) return;
      if ("refused" in result) return fail(result.refused);
      session.installed(result);
      haptic("confirm");
      setSaved({
        mark: host.mark(),
        line: result.session
          ? `Applied ${result.name} for this session. No image was sent.`
          : `Saved ${result.name} on this device. No image was sent.`,
      });
    });
  }

  useEffect(() => {
    fail("");
    setReading(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [photos, studio.fresh, studio.asking, recipient]);

  const acceptFiles = useEffectEvent(update);
  useEffect(() => {
    if (typeof window === "undefined") return;
    let leave: number | undefined;
    let inside = false;
    const visible = () =>
      !document.querySelector("dialog[open]") && !!anchor.current?.getClientRects().length;
    function reset() {
      clearTimeout(leave);
      inside = false;
      drag(false);
    }
    function over(event: DragEvent) {
      if (!visible() || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      clearTimeout(leave);
      inside = !pending.current && !session.get().asking;
      event.dataTransfer.dropEffect = inside ? "copy" : "none";
      drag(inside);
    }
    function out() {
      clearTimeout(leave);
      leave = window.setTimeout(reset, 90);
    }
    function escape(event: KeyboardEvent) {
      if (inside && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        reset();
      }
    }
    function accept(event: Event, files: File[]) {
      if (!files.length || !visible()) return;
      event.preventDefault();
      event.stopPropagation();
      void acceptFiles(files);
    }
    function drop(event: DragEvent) {
      reset();
      accept(event, Array.from(event.dataTransfer?.files ?? []));
    }
    function paste(event: ClipboardEvent) {
      // Text copied with a picture of it is the field's own to take.
      const field = event.target instanceof Element && event.target.closest("input, textarea");
      if (field && event.clipboardData && !pastedFrom(event.clipboardData).files.length) return;
      accept(
        event,
        Array.from(event.clipboardData?.files ?? []).filter((file) =>
          file.type.startsWith("image/"),
        ),
      );
    }
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    window.addEventListener("dragenter", over, options);
    window.addEventListener("dragover", over, options);
    window.addEventListener("dragleave", out, options);
    window.addEventListener("dragend", reset, options);
    window.addEventListener("blur", reset, { signal: events.signal });
    window.addEventListener("keydown", escape, options);
    window.addEventListener("drop", drop, options);
    window.addEventListener("paste", paste, options);
    return () => {
      clearTimeout(leave);
      events.abort();
    };
  }, [session]);

  const previews = (
    <>
      {dragging &&
        createPortal(
          <div role="status" className="td-drop">
            <div>
              <PictureIcon />
              <strong>Drop a picture or a short video</strong>
            </div>
          </div>,
          document.body,
        )}
      <input
        hidden
        aria-hidden="true"
        ref={picker}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm"
        disabled={busy}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) void update(files);
        }}
      />
      {photos.length > 0 && (
        <div className={many ? "td-reference td-many" : "td-reference"}>
          <div className="td-stack">
            {photos.map((photo, i) => (
              <div key={i}>
                <img
                  alt={many ? "Reference " + (i + 1) : "Attached reference"}
                  src={"data:image/png;base64," + photo.preview}
                />
                {many && <span>{i + 1}</span>}
                <button
                  type="button"
                  className="td-link"
                  aria-label={many ? "Remove image " + (i + 1) : "Remove image"}
                  disabled={busy}
                  onClick={() => void update([], i)}
                >
                  <CloseIcon />
                </button>
              </div>
            ))}
          </div>
          <div className="td-reference-copy">
            <strong>
              {many
                ? photos.length + " references"
                : to && !local
                  ? "Match colors"
                  : "Wallpaper preview"}
            </strong>
            {to && !local ? (
              <span role="status">
                {studio.sendingTo ? "Sharing " : "Sending shares "}
                {many ? "previews" : "a preview"} with the model {to} uses.
              </span>
            ) : (
              <span>
                {many
                  ? "Keep one picture to set a local wallpaper."
                  : local
                    ? // Studio's models take PNG or JPEG: a moving one is only a local wallpaper.
                      "Videos and animated pictures stay on this device."
                    : "Your picture stays on this device."}
              </span>
            )}
          </div>
          {!many && host.wallpaper && photos[0]?.wallpaper && (
            <button
              type="button"
              disabled={busy}
              className="td-link td-wallpaper"
              title="Save a copy of the current theme with this wallpaper. Nothing is sent."
              onClick={install}
            >
              Set wallpaper locally
            </button>
          )}
        </div>
      )}
      {!photos.length && !busy && note && (
        <p className="td-photo-notice" role="status">
          {note}
        </p>
      )}
      {!photos.length &&
        !busy &&
        !note &&
        to &&
        !sharingIllustration &&
        session.refining(host) &&
        host.hasWallpaper?.() && (
          <p className="td-photo-notice">
            Your wallpaper stays on this device. Attach an image to share a preview.
          </p>
        )}
      {reading && (
        <p className="td-photo-notice" role="status">
          Preparing preview…
        </p>
      )}
      {failure && (
        <p className="td-photo-notice td-error" role="alert">
          {failure}
        </p>
      )}
    </>
  );
  const add = (recipient || host.wallpaper) && photos.length < ASK_IMAGE_COUNT && (
    <button
      type="button"
      className="td-link td-attach"
      disabled={busy}
      aria-label={photos.length ? "Add another image" : "Attach image"}
      title="Add a picture or a short video"
      onClick={() => picker.current?.click()}
    >
      <PictureIcon />
      <span>{photos.length ? "Add image" : "Add reference"}</span>
    </button>
  );
  return { anchor, previews, add, reading, unsupported };
}
