// A stand-in for macOS's Notification Center, so no test shows a real notification or reads a
// person's own.

import { EventEmitter } from "node:events";
import type { Notification as ElectronNotification } from "electron";

type Text = { id?: string; title: string; body: string };

/**
 * Notification Center with Electron 45.7's `Notification` over it, as Electron's source has it
 * (`cocoa_notification.mm`, `electron_api_notification.cc`), not as macOS was seen to show it. What
 * is delivered outlasts each launch. One taken back with `getHistory` hears its click, but its
 * `close` leaves it there: only `remove` takes it. A click takes it out, whoever hears it. A quit
 * that `end`s takes out what this launch showed and didn't close; a launch that never does was
 * forced to quit.
 */
export function notificationCenter() {
  const delivered = new Map<string, Text>();
  let made = 0;
  let looks = 0;
  let removals = 0;
  let marked = false;
  // The running launch's notifications, the ones it took back included.
  let live: { id: string; restored: boolean; emit(event: string): boolean }[] = [];
  // Those asked for and not delivered yet, while the system is slow.
  let coming: { take(): void; deliver(): void }[] | null = null;

  /** A launch: the one before it hears nothing any more. */
  const launch = () => {
    const mine: typeof live = [];
    live = mine;
    class Note extends EventEmitter {
      static isSupported = () => true;
      static remove = (ids: string | string[]) => {
        removals += 1;
        for (const id of [ids].flat()) delivered.delete(id);
      };
      static getHistory = async () => {
        looks += 1;
        return [...delivered].map(([id, text]) => new Note({ ...text, id }, true));
      };
      readonly id: string;
      readonly text: Text;
      readonly restored: boolean;
      constructor(text: Text, restored = false) {
        super();
        this.text = text;
        this.id = text.id ?? `made-${++made}`;
        this.restored = restored;
        mine.push(this);
      }
      show() {
        let taken = false;
        const take = () => {
          if (!taken) this.emit("show");
          taken = true;
        };
        const deliver = () => {
          delivered.set(this.id, this.text);
          take();
        };
        if (coming) coming.push({ take, deliver });
        else deliver();
      }
      close() {
        if (!this.restored) delivered.delete(this.id);
        const at = mine.indexOf(this);
        if (at !== -1) mine.splice(at, 1);
        this.emit("close");
      }
    }
    return Note as unknown as typeof ElectronNotification;
  };

  return {
    launch,
    /** The mark in the app's data folder that one with an id was shown. */
    asked: { added: () => marked, mark: () => (marked = true) },
    /** The texts of what is in Notification Center, the oldest first. */
    bodies: () => [...delivered.values()].map((text) => text.body),
    ids: () => [...delivered.keys()],
    /** How often a launch looked in it. */
    looks: () => looks,
    /** Another notification of the app's, or of an older build's, with this id. */
    put: (id: string, body: string) => void delivered.set(id, { title: "Clawtrate", body }),
    /** How often a launch took any out by their ids. */
    removals: () => removals,
    /** From here on the system delivers only when `deliver` says so. */
    hold: () => void (coming = []),
    /** The system says it took each one held (`show`), before it delivers any. */
    take() {
      for (const each of coming ?? []) each.take();
    },
    deliver() {
      const waiting = coming ?? [];
      coming = null;
      for (const each of waiting) each.deliver();
    },
    /** The quit's end: Electron takes out what this launch showed, but for the ids held (`keep`). */
    end(held: string[] = []) {
      for (const { id, restored } of live)
        if (!restored && !held.includes(id)) delivered.delete(id);
    },
    /** The person clicks the one with these words. */
    click(body: string) {
      const id = [...delivered].find(([, text]) => text.body === body)?.[0];
      if (id === undefined) throw new Error(`Nothing in Notification Center says ${body}`);
      delivered.delete(id);
      live.find((each) => each.id === id)?.emit("click");
      return id;
    },
  };
}
