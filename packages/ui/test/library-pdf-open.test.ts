// A PDF opened from Files, sent whole by the reader but drawn by none of its views: the PDF viewer
// draws it as a handed-over one, within the size a handed-over file is opened at. Every name is
// made up.
import { MAX_CHAT_FILE_BYTES } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { Unshown } from "../src/work/content.ts";
import { drawnPdf } from "../src/work/WorkspaceKind.tsx";

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

const sent = (data: Uint8Array | undefined, mimeType: string | null = "application/pdf") =>
  ({
    status: "cannot-show",
    facts: {
      name: "report.pdf",
      path: "report.pdf",
      size: data?.length ?? null,
      updatedAt: 1,
      mimeType,
    },
    limit: { code: "not-text-or-media", mimeType: null },
    ...(data ? { data } : {}),
  }) as Unshown;

describe("F-784: a PDF the reader sent whole", () => {
  it("is drawn as a handed-over PDF is", () => {
    const phase = drawnPdf("report.pdf", sent(PDF));
    expect(phase?.body).toBe("pdf");
    expect(phase?.data).toBe(PDF);
    // Named a PDF, with no type: its bytes still make it one.
    expect(drawnPdf("report.pdf", sent(PDF, null))?.body).toBe("pdf");
  });

  it("is not drawn when its bytes aren't a PDF's, or none were sent", () => {
    expect(drawnPdf("report.pdf", sent(new TextEncoder().encode("not a PDF")))).toBeNull();
    expect(drawnPdf("report.pdf", sent(undefined))).toBeNull();
    expect(drawnPdf("report.pdf", null)).toBeNull();
    expect(drawnPdf("notes.txt", sent(new TextEncoder().encode("plain"), "text/plain"))).toBeNull();
  });

  it("is not drawn past the size a handed-over file is opened at", () => {
    const large = new Uint8Array(MAX_CHAT_FILE_BYTES + 1);
    large.set(PDF);
    expect(drawnPdf("report.pdf", sent(large))).toBeNull();
    const largest = new Uint8Array(MAX_CHAT_FILE_BYTES);
    largest.set(PDF);
    expect(drawnPdf("report.pdf", sent(largest))?.body).toBe("pdf");
  });
});
