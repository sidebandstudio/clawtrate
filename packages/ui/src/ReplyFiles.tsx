// A link in a bot's words never reads a path. Only an exact reference to a file the
// engine already handed this task may open the reader, with the row's own identity: the engine
// points a saved reply's link to a file in the bot's folder at that file. Any other file link
// keeps its label and shows its path in code to copy, with no card and nothing to press.
import { type ConnectionState, type Transcript } from "@clawtrate/core";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { FileIcon } from "./icons.tsx";
import { shownStamp, type ShownStamp } from "./stamp.ts";
import { WorkLinksContext } from "./work/links.tsx";
import { handedFiles, rowOf, type Handed } from "./work/reader-steps.ts";

const PREFIX = "clawtrate://file/";
const PATH = /^(?:file:|sandbox:|[a-z]:[/\\]|(?:~|\.\.?)?[/\\])/i;
const FILE_WITH_LINE = /^[^/?#:]+?\.[a-z0-9]{1,16}:\d+(?:-\d+)?(?:[?#].*)?$/i;
const LINE_ANCHOR = /^#L(\d+)(?:-L?(\d+))?$/i;
const TRAILING_QUERY_FRAGMENT = /(?:\?[^\s#]*)?(?:#([^\s]*))?$/;

const lineOf = (fragment: string): string => {
  const match = LINE_ANCHOR.exec(fragment);
  return match ? (match[2] ? `:${match[1]}-${match[2]}` : `:${match[1]}`) : "";
};

function stripFileScheme(url: string): string {
  if (/^file:\/\/\/(?=[a-z]:[/\\])/i.test(url)) return url.slice("file:///".length);
  if (/^file:\/\/localhost(?=\/)/i.test(url)) return url.slice("file://localhost".length);
  if (/^file:\/\//i.test(url)) return url.slice("file://".length);
  if (/^file:/i.test(url)) return url.slice("file:".length);
  return url;
}

/** A machine path, or a relative file such as report.docx or out/report.docx. */
export function isFileLink(url: string): boolean {
  if (url.startsWith(PREFIX) || PATH.test(url) || FILE_WITH_LINE.test(url)) return true;
  if (/^(?:[#?]|[a-z][\w+.-]*:)/i.test(url)) return false;
  return /(?:[/\\]|\.[a-z0-9]{1,16}$)/i.test(url.split(/[?#]/, 1)[0]!);
}

/**
 * The path shown beside an unhanded file link's label: `file://` stripped, any `?…` query and any
 * non-line `#…` fragment dropped, and `#L42` / `#L42-L50` written as `:42` / `:42-50`. Empty for
 * an internal `clawtrate://file/` reference.
 */
export function fileLinkPath(url: string): string {
  if (url.startsWith(PREFIX)) return "";
  const stripped = stripFileScheme(url);
  const hash = stripped.indexOf("#");
  const beforeHash = hash === -1 ? stripped : stripped.slice(0, hash);
  const line = hash === -1 ? "" : lineOf(stripped.slice(hash));
  const query = beforeHash.indexOf("?");
  const base = query === -1 ? beforeHash : beforeHash.slice(0, query);
  if (!base) return "";
  try {
    return decodeURI(base) + line;
  } catch {
    return base + line;
  }
}

/** Whether a link's label already is the path or ends with it. */
export function labelHasPath(label: string, path: string): boolean {
  if (!path) return true;
  const clean = stripFileScheme(label.trim()).replace(
    TRAILING_QUERY_FRAGMENT,
    (_, fragment?: string) => (fragment ? lineOf(`#${fragment}`) : ""),
  );
  if (!clean) return false;
  const candidates = path.startsWith("./") ? [path, path.slice(2)] : [path];
  return candidates.some((candidate) => {
    if (!candidate) return false;
    if (clean === candidate) return true;
    if (!clean.endsWith(candidate)) return false;
    const before = clean[clean.length - candidate.length - 1]!;
    return !/[\w.-]/.test(before);
  });
}

/** An unhanded file link's fallback: its label, followed by its path in code when not repeated. */
export function unhandedFileLink(
  url: string,
  label: string,
  children: ReactNode,
  after = "",
): ReactNode {
  const path = fileLinkPath(url);
  if (!path || labelHasPath(label, path))
    return (
      <>
        {children}
        {after}
      </>
    );
  const named = label.trim().length > 0;
  const code = (
    <span className="md-code-run">
      {named ? (
        <>
          <span data-counted="">
            (<code>{path}</code>)
          </span>
          {after}
        </>
      ) : (
        <>
          <code data-counted="">{path}</code>
          {after}
        </>
      )}
    </span>
  );
  return named ? (
    <>
      {children}
      <span data-counted=""> </span>
      {code}
    </>
  ) : (
    code
  );
}

type Files = {
  taskKey: string;
  shown: ShownStamp;
  files: ReadonlyMap<string, Handed>;
};

const FilesContext = createContext<Files | null>(null);

export function ReplyFiles({
  connection,
  taskKey,
  transcript,
  children,
}: {
  connection: ConnectionState;
  taskKey: string;
  transcript: Transcript | undefined;
  children: ReactNode;
}) {
  const files = useMemo(() => {
    const found = new Map<string, Handed>();
    if (!connection.engine || !connection.gatewayId || taskKey !== transcript?.sessionKey)
      return found;
    const prefix =
      PREFIX + encodeURIComponent(connection.gatewayId) + "/" + encodeURIComponent(taskKey) + "/";
    for (const item of handedFiles(transcript)) {
      if (item.file.artifactId) found.set(prefix + encodeURIComponent(item.file.artifactId), item);
    }
    return found;
  }, [connection.engine, connection.gatewayId, taskKey, transcript]);
  return (
    <FilesContext.Provider value={{ taskKey, shown: shownStamp(connection), files }}>
      {children}
    </FilesContext.Provider>
  );
}

/** What a quote counts of an element that shows other words: the reply's own, and without its tags. */
export type Counted = { "data-counted": string; "data-counted-untagged"?: string };

export function ReplyFileLink({
  url,
  label = "",
  counted,
  after = "",
  children,
}: {
  url: string;
  label?: string;
  counted: Counted;
  after?: string;
  children: ReactNode;
}) {
  const context = useContext(FilesContext);
  const open = useContext(WorkLinksContext)?.openArtifact;
  const handed = context?.files.get(url);
  if (context && handed && open) {
    const { file, sentAt } = handed;
    const { taskKey, shown } = context;
    return (
      <button
        type="button"
        className="reply-file-link"
        {...counted}
        onClick={() => open({ file, taskKey, sentAt, shown, rowId: rowOf(file) })}
      >
        <FileIcon aria-hidden="true" />
        <bdi>{file.name}</bdi>
      </button>
    );
  }

  return unhandedFileLink(url, label, children, after);
}
