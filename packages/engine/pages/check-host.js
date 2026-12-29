// A fixed function in the disposable browser's blank tab, as preview.js is: it opens an app in all
// its views at once and is their host. Its records are the ones it is given, and what a page writes
// stays here.
async function _check({ frame, worker, page, probe, views, records, collections, canvas }) {
  document.body.style.margin = "0";
  document.body.style.background = "#8a8d91";
  const said = { errors: [], logs: [], found: [], writes: [] };
  // A page can log anything. Keep the completion value inside the probe until it finishes.
  const done = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const all = views.map(({ x, y, width, height, dark, empty, probed }) => {
    const element = document.createElement("iframe");
    element.sandbox = "allow-scripts";
    element.style.cssText = `position:absolute;border:0;left:${x}px;top:${y}px;width:${width}px;height:${height}px;color-scheme:${dark ? "dark" : "light"}`;
    const kept = new Map(empty ? [] : records.map((record) => [record.id, record]));
    return { element, kept, probed, width, dark, drawn: false, checked: !probed, inspected: false };
  });
  const shown = (record) => {
    const { fields = [] } = collections.find(({ key }) => key === record.collection) ?? {};
    const unset = Object.fromEntries(fields.map((field) => [field.key, field.default ?? null]));
    return { revision: 1, ...record, values: { ...unset, ...record.values } };
  };
  const tell = (view, message) =>
    view.element.contentWindow.postMessage({ openPage: true, ...message }, "*");
  const write = (view, { n, ops }) => {
    for (const { op, id, set, seen, revision, collection } of ops) {
      if (op === "remove") {
        const record = view.kept.get(id);
        if (!record) return tell(view, { appReply: { n, error: "That entry was removed." } });
        if (
          (collection !== undefined && record.collection !== collection) ||
          (revision !== undefined && (record.revision ?? 1) !== revision)
        )
          return tell(view, {
            appReply: { n, error: "That entry changed since. Look at it again." },
          });
      }
      if (op !== "update") continue;
      const record = view.kept.get(id);
      if (record && collection !== undefined && collection !== record.collection)
        return tell(view, { appReply: { n, error: "That entry belongs to another list." } });
      if (!seen) continue;
      if (!record) return tell(view, { appReply: { n, error: "That entry was removed." } });
      const { values } = shown(record);
      if (Object.keys(set).some((key) => values[key] !== seen[key] && values[key] !== set[key]))
        return tell(view, {
          appReply: { n, error: "That entry changed since. Look at it again." },
        });
    }
    const news = [];
    const removed = [];
    const ids = [];
    for (const op of ops) {
      const was = view.kept.get(op.id);
      said.writes.push({
        ...op,
        collection: op.collection ?? was?.collection,
        before: was?.values,
        count: view.kept.size,
      });
      view.wrote = true;
      if (op.op === "remove") {
        view.kept.delete(op.id);
        removed.push(op.id);
        continue;
      }
      if (
        op.op === "update" &&
        (!was || Object.keys(op.set).every((key) => was.values[key] === op.set[key]))
      )
        continue;
      const now = Date.now();
      const id = was?.id ?? `added-${said.writes.length}`;
      const record = {
        ...(was ?? { id, collection: op.collection, createdAt: now }),
        revision: was ? (was.revision ?? 1) + 1 : 1,
        values: { ...was?.values, ...(op.values ?? op.set) },
        ...{ updatedAt: now, by: { kind: "person", name: "You", you: true } },
      };
      if (op.op === "add") {
        const fields = collections.find(({ key }) => key === op.collection)?.fields;
        for (const { key, type, required } of fields ?? [])
          if (record.values[key] === "" && !required && (type === "number" || type === "date"))
            delete record.values[key];
      }
      view.kept.set(id, record);
      news.push(record);
      if (op.op === "add") ids.push(id);
    }
    tell(view, { appRecords: { changed: news.map(shown), removed } });
    tell(view, { appReply: { n, ids } });
  };
  window.addEventListener("message", ({ source, data }) => {
    const view = all.find(({ element }) => element.contentWindow === source);
    if (!view) return;
    if (data?.inspected) {
      view.inspected = true;
      for (const each of data.inspected) said.found.push({ ...each, width: view.width });
      return;
    }
    if (!data?.clawtratePage) return;
    if (data.listening) {
      const { dark } = view;
      tell(view, {
        ...{ runtime: worker, source: page, dark, fills: true, app: { connected: true } },
        theme: {
          "--foreground": dark ? "#f2f2f2" : "#191a1b",
          "--background": dark ? canvas.dark : canvas.light,
          "--primary": dark ? "#36e3cb" : "#007868",
          "--muted-foreground": dark ? "#a6aaae" : "#616468",
        },
        check: view.probed
          ? `(async()=>{await new Promise(r=>setTimeout(r,50));\n${probe}\n;console.log(${JSON.stringify(done)})})();`
          : "",
      });
      tell(view, {
        appRecords: { reset: true, changed: [...view.kept.values()].map(shown), removed: [] },
      });
    }
    if (data.height) view.drawn = true;
    if (data.appWrite) write(view, data.appWrite);
    if (data.error) said.errors.push(data.error);
    if (data.log === done) view.checked = true;
    else if (data.log === "app-check-wrote") {
      if (!view.wrote) said.errors.push("check: no entry was written.");
    } else if (data.log) (data.level === "error" ? said.errors : said.logs).push(data.log);
  });
  const until = async (ready, ms) => {
    const by = performance.now() + ms;
    while (!all.every(ready) && !said.errors.length && performance.now() < by)
      await new Promise((resolve) => setTimeout(resolve, 20));
    return all.every(ready);
  };
  for (const { element } of all) {
    element.srcdoc = frame;
    document.body.append(element);
  }
  if (!(await until((view) => view.drawn, 6000)) && !said.errors.length)
    said.errors.push("The app never drew anything.");
  if (!(await until((view) => view.checked, 4000)) && !said.errors.length)
    said.errors.push("check did not finish in 4 seconds.");
  if (!said.errors.length) {
    for (const { element, width, dark } of all) {
      const back = (dark ? canvas.dark : canvas.light)
        .match(/\w\w/g)
        .map((part) => parseInt(part, 16));
      element.contentWindow.postMessage(
        { inspectPage: { touch: width < 500, dark, canvas: back } },
        "*",
      );
    }
    if (!(await until((view) => view.inspected, 4000)) && !said.errors.length)
      said.errors.push("The app never came to rest. Draw only when something changed.");
  }
  return said;
}
