import { isAbsolute, join } from "node:path";
import type { ComputerHost } from "@clawtrate/engine";
import { computerInbox, desktopOffers, type AttachComputer } from "./computer-inbox.ts";
import { computerOwner } from "./computer-owner.ts";

type Offers = NonNullable<ReturnType<typeof desktopOffers>>;
type Open = (module: { exports: unknown }, file: string) => void;

/** Only the desktop can ask its signed module to exchange an offer for a private stream. */
export function installedOffers(resources: string, open: Open = process.dlopen) {
  if (!isAbsolute(resources)) return null;
  try {
    const loaded = { exports: {} as Partial<Parameters<typeof desktopOffers>[0]> };
    open(loaded, join(resources, "..", "Helpers", "ClawtrateLink.node"));
    const { directory, accept } = loaded.exports;
    if (typeof directory === "function" && typeof accept === "function")
      return desktopOffers({ directory, accept });
  } catch {
    // An absent or incompatible module cannot authorize an invitation.
  }
  return null;
}

/** A marker can select an invitation. Only the native peer checks can accept it. */
export function computerInvitation(argv: readonly string[]): string | null {
  if (argv.length !== 2) return null;
  return /^--computer-link=(r[0-9a-zA-Z]{6})$/.exec(argv[1]!)?.[1] ?? null;
}

/** Opening the window cannot extend or replace the invitation that started this process. */
export function computerLaunch(
  invitation: string | null,
  connect: AttachComputer,
  show: NonNullable<ComputerHost["activity"]>,
  quit: () => void,
) {
  let hidden = !!invitation;
  let closed = false;
  let locked = false;
  let asleep = false;
  let local = false;
  let inbox: ReturnType<typeof computerInbox> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const owner = computerOwner(connect, (actor) => {
    // A claim can finish late and a directory change can arrive after Stop.
    // Discard both on either side of the embedded engine's use of the Mac.
    if (local !== !!actor) {
      local = !!actor;
      if (local) inbox?.pause();
      else if (!closed && !locked && !asleep) inbox?.resume();
    }
    show(actor);
  });

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    owner.close();
    inbox?.close();
  }

  function idle() {
    if (!hidden || closed) return;
    close();
    quit();
  }

  function power() {
    if (closed) return;
    if (locked || asleep) {
      // Asleep it has no display. Waking usually shows the lock, which is then said.
      owner.pause(locked ? "locked" : "display");
      inbox?.pause();
      idle();
    } else {
      if (!local) inbox?.resume();
      owner.resume();
    }
  }

  return {
    embedded: owner.embedded,
    get hidden() {
      return hidden;
    },
    listen(offers: Offers | null) {
      if (closed) return;
      if (inbox) {
        if (offers) inbox.recover(offers);
        return;
      }
      if (!offers) return idle();
      // A manual or expired invitation must not leave a background process behind.
      if (hidden) timer = setTimeout(idle, 8_000).unref();
      const started = computerInbox(
        offers,
        (socket, ended) => {
          const stop = owner.attach(socket, ended);
          if (stop) clearTimeout(timer);
          return stop;
        },
        idle,
        invitation,
      );
      // A failed watch can report idle before computerInbox returns.
      if (closed) started.close();
      else {
        inbox = started;
        if (locked || asleep || local) inbox.pause();
      }
    },
    open() {
      if (closed || !hidden) return false;
      hidden = false;
      clearTimeout(timer);
      return true;
    },
    lock(value: boolean) {
      locked = value;
      power();
    },
    sleep(value: boolean) {
      asleep = value;
      power();
    },
    close,
  };
}
