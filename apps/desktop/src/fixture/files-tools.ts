// The reader's tools on a workspace file opened from Files (F-629, F-630, F-632), in the
// `files=tools` state (`files.ts`): a script long enough to find through and wide enough to wrap,
// plain notes of long lines, and a report with headings at three levels for the outline. Everything is made up here.

/** A paragraph of the report, long enough that its sections take more than a view. */
const paragraph = (topic: string) =>
  `The ${topic} took most of the evening. Each folder was measured twice, the numbers went into this note, and they were checked again in the morning before anything was moved or removed.`;

/** The long report: a title, sections and subsections. */
export const TOOLS_REPORT = [
  "# Cleanup report",
  "",
  "The media box was at 94% and is now at 61%.",
  "",
  "## What filled the disk",
  "",
  paragraph("first look at the disk"),
  "",
  "### The transcode cache",
  "",
  paragraph("count of the cache"),
  "",
  "### Container images",
  "",
  paragraph("list of images"),
  "",
  "## What was moved",
  "",
  paragraph("move of the cache"),
  "",
  paragraph("check after the move"),
  "",
  "## What is left",
  "",
  paragraph("list of what is left"),
  "",
  "## How to undo it",
  "",
  paragraph("note on undoing"),
  "",
].join("\n");

/** A script: "size" through it, and one line wider than the pane. */
export const TOOLS_SCRIPT = [
  "# Free space by folder, largest first.",
  "import shutil",
  "from pathlib import Path",
  "",
  "",
  "def size(folder: Path) -> int:",
  '    """The bytes under folder."""',
  "    return sum(each.stat().st_size for each in folder.rglob('*') if each.is_file())",
  "",
  "",
  "def report(root: Path) -> None:",
  "    folders = sorted(root.iterdir(), key=size, reverse=True)",
  "    for folder in folders:",
  "        print(f'{folder.name:<32} {size(folder) / 1e9:8.1f} GB  ({size(folder) / shutil.disk_usage(root).total:6.1%} of the disk, measured just now)')",
  "",
  "",
  "report(Path('/var/lib'))",
  "",
].join("\n");

/** Plain notes: a few long lines, each a paragraph. */
export const TOOLS_NOTES = [
  "Cleanup notes, media box.",
  "",
  "The transcode cache is regenerated on demand, so moving it aside frees the space at once and costs only the time to transcode again whatever is played next; nothing in it is the only copy of anything.",
  "Container images older than a month were listed but not removed: two of them belong to services that are stopped, not retired, and need asking about first.",
  "",
].join("\n");
