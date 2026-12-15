// A link in a bot's words never reads a path. Only an exact reference to a file the
// engine already handed this task may open the reader, with the row's own identity: the engine
// points a saved reply's link to a file in the bot's folder at that file. Any other file link is
// the bot's words alone, with no card and nothing to press.
import { type ConnectionState, type Transcript } from "@clawtrate/core";
import { createContext, useContext, useMemo, type ReactNode } from "react";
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

  return <>{children}</>;
}
