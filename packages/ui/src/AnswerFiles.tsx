// Under an answer, the files the person gave the bot that its run read (#3867), as the engine
// recorded them. Those still there as they were read come first, each a button that opens it on the
// bot's Knowledge page: three at first and the rest on a press. Those removed since share a sentence,
// and so do those changed. The engine is asked how they stand only while the line is on screen;
// until it says, nothing is claimed of them and nothing is offered.
import type { ReferenceRead, ReferenceNow } from "@clawtrate/core";
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { requestBotSettings } from "./bots/settings-request.ts";
import { useBridge } from "./bridge.tsx";
import {
  checkFilesRead,
  FILES_READ_SHOWN,
  FILES_READ_WORDS,
  filesChanged,
  filesReadLine,
  onFilesChanged,
  type Known,
} from "./files-read.ts";
import { FileIcon } from "./icons.tsx";

const never = () => () => {};

export function AnswerFiles({ botId, files }: { botId: string; files: readonly ReferenceRead[] }) {
  const bridge = useBridge();
  const row = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const element = row.current;
    if (!element || typeof IntersectionObserver === "undefined") return setOnScreen(true);
    const observer = new IntersectionObserver((entries) =>
      setOnScreen(entries.at(-1)!.isIntersecting),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // What may have changed them: a new connection, one of the bot's tasks starting or ending work,
  // and the Knowledge page. The line asks again after each while it is on screen. A short run may
  // start and end between two looks at the state, so a task's last message counts too.
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = [bridge.subscribe(listener), onFilesChanged(listener)];
      return () => stops.forEach((stop) => stop());
    },
    [bridge],
  );
  const when = useSyncExternalStore(onScreen ? subscribe : never, () => {
    const { connection, tasksByBot } = bridge.getState();
    if (connection.status !== "connected") return "";
    const work = (tasksByBot[botId] ?? []).map(
      (task) => `${task.key}:${task.status}:${task.updatedAt ?? ""}`,
    );
    return [connection.connectedAt, filesChanged(), ...work].join("\n");
  });

  const names = files.map((file) => file.name).join("\n");
  const [known, setKnown] = useState<Known | null>(null);
  useEffect(() => {
    if (!onScreen) return;
    let live = true;
    const asked = names.split("\n");
    const answered = (now: readonly ReferenceNow[] | null) => {
      if (!live) return;
      setKnown((was) =>
        now === null
          ? (was ?? new Map())
          : new Map(asked.map((name) => [name, now.find((each) => each.name === name) ?? null])),
      );
    };
    // With no connection, or an answer that never came, what was known stays.
    if (when === "") answered(null);
    else checkFilesRead(bridge, botId, asked).then(answered, () => answered(null));
    return () => {
      live = false;
    };
  }, [bridge, botId, names, onScreen, when]);

  // The button that asked for the rest is gone, so the first of them takes the focus it had.
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!all) return;
    const first = row.current?.querySelectorAll<HTMLElement>(".answer-file")[FILES_READ_SHOWN];
    (first?.querySelector("button") ?? first)?.focus();
  }, [all]);

  const { there, removed, changed } = filesReadLine(files, known ?? new Map());
  const listed = all ? there : there.slice(0, FILES_READ_SHOWN);
  const more = there.length - listed.length;
  return (
    <div
      ref={row}
      className="answer-files"
      data-testid="answer-files"
      data-pending={known === null ? "" : undefined}
    >
      {listed.length > 0 && (
        <p className="cited-place">
          {`${FILES_READ_WORDS.read} `}
          {listed.map(({ name, state }, n) => (
            <Fragment key={name}>
              <span className="answer-file" tabIndex={-1}>
                {state === "here" ? (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    aria-label={FILES_READ_WORDS.open(name)}
                    title={FILES_READ_WORDS.open(name)}
                    onClick={() => requestBotSettings(botId, "knowledge", name)}
                  >
                    <FileIcon aria-hidden="true" />
                    <span>{name}</span>
                  </button>
                ) : (
                  name
                )}
                {/* A pause between names when read aloud. */}
                {n < listed.length - 1 && <span className="visually-hidden">,</span>}
              </span>{" "}
            </Fragment>
          ))}
          {more > 0 && (
            <button type="button" className="link-button" onClick={() => setAll(true)}>
              {FILES_READ_WORDS.more(more)}
            </button>
          )}
        </p>
      )}
      {removed.length > 0 && <p className="cited-place">{FILES_READ_WORDS.removed(removed)}</p>}
      {changed.length > 0 && <p className="cited-place">{FILES_READ_WORDS.changed(changed)}</p>}
    </div>
  );
}
