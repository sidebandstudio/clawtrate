// A link in a bot's words never reads a path. Only an exact reference to a file the
// engine already handed this task may open the reader, with the row's own identity.
import { cleanFileName, type ConnectionState, type Transcript } from "@clawtrate/core";
import { createContext, useContext, useMemo, type ReactNode, type RefObject } from "react";
import { FileIcon } from "./icons.tsx";
import { shownStamp, type ShownStamp } from "./stamp.ts";
import { WorkLinksContext } from "./work/links.tsx";
import { handedFiles, rowOf, type Handed } from "./work/reader-steps.ts";

const PREFIX = "clawtrate://file/";
const PATH = /^(?:file:|sandbox:|[a-z]:[/\\]|(?:~|\.\.?)?[/\\])/i;

/** A machine path, or a relative file such as report.docx or out/report.docx. */
export function isFileLink(url: string): boolean {
  if (url.startsWith(PREFIX) || PATH.test(url)) return true;
  if (/^(?:[#?]|[a-z][\w+.-]*:)/i.test(url)) return false;
  return /(?:[/\\]|\.[a-z0-9]{1,16}$)/i.test(url.split(/[?#]/, 1)[0]!);
}

/** Only a file name goes in the request. Never a directory, query, fragment or second line. */
export function linkedName(url: string): string {
  if (url.startsWith(PREFIX)) return "File";
  if (/^(?:file:|sandbox:\/|\/\/)/i.test(url)) return cleanFileName(url);
  const last =
    url
      .replace(/^sandbox:/i, "")
      .split(/[?#]/, 1)[0]!
      .split(/[/\\]/)
      .at(-1) ?? "";
  try {
    return cleanFileName(decodeURIComponent(last));
  } catch {
    return cleanFileName(last);
  }
}

export const fileRequest = (name: string) =>
  "Please attach the original file" +
  (name === "File" ? "" : " “" + name + "”") +
  " here" +
  (/\.doc[mx]$/i.test(name) ? ", including its comments" : "") +
  ".";

/** Appends words to the current draft. There is no send operation on this interface. */
export type RequestFile = (name: string) => void;
type Files = {
  taskKey: string;
  shown: ShownStamp;
  files: ReadonlyMap<string, Handed>;
  ask: RefObject<RequestFile | null> | null;
};

const FilesContext = createContext<Files | null>(null);

export function ReplyFiles({
  connection,
  taskKey,
  transcript,
  ask,
  children,
}: {
  connection: ConnectionState;
  taskKey: string;
  transcript: Transcript | undefined;
  ask: Files["ask"];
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
    <FilesContext.Provider value={{ taskKey, shown: shownStamp(connection), files, ask }}>
      {children}
    </FilesContext.Provider>
  );
}

export function ReplyFileLink({ url, children }: { url: string; children: ReactNode }) {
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
        onClick={() => open({ file, taskKey, sentAt, shown, rowId: rowOf(file) })}
      >
        <FileIcon aria-hidden="true" />
        <bdi>{file.name}</bdi>
      </button>
    );
  }

  const name = linkedName(url);
  const ask = context?.ask;
  return (
    <span className="reply-path" data-testid="reply-path">
      <FileIcon aria-hidden="true" />
      <span className="reply-path-body">
        <span>{children}</span>
        <span className="reply-path-note">
          {name !== "File" && (
            <>
              <bdi>{name}</bdi>
              {" · "}
            </>
          )}
          {url.startsWith(PREFIX)
            ? "File unavailable in this task"
            : "Path only. No file attached to this link."}
        </span>
      </span>
      {ask && (
        <button type="button" className="button" data-size="sm" onClick={() => ask.current?.(name)}>
          Ask for file
        </button>
      )}
    </span>
  );
}
