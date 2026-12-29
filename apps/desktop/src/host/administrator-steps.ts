// A step that takes an administrator, run for a press on another computer with the password the
// person typed for it (`asAdministrator`). Each step is one of `@clawtrate/machines`, chosen by the
// host; a page gives the password and no more. It is given for that one run, whose only use for it is
// to write it to `sudo` there. The bytes made of it here are cleared once the run ends; the text they
// were made from is not.
import { provenMark } from "@clawtrate/engine/mark-proof";
import {
  asAdministrator,
  whoIsThere,
  type AdministratorStep,
  type KnownEngine,
  type KnownThere,
  type StepEnd,
  type Talks,
  type Transport,
} from "@clawtrate/machines";
import { randomUUID } from "node:crypto";

/**
 * Passwords one computer is given with none of them taken before it is given no more, and for how
 * long. One is enough where something else was asked for after it.
 */
export const WRONG_TRIES = 3;
export const WRONG_REST_MS = 5 * 60_000;

/**
 * `locked`: too many were wrong just now, or the last one was sent to a computer that then asked for
 * something else, and this one was not sent.
 */
export type StepRan<T> = StepEnd<T> | { kind: "locked" };

/** Makes the step once a run may begin; null when it can't be. */
type Make<T> = () => Promise<AdministratorStep<T> | null>;

export interface AdministratorSteps {
  /**
   * Before a person is asked for a password: whether `ssh` reaches that engine's computer by `name`,
   * the account it signs in as, and whether `program` is the one the app installs there. That engine
   * signs a word made for this look (`whoIsThere`).
   */
  look(name: string, engine: KnownEngine, program: string): ReturnType<typeof whoIsThere>;
  /** On the computer `ssh` reaches by `name`, as long as it is `known`. */
  there<T>(
    name: string,
    known: KnownThere,
    password: string,
    make: Make<T>,
    allowed: () => boolean,
  ): Promise<StepRan<T>>;
  /** The person closed the sheet: the run there ends, unless its step was told to do it already. */
  stop(): void;
}

export function administratorSteps({
  ssh,
  transport,
  now = Date.now,
}: {
  ssh: Talks;
  transport: Transport;
  now?: () => number;
}): AdministratorSteps {
  /** One run at a time, whichever computer it is on. */
  let running: { stop(): void } | null = null;
  /**
   * When each computer was given its latest passwords, by its engine, whatever `ssh` calls it. One counts
   * from when it goes, however its run ends, until one is taken there.
   */
  const given = new Map<string, number[]>();
  /** When each computer took a password and then asked for something else. */
  const askedMore = new Map<string, number>();

  /** The app's word for one connection: nobody can have it before. */
  const newWord = () => `clawtrate-${randomUUID()}`;

  const look: AdministratorSteps["look"] = (name, engine, program) =>
    whoIsThere(transport, name, engine, program, { word: newWord(), signed: provenMark }).catch(
      () => ({ kind: "failed" }),
    );

  const there = async <T>(
    name: string,
    known: KnownThere,
    password: string,
    make: Make<T>,
    allowed: () => boolean,
  ): Promise<StepRan<T>> => {
    if (running !== null) return { kind: "failed" };
    const isRecent = (at: number) => now() - at < WRONG_REST_MS;
    const { engineId } = known;
    const lately = (given.get(engineId) ?? []).filter(isRecent);
    if (lately.length >= WRONG_TRIES || isRecent(askedMore.get(engineId) ?? -Infinity))
      return { kind: "locked" };
    const ends = new AbortController();
    let step: AdministratorStep<T> | null = null;
    running = { stop: () => void (step?.sent || ends.abort()) };
    const length = Buffer.byteLength(password);
    const bytes = Buffer.alloc(length + 1, "\n");
    bytes.write(password);
    try {
      step = await make();
      if (ends.signal.aborted) return { kind: "stopped" };
      if (step === null) return { kind: "failed" };
      const ended = await asAdministrator(ssh, name, step, {
        known,
        password: bytes,
        word: newWord(),
        signed: provenMark,
        on: (what) => {
          if (what === "given") given.set(engineId, [...lately, now()]);
          else given.delete(engineId);
        },
        allowed: () => allowed() && !ends.signal.aborted,
        signal: ends.signal,
      });
      if (ended.kind === "asks-more" && ended.given) askedMore.set(engineId, now());
      return ended;
    } catch {
      return { kind: ends.signal.aborted ? "stopped" : "failed" };
    } finally {
      bytes.fill(0);
      running = null;
    }
  };

  return { look, there, stop: () => running?.stop() };
}
