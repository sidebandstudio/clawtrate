// On a person's message, every file comes before their words, in the order sent.
// A picture shows from this app's own copy while it holds one; otherwise the host
// reads it back from the gateway (`readSentPicture`, #469), once the picture is
// on screen. A caption keeps its place while it loads. A file row shows
// only when it truly can't be shown: this connection can't load it back, the
// gateway no longer keeps it, or the read failed, with Try again. A picture
// over 5 MB is drawn from a copy this device makes (`drawPieces`).
// A picture of a type not drawn, one over `MAX_REDUCED_PICTURE_BYTES`, or
// one whose bytes aren't the picture it is named as, is its name and size.
// A sent document opens in the Work pane.

import {
  isDrawnPictureSize,
  isReducedPictureSize,
  toBase64,
  type SentAttachment,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { BotFile } from "./BotFiles.tsx";
import { useBridge, useEngineMachine } from "./bridge.tsx";
import { messageFileDetail, messageFilePlaces } from "./same-name-files.ts";
import { FileIcon } from "./icons.tsx";
import { MessageBoundary } from "./MessageBoundary.tsx";
import type { OriginalPicture } from "./original-picture.ts";
import { OpenablePicture } from "./PictureViewer.tsx";
import { drawPieces, keptPicture, pictureSource } from "./reduced-picture.ts";
import { screenStamp } from "./stamp.ts";
import { sentDocument } from "./work/file-kind.ts";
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

/** The text a picture you sent is read out as. */
export const sentPictureAlt = (file: SentAttachment, place?: string) => {
  const base = `Your picture: ${file.fileName}`;
  return place ? `${base}, ${messageFileDetail(file.sizeBytes, place)}` : base;
};

/** One picture you sent, in each of its states. */
export function SentPictureView({
  file,
  place,
  shown,
  original,
  placeholder,
  on,
  onRetry,
  onDrawError,
}: {
  file: SentAttachment;
  place?: string | undefined;
  shown: SentPictureShown;
  /** What the picture shown is a smaller copy of. */
  original?: OriginalPicture | undefined;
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
          alt={sentPictureAlt(file, place)}
          name={file.fileName}
          original={original}
          onError={onDrawError}
        />
        {place && (
          <figcaption className="sent-picture-detail" aria-hidden="true">
            <span className="sent-file-name">{file.fileName}</span>
            <span className="sent-file-size">{messageFileDetail(file.sizeBytes, place)}</span>
          </figcaption>
        )}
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
        aria-label={`Loading your picture: ${file.fileName}${place ? `, ${place}` : ""}`}
      >
        <figcaption className="picture-note" aria-hidden="true">
          Loading the picture…
        </figcaption>
      </figure>
    );
  // Named as a picture, but its bytes aren't one, or it's larger than drawn: a file, by its name and size.
  if (shown.status === "not-a-picture") return <SentFile file={file} place={place} />;
  return (
    <p className="sent-file" data-testid="sent-picture" data-state={shown.status}>
      <FileIcon aria-hidden="true" />
      <span className="sent-file-name">{file.fileName}</span>
      <span className="sent-file-size">{messageFileDetail(file.sizeBytes, place)}</span>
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
  place,
  file,
}: {
  taskKey: string;
  messageKey: string | null;
  index: number;
  place: string | undefined;
  file: SentAttachment;
}) {
  const bridge = useBridge();
  const on = useEngineMachine();
  const [shown, setShown] = useState<SentPictureShown>(
    messageKey ? { status: "loading" } : { status: "cannot-load" },
  );
  const [attempt, setAttempt] = useState(0);
  // Read only once the placeholder is on screen: a message scrolled past asks for nothing.
  const [onScreen, setOnScreen] = useState(false);
  const placeholder = useRef<HTMLElement>(null);
  // Where this conversation was drawn: a read back goes only to that gateway.
  const drawnOn = useRef<ReturnType<typeof pictureSource> | null>(null);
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
    drawnOn.current ??= pictureSource(bridge.getState());
    const keptKey = drawnOn.current.key(taskKey, messageKey, index);
    const reduced = file.sizeBytes !== null && isReducedPictureSize(file.sizeBytes);
    const known = reduced ? keptPicture(keptKey) : undefined;
    if (known !== undefined) {
      set({ status: "shown", url: known });
      return () => {
        current = false;
      };
    }
    // Each piece of a picture read a piece at a time goes to where the first was read.
    let readOn: Awaited<ReturnType<typeof screenStamp>> | undefined;
    screenStamp(bridge, drawnOn.current.stamp)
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
  }, [bridge, taskKey, messageKey, index, onScreen, attempt, file.sizeBytes]);

  const from = drawnOn.current?.stamp;
  const reduced = file.sizeBytes !== null && isReducedPictureSize(file.sizeBytes);
  return (
    <SentPictureView
      file={file}
      place={place}
      shown={shown}
      original={
        from && messageKey && reduced
          ? {
              ...{ taskKey, fileId: file.fileId ?? null, name: file.fileName, shown: from },
              read: (stamp, offset) =>
                bridge.invoke({
                  type: "readSentPicture",
                  key: taskKey,
                  messageKey,
                  index,
                  offset,
                  stamp,
                }),
            }
          : undefined
      }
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
function SentFile({ file, place }: { file: SentAttachment; place: string | undefined }) {
  return (
    <p className="sent-file" data-testid="sent-file">
      <FileIcon aria-hidden="true" />
      <span className="sent-file-name">{file.fileName}</span>
      <span className="sent-file-size">{messageFileDetail(file.sizeBytes, place)}</span>
    </p>
  );
}

/**
 * Every file of your message, in the order sent, above your words. `messageKey` names your
 * message: the outgoing message's id, or the key history stored the row under; null when there is
 * none to ask for.
 */
export function SentFiles({
  taskKey,
  messageKey,
  files,
  sentAt = null,
  children,
}: {
  taskKey: string;
  messageKey: string | null;
  files: readonly SentAttachment[];
  sentAt?: number | null;
  /** The person's words, when the message has them. */
  children?: ReactNode;
}) {
  const places = messageFilePlaces(files);
  return (
    <>
      {files.length > 0 && (
        // A new message's pictures start over rather than keep another message's states.
        <div key={messageKey} className="sent-files" data-testid="sent-files">
          {files.map((file, index) => {
            const document = sentDocument(file, messageKey);
            return (
              <MessageBoundary key={index} shows={file}>
                {isDrawnPictureSize(file.mimeType, file.sizeBytes) ? (
                  <SentPicture
                    taskKey={taskKey}
                    messageKey={messageKey}
                    index={index}
                    file={file}
                    place={places[index]}
                  />
                ) : document ? (
                  <BotFile
                    taskKey={taskKey}
                    openTask={taskKey}
                    file={document}
                    sender={null}
                    sentAt={sentAt}
                    sent={{ place: places[index] }}
                  />
                ) : (
                  <SentFile file={file} place={places[index]} />
                )}
              </MessageBoundary>
            );
          })}
        </div>
      )}
      {children}
    </>
  );
}
