// On a person's message, pictures come before their words and named files
// after them, each in the order sent. Without words, keep the original order.
// A picture shows from this app's own copy while it holds one; otherwise the host
// reads it back from the gateway (`readSentPicture`, #469), once the picture is
// on screen. While it loads, a quiet placeholder keeps its place. A line shows
// only when it truly can't be shown: this connection can't load it back, the
// gateway no longer keeps it, or the read failed, with Try again. A picture
// over 5 MB is drawn from a copy this device makes (`drawPieces`). Any other
// file, a picture of a type not drawn, one over `MAX_REDUCED_PICTURE_BYTES`, or
// one whose bytes aren't the picture it is named as, is its name and size.

import {
  isDrawnPictureSize,
  isReducedPictureSize,
  toBase64,
  type SentAttachment,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useBridge, useEngineMachine } from "./bridge.tsx";
import { size } from "./Composer.tsx";
import { FileIcon } from "./icons.tsx";
import { OpenablePicture } from "./PictureViewer.tsx";
import { drawPieces, keptPicture } from "./reduced-picture.ts";
import { screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { collectBytes } from "./work/content.ts";
import { atStart } from "./format.ts";

export type SentPictureShown =
  | { status: "loading" }
  | { status: "shown"; url: string }
  | { status: "not-a-picture" }
  | { status: "cannot-load" }
  | { status: "gone" }
  | { status: "failed" };

/** The one line a picture that isn't shown carries, by why. */
export const SENT_PICTURE_LINES = {
  "cannot-load": "This connection can't load the picture back from the gateway.",
  gone: "The gateway no longer keeps this picture.",
  failed: "The picture didn't load.",
} as const;

const sizeOf = (file: SentAttachment) => (file.sizeBytes === null ? "" : size(file.sizeBytes));

/** The text a picture you sent is read out as. */
export const sentPictureAlt = (file: SentAttachment) => `Your picture: ${file.fileName}`;

/** One picture you sent, in each of its states. */
export function SentPictureView({
  file,
  shown,
  placeholder,
  on,
  onRetry,
  onDrawError,
}: {
  file: SentAttachment;
  shown: SentPictureShown;
  /** On the engine, the machine the picture was sent to. */
  on?: string | undefined;
  /** The loading placeholder: what is watched to start the read once it is on screen. */
  placeholder?: Ref<HTMLElement>;
  onRetry: () => void;
  onDrawError: () => void;
}) {
  if (shown.status === "shown")
    return (
      <figure className="picture sent-picture" data-testid="sent-picture" data-state="shown">
        <OpenablePicture
          url={shown.url}
          alt={sentPictureAlt(file)}
          name={file.fileName}
          onError={onDrawError}
        />
      </figure>
    );
  if (shown.status === "loading")
    return (
      <figure
        ref={placeholder}
        className="picture sent-picture sent-picture-loading"
        data-testid="sent-picture"
        data-state="loading"
        aria-busy="true"
      >
        <span className="visually-hidden">{`Loading ${sentPictureAlt(file)}`}</span>
      </figure>
    );
  // Named as a picture, but its bytes aren't one, or it's larger than drawn: a file, by its name and size.
  if (shown.status === "not-a-picture") return <SentFile file={file} />;
  return (
    <p className="sent-file" data-testid="sent-picture" data-state={shown.status}>
      <FileIcon aria-hidden="true" />
      <span className="sent-file-name">{file.fileName}</span>
      <span className="sent-file-size">{sizeOf(file)}</span>
      <span className="sent-file-note">
        {shown.status === "gone" && on !== undefined
          ? `${atStart(on)} no longer keeps this picture.`
          : SENT_PICTURE_LINES[shown.status]}
        {shown.status === "failed" && (
          <button type="button" className="button sent-file-retry" onClick={onRetry}>
            Try again
          </button>
        )}
      </span>
    </p>
  );
}

function SentPicture({
  taskKey,
  messageKey,
  index,
  file,
  shown,
  update,
}: {
  taskKey: string;
  messageKey: string | null;
  index: number;
  file: SentAttachment;
  shown: SentPictureShown;
  update: (index: number, shown: SentPictureShown) => void;
}) {
  const bridge = useBridge();
  const on = useEngineMachine();
  const setShown = useCallback((next: SentPictureShown) => update(index, next), [index, update]);
  const [attempt, setAttempt] = useState(0);
  // Read only once the placeholder is on screen: a message scrolled past asks for nothing.
  const [onScreen, setOnScreen] = useState(false);
  const placeholder = useRef<HTMLElement>(null);
  // Where this conversation was drawn: a read back goes only to that gateway.
  const drawnOn = useRef<ShownStamp | null>(null);
  useEffect(() => {
    if (onScreen || shown.status !== "loading") return;
    const element = placeholder.current;
    if (!element || typeof IntersectionObserver === "undefined") return setOnScreen(true);
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setOnScreen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [onScreen, shown.status]);
  useEffect(() => {
    if (!messageKey || !onScreen) return;
    let current = true;
    const set = (next: SentPictureShown) => current && setShown(next);
    // A copy this device already made of a picture over 5 MB: nothing is read or decoded again.
    const keptKey = `sent\u0000${taskKey}\u0000${messageKey}\u0000${index}`;
    const reduced = file.sizeBytes !== null && isReducedPictureSize(file.sizeBytes);
    const known = reduced ? keptPicture(keptKey) : undefined;
    if (known !== undefined) {
      set({ status: "shown", url: known });
      return () => {
        current = false;
      };
    }
    drawnOn.current ??= shownStamp(bridge.getState().connection);
    // Each piece of a picture read a piece at a time goes to where the first was read.
    let readOn: Awaited<ReturnType<typeof screenStamp>> | undefined;
    screenStamp(bridge, drawnOn.current)
      .then((stamp) => {
        readOn = stamp;
        return bridge.invoke({ type: "readSentPicture", key: taskKey, messageKey, index, stamp });
      })
      .then(
        async (read) => {
          if (read.status === "piece") {
            const drawn = await drawPieces(
              keptKey,
              read,
              (offset) =>
                bridge.invoke({
                  type: "readSentPicture",
                  key: taskKey,
                  messageKey,
                  index,
                  offset,
                  ...(readOn === undefined ? {} : { stamp: readOn }),
                }),
              () => current,
            );
            return set(drawn.status === "failed" ? { status: "failed" } : drawn);
          }
          if (read.status !== "content")
            return set(read.status === "failed" ? { status: "failed" } : { status: read.status });
          const data = await collectBytes(bridge, read.transfer, read.bytes);
          if (!(data instanceof Uint8Array)) return set({ status: "failed" });
          set({ status: "shown", url: `data:${read.mimeType};base64,${toBase64(data)}` });
        },
        () => set({ status: "failed" }),
      );
    return () => {
      current = false;
    };
  }, [bridge, taskKey, messageKey, index, onScreen, attempt, file.sizeBytes, setShown]);

  return (
    <SentPictureView
      file={file}
      shown={shown}
      placeholder={placeholder}
      on={on}
      onRetry={() => {
        setShown({ status: "loading" });
        setAttempt((n) => n + 1);
      }}
      onDrawError={() => setShown({ status: "failed" })}
    />
  );
}

/** A file you sent that isn't shown as a picture: its name and size. */
function SentFile({ file }: { file: SentAttachment }) {
  return (
    <p className="sent-file" data-testid="sent-file">
      <FileIcon aria-hidden="true" />
      <span className="sent-file-name">{file.fileName}</span>
      <span className="sent-file-size">{sizeOf(file)}</span>
    </p>
  );
}

type SentFilesProps = {
  taskKey: string;
  /** The outgoing id or the row's key in history. */
  messageKey: string | null;
  files: readonly SentAttachment[];
  /** The person's words, when there is a caption. */
  children?: ReactNode;
};

export function SentFiles(props: SentFilesProps) {
  if (!props.files.length) return props.children;
  return <Attachments key={props.messageKey} {...props} />;
}

/** Keep the original index for every read, even with files between pictures. */
function Attachments({ taskKey, messageKey, files, children }: SentFilesProps) {
  const [pictures, setPictures] = useState<Record<number, SentPictureShown>>({});
  const update = useCallback((index: number, shown: SentPictureShown) => {
    setPictures((before) => ({ ...before, [index]: shown }));
  }, []);
  const above: ReactNode[] = [];
  const below: ReactNode[] = [];
  files.forEach((file, index) => {
    if (!isDrawnPictureSize(file.mimeType, file.sizeBytes)) {
      below.push(<SentFile key={index} file={file} />);
      return;
    }
    const shown =
      pictures[index] ?? (messageKey ? { status: "loading" } : { status: "cannot-load" });
    // A placeholder and its retry keep the picture's place. A named file (even one
    // named as a picture) stays with the other files under the words.
    const group =
      children &&
      (shown.status === "loading" || shown.status === "shown" || shown.status === "failed")
        ? above
        : below;
    group.push(
      <SentPicture
        key={index}
        taskKey={taskKey}
        messageKey={messageKey}
        index={index}
        file={file}
        shown={shown}
        update={update}
      />,
    );
  });
  return (
    <>
      {above.length > 0 && (
        <div className="sent-files" data-testid="sent-files">
          {above}
        </div>
      )}
      {children}
      {below.length > 0 && (
        <div className="sent-files" data-testid="sent-files">
          {below}
        </div>
      )}
    </>
  );
}
