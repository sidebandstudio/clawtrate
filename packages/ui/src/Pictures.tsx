// The pictures a bot handed over, under its turn (F-535). Each is read through
// the host when it is drawn (`readChatPicture`): the gateway issues a download for
// it, and only the bytes that come back are shown, as a data: address. Nothing
// else in the message, such as the address it names, is ever loaded.

import { isReducedPictureSize, type ChatPicture } from "@clawtrate/core";
import { useEffect, useId, useState } from "react";
import { BotFiles } from "./BotFiles.tsx";
import { useBridge } from "./bridge.tsx";
import { readChatPicture } from "./chat-picture.ts";
import { ChevronIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { lookedAtWords } from "./picture-words.ts";
import { OpenablePicture } from "./PictureViewer.tsx";
import { keptPicture, pictureSource } from "./reduced-picture.ts";
import { noteRow, pictureFile } from "./work/reader-steps.ts";

type Shown =
  | { status: "loading" }
  | { status: "shown"; url: string }
  | { status: "failed"; message: string }
  /** Over 5 MB with more pixels than this device reduces: the file it is, by its name and size. */
  | { status: "file" };

const FAILED = "The picture didn't load.";

/** The text a picture is read out as: what it was asked to show, when the gateway says. */
export function pictureAlt(picture: ChatPicture): string {
  return picture.prompt
    ? `Picture made from the description: ${picture.prompt}`
    : "A picture the bot handed over";
}

function Picture({
  taskKey,
  openTask,
  picture,
  thumbnail = false,
}: {
  taskKey: string;
  openTask: string;
  picture: ChatPicture;
  /** Drawn small, in the row under "Looked at …" (F-682). */
  thumbnail?: boolean;
}) {
  const bridge = useBridge();
  // The gateway this picture was drawn from: it is read only while the host still has that one.
  const [drawnOn] = useState(() => pictureSource(bridge.getState()));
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
    const keptKey = drawnOn.key(taskKey, picture.artifactId);
    const reduced = picture.sizeBytes !== null && isReducedPictureSize(picture.sizeBytes);
    const known = reduced ? keptPicture(keptKey) : undefined;
    if (known !== undefined) {
      setShown({ status: "shown", url: known });
      return () => {
        current = false;
      };
    }
    const reading = readChatPicture(bridge, drawnOn, taskKey, picture.artifactId);
    reading.result.then(
      (drawn) => {
        if (current) setShown(drawn.status === "not-a-picture" ? { status: "file" } : drawn);
      },
      (error: unknown) => fail(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      current = false;
      reading.release();
    };
  }, [bridge, drawnOn, taskKey, picture.artifactId, picture.sizeBytes, attempt]);

  const { name } = pictureFile(picture);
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
  const reason = shown.status === "failed" && shown.message !== FAILED && shown.message;
  const reasonId = `${rowId}-reason`;
  return (
    <figure
      id={rowId}
      className={thumbnail ? "picture picture-thumb" : "picture"}
      data-testid="picture"
      data-state={shown.status}
      // Thumbnails have their own size. A failure fits the message and Try again.
      style={
        thumbnail || shown.status === "failed"
          ? undefined
          : { aspectRatio: ratio, maxWidth: picture.width ? `${picture.width}px` : undefined }
      }
    >
      {shown.status === "shown" ? (
        <OpenablePicture
          url={shown.url}
          alt={pictureAlt(picture)}
          name={picture.alt && name}
          original={
            picture.sizeBytes !== null && isReducedPictureSize(picture.sizeBytes)
              ? {
                  ...{ taskKey: openTask, fileId: picture.artifactId, name, shown: drawnOn.stamp },
                  read: (stamp, offset) =>
                    bridge.invoke({
                      type: "readChatPicture",
                      key: taskKey,
                      artifactId: picture.artifactId,
                      stamp,
                      offset,
                    }),
                }
              : undefined
          }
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
          <span>
            {FAILED}
            {reason && <InfoTip id={reasonId} about="this picture" describes={false} />}
          </span>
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
          {reason && <InfoCard id={reasonId}>{reason}</InfoCard>}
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
function LookedAt({
  taskKey,
  openTask,
  pictures,
}: {
  taskKey: string;
  openTask: string;
  pictures: ChatPicture[];
}) {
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
              openTask={openTask}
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
 * then, under them, the line of those it only looked at. `openTask` is the task the page has open,
 * where that isn't the bot's own: an answer in a team's chat.
 */
export function Pictures({
  taskKey,
  openTask = taskKey,
  pictures,
}: {
  taskKey: string;
  openTask?: string;
  pictures: ChatPicture[];
}) {
  if (pictures.length === 0) return null;
  const shown = pictures.filter((picture) => !picture.lookedAt);
  const looked = pictures.filter((picture) => picture.lookedAt);
  return (
    <>
      {shown.length > 0 && (
        <div className="pictures">
          {shown.map((picture, index) => (
            <Picture
              key={`${picture.artifactId}:${index}`}
              taskKey={taskKey}
              openTask={openTask}
              picture={picture}
            />
          ))}
        </div>
      )}
      {looked.length > 0 && <LookedAt taskKey={taskKey} openTask={openTask} pictures={looked} />}
    </>
  );
}
