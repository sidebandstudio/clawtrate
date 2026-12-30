// Stand-ins for macOS's Notification Center and for Windows toasts, so no test shows a real
// notification or reads a person's own.

import { EventEmitter } from "node:events";
import v8 from "node:v8";
import vm from "node:vm";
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

/** One toast Windows was asked for, as `windowsToastCenter` keeps it. */
export type WindowsToast = {
  tag: string;
  body: string;
  /** Asked for and not made yet, a banner on screen, in Action Center, or gone. */
  state: "coming" | "banner" | "center" | "gone";
  /** Electron has heard the banner go (its `is_dismissed`). */
  dismissed: boolean;
  /**
   * The JS notification Electron still tells of it, held only weakly, as Electron holds it
   * (`NotificationDelegateProxy`'s `cppgc::WeakPersistent`): none once it was closed, clicked or
   * failed, and none once nothing in the app holds it and it was collected (`collectGarbage`).
   */
  heard: WeakRef<EventEmitter> | null;
};

/**
 * A full collection once the running job ends: whatever only a stand-in's weak hold keeps is gone
 * after it, as in Electron. It throws unless something nothing held was collected too, so a check
 * built on it never passes because no collection ran.
 */
export async function collectGarbage() {
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc") as () => void;
  const nothingHolds = new WeakRef(new EventEmitter());
  // A weak reference made in a job keeps its object until that job ends.
  await new Promise((done) => setTimeout(done, 0));
  collect();
  if (nothingHolds.deref() !== undefined) throw new Error("No collection ran.");
}

/**
 * Windows toasts with Electron 45.7's `Notification` over them, as Electron's source has it
 * (`windows_toast_notification.cc`, `electron_api_notification.cc`, `notification.cc` at v45.7.0),
 * not as Windows was seen to show them. `show` returns before the toast exists; `make` brings each
 * up in order and says `show`. A close before then is `Hide` of nothing: the toast still comes up,
 * and nobody hears of it. A banner that goes, timed out or dismissed, goes to Action Center;
 * Electron hears of it a moment later (`hear`) and says `close`. A close is `Remove` from Action
 * Center once Electron has heard, `Hide` before, and `Hide` takes only a banner on screen. Each
 * close lets go of the JS notification's listeners. Electron holds that notification only weakly:
 * one the app lets go of is collected, and its toast then comes up and goes unheard. Each toast
 * has a tag of its own, so a `Remove` takes no other. `getHistory` and `remove` are macOS-only and
 * throw here. `windowsToasts` in notifications.test.ts models the same toasts one level up, at
 * the host's `SystemNotifier`; a change to either belongs in both.
 */
export function windowsToastCenter() {
  const toasts: WindowsToast[] = [];
  const own = new WeakMap<EventEmitter, WindowsToast>();
  class Note extends EventEmitter {
    static isSupported = () => true;
    static getHistory = () => {
      throw new Error("Notification.getHistory is macOS-only in Electron 45");
    };
    static remove = () => {
      throw new Error("Notification.remove is macOS-only in Electron 45");
    };
    readonly id = `toast-${toasts.length}`;
    readonly text: Text;
    constructor(text: Text) {
      super();
      this.text = text;
    }
    show() {
      this.close();
      const toast: WindowsToast = {
        tag: this.id,
        body: this.text.body,
        state: "coming",
        dismissed: false,
        heard: new WeakRef(this),
      };
      toasts.push(toast);
      own.set(this, toast);
    }
    close() {
      const toast = own.get(this);
      own.delete(this);
      if (toast === undefined || toast.heard?.deref() !== this) return;
      if (toast.dismissed) {
        if (toast.state === "center") toast.state = "gone";
      } else if (toast.state === "banner") toast.state = "gone";
      toast.heard = null;
    }
  }
  /** Windows takes the banner to Action Center; Electron hasn't heard yet. */
  const away = (toast: WindowsToast) => {
    if (toast.state === "banner") toast.state = "center";
  };
  /** Electron hears that the banner went. */
  const hear = (toast: WindowsToast, reason: "timedOut" | "userCanceled") => {
    if (toast.state !== "center" || toast.dismissed) return;
    toast.dismissed = true;
    toast.heard?.deref()?.emit("close", { reason });
  };
  return {
    Notification: Note as unknown as typeof ElectronNotification,
    toasts,
    removeToasts(tags: string[]) {
      for (const toast of toasts)
        if (toast.state === "center" && tags.includes(toast.tag)) toast.state = "gone";
    },
    /** Brings up each toast asked for, in order, those asked for meanwhile too; or only `one`. */
    make(one?: WindowsToast) {
      for (const toast of one ? [one] : toasts) {
        if (toast.state !== "coming") continue;
        toast.state = "banner";
        toast.heard?.deref()?.emit("show");
      }
    },
    fail(toast: WindowsToast) {
      if (toast.state !== "coming") return;
      toast.state = "gone";
      const heard = toast.heard?.deref();
      toast.heard = null;
      heard?.emit("failed", "Settings prevent the notification from being delivered.");
    },
    away,
    hear: (toast: WindowsToast) => hear(toast, "timedOut"),
    timeOut(toast: WindowsToast) {
      away(toast);
      hear(toast, "timedOut");
    },
    dismiss(toast: WindowsToast) {
      away(toast);
      hear(toast, "userCanceled");
    },
    click(toast: WindowsToast) {
      if (toast.state !== "banner" && toast.state !== "center") return;
      toast.state = "gone";
      const heard = toast.heard?.deref();
      toast.heard = null;
      heard?.emit("click");
    },
    states: () => toasts.map((each) => each.state),
  };
}
