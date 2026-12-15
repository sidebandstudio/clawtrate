// A fixed function in the disposable browser's blank tab. The arguments travel
// as data over the pipe. Only the isolated worker receives executable page code.
async function _preview({ frame, worker, page, width, dark, check }) {
  document.body.style.margin = "0";
  document.body.style.background = dark ? "#101112" : "#fff";
  const view = document.createElement("iframe");
  view.sandbox = "allow-scripts";
  view.style.cssText = "display:block;border:0;width:100%;height:720px";
  const report = { width, height: 0, overflow: false, logs: [], errors: [] };
  const done = "page-check-completed";
  let checked = !check;
  // The page says when its start is over. An error before then is the page failing to start.
  let started = false;
  const probe = check
    ? "setTimeout(async()=>{\n" + check + "\n;console.log('" + done + "')},100);"
    : "";
  let last = performance.now();
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== view.contentWindow || !data?.clawtratePage) return;
    if (data.listening) {
      view.contentWindow.postMessage(
        {
          openPage: true,
          runtime: worker,
          source: page,
          check: probe,
          dark,
          theme: {
            "--foreground": dark ? "#f2f2f2" : "#191a1b",
            "--background": dark ? "#101112" : "#fff",
            "--primary": dark ? "#36e3cb" : "#007868",
            "--muted-foreground": dark ? "#a6aaae" : "#616468",
          },
        },
        "*",
      );
    }
    if (data.height) {
      last = performance.now();
      report.height = data.height;
      report.overflow = !!data.wide;
      view.style.height = data.height + "px";
    }
    if (data.started) started = true;
    if (data.error) report.errors.push(data.error);
    if (data.log === done) checked = true;
    else if (data.log) (data.level === "error" ? report.errors : report.logs).push(data.log);
  });
  view.srcdoc = frame;
  document.body.append(view);
  const start = performance.now();
  while (performance.now() - start < 4000 && !report.errors.length) {
    if (report.height && checked && started && performance.now() - last > 350) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!report.height && !report.errors.length)
    report.errors.push("The page never produced a view.");
  if (!checked && !report.errors.length)
    report.errors.push("The interaction check did not finish.");
  return report;
}
