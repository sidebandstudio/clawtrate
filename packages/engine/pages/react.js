// Bundle these two modules once at build time. A downloaded page has no CDN dependency.
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Stepper, Pills, Trend, today, dayText } from "./app-controls.jsx";
globalThis.React = React;
globalThis.ReactDOM = {
  createRoot,
  mount(component, options) {
    const root = createRoot(document.getElementById("root"), options);
    let day = globalThis.pageApp && today();
    // A changed prop draws a memoized page again. No page has one of this name.
    const render = () => root.render(React.createElement(component, day && { "data-day": day }));
    render();
    if (!globalThis.pageApp) return;
    globalThis.pageApp.checkDay = () => {
      const now = today();
      if (now === day) return;
      day = now;
      // The first tap after waking can arrive before the next heartbeat.
      flushSync(render);
    };
  },
};
// `clawtrate/app`, for a page that is an app (#6634): its records as worker.js holds them.
const pageApp = () => {
  if (!globalThis.pageApp) throw new Error("Records are only in a page that is an app.");
  return globalThis.pageApp;
};
const useView = () => React.useSyncExternalStore(pageApp().subscribe, pageApp().view);
globalThis.ClawtrateApp = {
  Stepper,
  Pills,
  Trend,
  today,
  dayText,
  useRecords(collection) {
    useView();
    return pageApp().records(collection);
  },
  useApp() {
    const { loading, connected } = useView();
    return { loading, connected };
  },
  // State kept on this device while the page starts again. Set to `initial`, nothing is kept.
  useDraft(key, initial) {
    const name = "draft:" + key;
    const [value, set] = React.useState(() => {
      try {
        return (
          JSON.parse(localStorage.getItem(name), (_, item) => {
            if (Number.isSafeInteger(item?.$revision))
              Object.defineProperty(item, "$revision", { enumerable: false });
            return item;
          }) ?? initial
        );
      } catch {
        return initial;
      }
    });
    // Preserve the original revision in drafts without copying it into a new entry's fields.
    const text = JSON.stringify(value, (_, item) =>
      Number.isSafeInteger(item?.$revision) ? { ...item, $revision: item.$revision } : item,
    );
    const empty = text === JSON.stringify(initial);
    React.useEffect(() => {
      try {
        if (empty) localStorage.removeItem(name);
        else localStorage.setItem(name, text);
      } catch {
        // More than a page can keep: the draft lasts until the page restarts.
      }
    }, [name, text, empty]);
    return [value, set];
  },
};
