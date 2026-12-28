// Bundle these two modules once at build time. A downloaded page has no CDN dependency.
import React from "react";
import { createRoot } from "react-dom/client";
import { Stepper, Pills, Trend, today, dayText } from "./app-controls.jsx";
globalThis.React = React;
globalThis.ReactDOM = { createRoot };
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
        return JSON.parse(localStorage.getItem(name)) ?? initial;
      } catch {
        return initial;
      }
    });
    const text = JSON.stringify(value);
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
