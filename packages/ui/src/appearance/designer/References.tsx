import { ASK_IMAGE_COUNT } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon, PictureIcon } from "../../icons.tsx";
import { fitReferences, UNREADABLE } from "./picture.ts";
import { NO_IMAGES, type DesignerSession, type DesignerState } from "./session.ts";

/** The visible Appearance pane accepts pictures anywhere, including over the gallery. */
export function useReferences(session: DesignerSession, studio: DesignerState, recipient?: string) {
  const anchor = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, drag] = useState(false);
  const [failure, fail] = useState("");
  const [reading, setReading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const photos = studio.references;
  const busy = reading || studio.asking;
  const to = studio.sendingTo ?? recipient;
  const many = photos.length > 1;
  const unsupported = photos.length > 0 && !to;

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

  async function update(files: File[], remove?: number) {
    if (session.get().asking || pending.current) return;
    if (!recipient && files.length) {
      fail(NO_IMAGES);
      reveal();
      return;
    }
    const job = new AbortController();
    pending.current = job;
    setReading(true);
    fail("");
    try {
      const references = await fitReferences(
        photos.filter((_, i) => i !== remove),
        files,
      );
      if (!job.signal.aborted && session.get().references === photos) session.attach(references);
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

  useEffect(() => {
    fail("");
    setReading(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [photos, studio.fresh, studio.asking, recipient]);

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
      void update(files);
    }
    function drop(event: DragEvent) {
      reset();
      accept(event, Array.from(event.dataTransfer?.files ?? []));
    }
    function paste(event: ClipboardEvent) {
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
  }, [session, photos, recipient]);

  const previews = (
    <>
      {dragging &&
        createPortal(
          <div role="status" className="td-drop">
            <div>
              <PictureIcon />
              <strong>Drop image references</strong>
              <span>Up to four PNGs or JPEGs · 12 MB each</span>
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
        accept="image/png,image/jpeg"
        disabled={busy || !recipient}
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
            <strong>{many ? photos.length + " references" : "Match colors"}</strong>
            {to && (
              <span role="status">
                {studio.sendingTo ? "Sharing " : "Sending shares "}
                {many ? "previews" : "a preview"} with the model {to} uses.
              </span>
            )}
          </div>
        </div>
      )}
      {reading && (
        <p className="td-photo-notice" role="status">
          Preparing preview…
        </p>
      )}
      {(failure || unsupported) && (
        <p className="td-photo-notice td-error" role="alert">
          {failure || NO_IMAGES}
        </p>
      )}
    </>
  );
  const add = recipient && photos.length < ASK_IMAGE_COUNT && (
    <button
      type="button"
      className="td-link td-attach"
      disabled={busy}
      aria-label={photos.length ? "Add another image" : "Attach image"}
      title="Drop, paste or select up to four PNG or JPEG references"
      onClick={() => picker.current?.click()}
    >
      <PictureIcon />
      <span>{photos.length ? "Add image" : "Add reference"}</span>
    </button>
  );
  return { anchor, previews, add, reading, unsupported };
}
