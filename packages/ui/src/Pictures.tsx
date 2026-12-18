// The pictures a bot handed over, under its turn (F-535). Each is read through
// the host when it is drawn (`readChatPicture`): the gateway issues a download for
// it, and only the bytes that come back are shown, as a data: address. Nothing
// else in the message, such as the address it names, is ever loaded.

import { isReducedPictureSize, toBase64, type ChatPicture } from "@clawtrate/core";
import { useEffect, useId, useState } from "react";
import { BotFiles } from "./BotFiles.tsx";
import { useBridge } from "./bridge.tsx";
import { ChevronIcon } from "./icons.tsx";
import { lookedAtWords } from "./picture-words.ts";
import { OpenablePicture } from "./PictureViewer.tsx";
import { drawPieces, keptPicture } from "./reduced-picture.ts";
import { screenStamp, shownStamp } from "./stamp.ts";
import { collectBytes } from "./work/content.ts";
import { noteRow, pictureFile } from "./work/reader-steps.ts";

type Shown =
  | { status: "loading" }
  | { status: "shown"; url: string }
  | { status: "failed"; message: string }
  /** Over 5 MB with more pixels than this device reduces: the file it is, by its name and size. */
  | { status: "file" };

/** The text a picture is read out as: what it was asked to show, when the gateway says. */
export function pictureAlt(picture: ChatPicture): string {
  return picture.prompt
    ? `Picture made from the description: ${picture.prompt}`
    : "A picture the bot handed over";
}

function Picture({
  taskKey,
  picture,
  thumbnail = false,
}: {
  taskKey: string;
  picture: ChatPicture;
  /** Drawn small, in the row under "Looked at …" (F-682). */
  thumbnail?: boolean;
}) {
  const bridge = useBridge();
  // The gateway this picture was drawn from: it is read only while the host still has that one.
  const [drawnOn] = useState(() => shownStamp(bridge.getState().connection));
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const rowId = `picture-${useId().replace(/[^\w-]/g, "")}`;
  // So "Show in chat" on the picture opened from Files finds it here.
  useEffect(() => {
    if (!thumbnail) noteRow(pictureFile(picture), rowId);
  }, [picture, rowId, thumbnail]);
  useEffect(() => {
    let current = true;
    const fail = (message: string) => current && setShown({ status: "failed", message });
    // A copy this device already made of a picture over 5 MB: nothing is read or decoded again.
    const keptKey = `bot\u0000${taskKey}\u0000${picture.artifactId}`;
    const reduced = picture.sizeBytes !== null && isReducedPictureSize(picture.sizeBytes);
    const known = reduced ? keptPicture(keptKey) : undefined;
    if (known !== undefined) {
      setShown({ status: "shown", url: known });
      return () => {
        current = false;
      };
    }
    const ask = (stamp: Awaited<ReturnType<typeof screenStamp>>, offset?: number) =>
      bridge.invoke({
        type: "readChatPicture",
        key: taskKey,
        artifactId: picture.artifactId,
        stamp,
        ...(offset === undefined ? {} : { offset }),
      });
    let readOn: Awaited<ReturnType<typeof screenStamp>>;
    screenStamp(bridge, drawnOn)
      .then((stamp) => {
        readOn = stamp;
        return ask(stamp);
      })
      .then(
        async (read) => {
          // Over 5 MB: drawn from a copy this device makes, read a piece at a time.
          if (read.status === "piece") {
            const drawn = await drawPieces(
              keptKey,
              read,
              (offset) => ask(readOn, offset),
              () => current,
            );
            if (drawn.status === "failed") return fail(drawn.message);
            return current && setShown(drawn.status === "shown" ? drawn : { status: "file" });
          }
          if (read.status !== "content") return fail(read.message);
          const data = await collectBytes(bridge, read.transfer, read.bytes);
          if (!(data instanceof Uint8Array)) return fail(data.message);
          if (current)
            setShown({ status: "shown", url: `data:${read.mimeType};base64,${toBase64(data)}` });
        },
        (error: unknown) => fail(error instanceof Error ? error.message : String(error)),
      );
    return () => {
      current = false;
    };
  }, [bridge, drawnOn, taskKey, picture.artifactId, picture.sizeBytes, attempt]);

  // Not drawn here: the file it is, a row that saves or opens it as any file the bot handed over.
  if (shown.status === "file")
    return (
      <BotFiles
        taskKey={taskKey}
        files={[
          {
            artifactId: picture.artifactId,
            name: picture.alt ?? "picture",
            mimeType: picture.mimeType,
            sizeBytes: picture.sizeBytes,
            ...(picture.sentAt === undefined ? {} : { sentAt: picture.sentAt }),
            ...(picture.messageId === undefined ? {} : { messageId: picture.messageId }),
          },
        ]}
        sentAt={picture.sentAt ?? null}
      />
    );
  // The gateway's own size keeps the place while the picture loads, so the transcript doesn't jump.
  const ratio =
    picture.width && picture.height ? `${picture.width} / ${picture.height}` : undefined;
  return (
    <figure
      id={rowId}
      className={thumbnail ? "picture picture-thumb" : "picture"}
      data-testid="picture"
      data-state={shown.status}
      // A thumbnail is a box of one size with the picture fitted inside it.
      style={
        thumbnail
          ? undefined
          : { aspectRatio: ratio, maxWidth: picture.width ? `${picture.width}px` : undefined }
      }
    >
      {shown.status === "shown" ? (
        <OpenablePicture
          url={shown.url}
          alt={pictureAlt(picture)}
          withMore={!thumbnail}
          onError={() =>
            setShown({ status: "failed", message: "This device couldn't draw the picture." })
          }
        />
      ) : shown.status === "loading" ? (
        <figcaption className="picture-note" role="status">
          Loading the picture…
        </figcaption>
      ) : (
        <figcaption className="picture-note" role="alert">
          <span>Couldn't show the picture. {shown.message}</span>
          <button
            type="button"
            className="button"
            onClick={() => {
              setShown({ status: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </figcaption>
      )}
    </figure>
  );
}

/**
 * The pictures a bot only looked at while it worked (F-682, `lookedAt`, read from the gateway's
 * label): one quiet line under the reply that opens to them, small, in a row that wraps. Closed
 * whenever the chat is drawn again: nothing about it is kept. They are read only once opened.
 */
function LookedAt({ taskKey, pictures }: { taskKey: string; pictures: ChatPicture[] }) {
  const [open, setOpen] = useState(false);
  const words = lookedAtWords(pictures.length);
  return (
    <details
      className="run-line looked-at"
      data-testid="looked-at"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line" aria-label={words}>
        <span className="run-count">{words}</span>
        <ChevronIcon className="chevron" />
      </summary>
      {open && (
        <div className="pictures looked-at-pictures">
          {pictures.map((picture, index) => (
            <Picture
              key={`${picture.artifactId}:${index}`}
              taskKey={taskKey}
              picture={picture}
              thumbnail
            />
          ))}
        </div>
      )}
    </details>
  );
}

/**
 * Pictures of a bot's turn, in the order its messages gave them: those it made or sent full size,
 * then, under them, the line of those it only looked at.
 */
export function Pictures({ taskKey, pictures }: { taskKey: string; pictures: ChatPicture[] }) {
  if (pictures.length === 0) return null;
  const shown = pictures.filter((picture) => !picture.lookedAt);
  const looked = pictures.filter((picture) => picture.lookedAt);
  return (
    <>
      {shown.length > 0 && (
        <div className="pictures">
          {shown.map((picture, index) => (
            <Picture key={`${picture.artifactId}:${index}`} taskKey={taskKey} picture={picture} />
          ))}
        </div>
      )}
      {looked.length > 0 && <LookedAt taskKey={taskKey} pictures={looked} />}
    </>
  );
}
