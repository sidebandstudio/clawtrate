// The files that go with a waiting message, under its words: two lines of them at most, then how
// many more there are. Edit brings every one back to the message box.
import type { OutgoingMessage } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState } from "react";
import { messageFileDetail, messageFilePlaces } from "./same-name-files.ts";
import { FileIcon } from "./icons.tsx";
import { nameParts } from "./work/files-format.ts";

const LINES = 2;

/**
 * How many files stand in two lines `room` wide: all of them, or as many as leave room for the
 * count of the rest (`more` wide) behind them. Each is as wide as `widths` says and `gap` from the
 * next, and never wider than a line.
 */
export function filesThatFit(
  widths: readonly number[],
  { more, gap, room }: { more: number; gap: number; room: number },
): number {
  const lines = (all: readonly number[]) => {
    let count = 1;
    let used = 0;
    for (const each of all) {
      const width = Math.min(each, room);
      if (used > 0 && used + gap + width > room) {
        count += 1;
        used = width;
      } else used += (used > 0 ? gap : 0) + width;
    }
    return count;
  };
  if (lines(widths) <= LINES) return widths.length;
  let shown = widths.length - 1;
  while (shown > 1 && lines([...widths.slice(0, shown), more]) > LINES) shown -= 1;
  return shown;
}

export function ShelfFiles({ files }: { files: OutgoingMessage["attachments"] }) {
  const list = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(files.length);
  const places = messageFilePlaces(files);
  const rest = files.length - shown;
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const fit = () => {
      const each = [...element.children] as HTMLElement[];
      const count = each.pop()!;
      const hidden = each.map((file) => file.hidden);
      for (const file of each) file.hidden = false;
      const wide = (of: HTMLElement) => of.getBoundingClientRect().width;
      const widths = each.map(wide);
      each.forEach((file, at) => (file.hidden = hidden[at]!));
      const { columnGap, paddingLeft, paddingRight } = getComputedStyle(element);
      const room = wide(element) - parseFloat(paddingLeft) - parseFloat(paddingRight);
      setShown(filesThatFit(widths, { more: wide(count), gap: parseFloat(columnGap), room }));
    };
    fit();
    const size = new ResizeObserver(fit);
    size.observe(element);
    return () => size.disconnect();
  }, [files]);
  return (
    <span ref={list} className="shelf-files" data-testid="shelf-files">
      {files.map((file, index) => {
        const { start, end } = nameParts(file.fileName);
        return (
          <span key={index} className="shelf-file" hidden={index >= shown}>
            <FileIcon aria-hidden="true" />
            {/* Cut in two for the eye alone: read out, a name is whole. */}
            {end && <span className="visually-hidden">{file.fileName}</span>}
            <span
              className="shelf-file-name"
              title={file.fileName}
              aria-hidden={end ? "true" : undefined}
            >
              <span>{start}</span>
              {end && <span>{end}</span>}
            </span>{" "}
            <span>{messageFileDetail(file.sizeBytes, places[index])}</span>{" "}
          </span>
        );
      })}
      {/* Measured while it isn't needed, so it is there and unseen. */}
      <span className="shelf-files-more" data-unseen={rest === 0 ? "" : undefined}>
        {rest === 0 ? files.length : rest} more
      </span>
    </span>
  );
}
