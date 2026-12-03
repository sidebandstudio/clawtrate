// A made-up screenshot a bot hands over, for zoom and pan (F-117): a 1600 × 1000 window of a
// cache report whose text is small, so at fit it can't be read and zoomed in it can. Drawn here
// on a canvas, once, the first time it is asked for; every name and figure in it is invented.

let drawn: Uint8Array | null = null;

/** The screenshot's PNG bytes. */
export function cacheScreenshot(): Uint8Array {
  if (drawn) return drawn;
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 1000;
  const ctx = canvas.getContext("2d")!;
  const text = (value: string, x: number, y: number, size: number, colour: string) => {
    ctx.font = `${size}px sans-serif`;
    ctx.fillStyle = colour;
    ctx.fillText(value, x, y);
  };
  // The window, its title bar and a side list.
  ctx.fillStyle = "#f4f5f7";
  ctx.fillRect(0, 0, 1600, 1000);
  ctx.fillStyle = "#dfe2e7";
  ctx.fillRect(0, 0, 1600, 36);
  for (const [index, colour] of ["#e0675a", "#e5b443", "#5fb35d"].entries()) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(20 + index * 20, 18, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  text("Cache report: media-box", 700, 23, 13, "#3a3f47");
  ctx.fillStyle = "#e9ebef";
  ctx.fillRect(0, 36, 260, 964);
  const side = ["Overview", "Cache", "Logs", "Schedules", "Alerts", "Settings"];
  side.forEach((label, index) => {
    if (index === 1) {
      ctx.fillStyle = "#cfd6e2";
      ctx.fillRect(12, 60 + index * 30, 236, 26);
    }
    text(label, 28, 78 + index * 30, 11, "#2b3037");
  });
  // The report: a heading, a line of figures and a table of folders in small type.
  text("Cache folders on volume 2", 300, 92, 20, "#1d2127");
  text(
    "Scanned 18 Nov at 04:12. 14 folders, 41.2 GB in all. Folders older than 30 days are marked for clearing.",
    300,
    118,
    10,
    "#5a616b",
  );
  const columns = [300, 620, 760, 900, 1060, 1260];
  const head = ["Folder", "Size", "Files", "Last used", "Owner", "Plan"];
  ctx.fillStyle = "#e4e7ec";
  ctx.fillRect(290, 140, 1280, 24);
  head.forEach((label, index) => text(label, columns[index]!, 156, 10, "#3a3f47"));
  const rows = [
    [
      "cache/thumbnails/2026-10",
      "9.8 GB",
      "48,112",
      "12 Oct",
      "media-worker",
      "Clear after review",
    ],
    ["cache/transcode/queue", "7.1 GB", "1,204", "17 Nov", "transcoder", "Keep"],
    ["cache/previews/old", "6.4 GB", "22,950", "2 Sep", "media-worker", "Clear"],
    ["cache/fonts", "0.3 GB", "812", "18 Nov", "renderer", "Keep"],
    ["cache/uploads/partial", "4.9 GB", "311", "28 Aug", "uploader", "Clear"],
    ["cache/waveforms", "2.2 GB", "9,407", "14 Nov", "audio-worker", "Keep"],
    ["cache/subtitles", "0.6 GB", "3,118", "9 Nov", "transcoder", "Keep"],
    ["cache/posters/2025", "3.7 GB", "15,022", "30 Jul", "media-worker", "Clear"],
    ["cache/scratch", "1.9 GB", "640", "1 Oct", "renderer", "Clear after review"],
    ["cache/index/shards", "2.8 GB", "96", "18 Nov", "indexer", "Keep"],
    ["cache/exports/weekly", "0.9 GB", "52", "11 Nov", "reports", "Keep"],
    ["cache/tmp/chunks", "0.4 GB", "7,730", "20 Sep", "uploader", "Clear"],
  ];
  rows.forEach((row, index) => {
    const y = 186 + index * 24;
    if (index % 2 === 1) {
      ctx.fillStyle = "#eceef2";
      ctx.fillRect(290, y - 16, 1280, 24);
    }
    row.forEach((cell, column) =>
      text(cell, columns[column]!, y, 10, column === 5 && cell === "Clear" ? "#b2452f" : "#2b3037"),
    );
  });
  // A bar per folder and a note at the foot, smaller still.
  rows.forEach((row, index) => {
    const size = Number.parseFloat(row[1]!);
    ctx.fillStyle = "#6f8fb8";
    ctx.fillRect(300, 520 + index * 30, size * 90, 16);
    text(row[0]!, 310 + size * 90, 532 + index * 30, 9, "#4a515b");
  });
  text(
    "Clearing the folders marked Clear frees 21.0 GB. Nothing is removed until the plan is approved.",
    300,
    900,
    9,
    "#5a616b",
  );
  const address = canvas.toDataURL("image/png");
  const binary = atob(address.slice(address.indexOf(",") + 1));
  drawn = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  canvas.width = 0;
  canvas.height = 0;
  return drawn;
}
