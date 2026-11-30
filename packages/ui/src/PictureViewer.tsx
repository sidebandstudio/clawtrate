// A picture in the conversation, opened larger (F-117's first slice): a preview
// is a button, and Enter or a click opens the picture over the whole app. Escape,
// the Close button or the backdrop closes it; focus stays inside while it is
// open and goes back to the preview after. The view draws the same bytes the
// preview drew, with the same text alternative, and fetches nothing.

import { toBase64 } from "@clawtrate/core";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "./icons.tsx";

export function PictureViewer({
  url,
  alt,
  onClose,
}: {
  url: string;
  alt: string;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    // No key reaches the app's shortcuts behind the view while it is open.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      // Close is the one control: focus stays on it.
      event.preventDefault();
      close.current?.focus();
    }
  };
  return createPortal(
    <div
      className="picture-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      // A click on the picture keeps focus inside, so Escape still closes it.
      tabIndex={-1}
      data-testid="picture-viewer"
      onKeyDown={onKey}
    >
      {/* The backdrop is for a pointer; Close is the named way out. */}
      <div className="picture-viewer-scrim" aria-hidden="true" onClick={onClose} />
      <img src={url} alt={alt} />
      <button type="button" className="picture-viewer-close" ref={close} onClick={onClose}>
        <CloseIcon />
        <span>Close</span>
      </button>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

/** A drawn picture that opens larger: its name is its text alternative. */
export function OpenablePicture({
  url,
  alt,
  onError,
}: {
  url: string;
  alt: string;
  onError?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        className="picture-open"
        ref={button}
        aria-haspopup="dialog"
        title="Open larger"
        onClick={() => setOpen(true)}
      >
        <img src={url} alt={alt} onError={onError} />
      </button>
      {open && (
        <PictureViewer
          url={url}
          alt={alt}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}

/**
 * A picture attached in the composer and not yet sent (#1369): its thumbnail is a button that
 * opens the picture itself in the same view, read on this device from the file it was attached
 * from. Nothing is sent or read from the gateway, and the larger picture is let go when it closes.
 */
export function OpenableAttachment({
  name,
  mimeType,
  picture,
  children,
}: {
  name: string;
  mimeType: string;
  picture: File | null;
  /** The thumbnail. */
  children: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        className="picture-open"
        ref={button}
        aria-label={`Open ${name} larger`}
        aria-haspopup="dialog"
        onClick={() =>
          void picture?.arrayBuffer().then(
            (data) => setUrl(`data:${mimeType};base64,${toBase64(new Uint8Array(data))}`),
            // A file gone from the disk since it was attached opens nothing.
            () => {},
          )
        }
      >
        {children}
      </button>
      {url && (
        <PictureViewer
          url={url}
          alt={`Your picture: ${name}`}
          onClose={() => {
            setUrl(null);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}
