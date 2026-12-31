import type { ChatFile } from "@clawtrate/core";
import type { ShownStamp } from "../stamp.ts";
import type { FileSender } from "./file-sender.ts";

/** What "Open in the Work pane" on a handed-over file asks the pane to show. */
export type ArtifactRequest = {
  /** The task whose conversation drew the file: the pane opens it only for that task. */
  taskKey: string;
  file: ChatFile;
  /** When its message was sent, when the conversation knows. */
  sentAt: number | null;
  /**
   * Who sent it, where its message says: absent on a file the task's own bot handed over, null when
   * the record names no one.
   */
  sender?: FileSender | null | undefined;
  /** The gateway that drew the row: the file is read only while the host still has it. */
  shown: ShownStamp;
  /** The row's element, for "Show in chat". */
  rowId: string;
  /** The connection the file was opened on, when it was pressed: it is kept only on that one. */
  openedOn: ShownStamp;
  /** Grows with every request, so the same file asked twice opens twice. */
  nonce: number;
  /** Opened from "Sent in chat" in Files (F-635): Previous and Next follow that list. */
  list?: "files";
  /**
   * Opened at the place an answer named (#3880): a table's row as the question numbered it, the
   * heading row 1, or a PDF's page, from 1. Used once, by the reader this request opens.
   */
  at?: { row: number } | { page: number };
};

/**
 * Whether `request` belongs to the connection live now and the task open now: the same task, on
 * the very connection it was opened on (the host's target, the connection's start and the
 * gateway's name, each the same). A new connection of any kind, a reconnect included, or a gateway
 * whose name isn't known, is not where it belongs: the file is cleared and opened again with one
 * press. So another gateway at the same address never shows it, even with the same task key.
 */
export function artifactBelongs(
  request: Pick<ArtifactRequest, "taskKey" | "openedOn">,
  connection: { gatewayId: string | null; target: number; connectedAt: number | null },
  taskKey: string | null,
): boolean {
  const opened = request.openedOn;
  return (
    request.taskKey === taskKey &&
    opened.gatewayId !== null &&
    opened.gatewayId === connection.gatewayId &&
    opened.target === connection.target &&
    opened.connectedAt !== null &&
    opened.connectedAt === connection.connectedAt
  );
}
