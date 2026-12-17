// F-650: a crafted Word document can neither hang nor exhaust the app. Its read in a worker ends
// on every path; every number from the file is checked before it is used; every byte inflated is
// charged as it comes; the XML's counts, depth and references are checked before anything is kept.
import {
  MAX_DOCX_CHARS,
  MAX_DOCX_READ_MS,
  MAX_DOCX_UNPACKED_BYTES,
  MAX_DOCX_XML_ATTRIBUTES,
  MAX_DOCX_XML_DEPTH,
  MAX_DOCX_XML_NODES,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOCX_WANTED_CHECK_MS,
  readDocxOffThread,
  type DocxWorker,
} from "../src/work/docx/DocxBody.tsx";
import { DocxView, pictureAddresses } from "../src/work/docx/DocxView.tsx";
import { formatNumber, intIn, readDocx, type Block } from "../src/work/docx/docx.ts";
import { parseXml, XmlRefused } from "../src/work/docx/xml.ts";
import { inflate, openZip } from "../src/work/docx/zip.ts";
import { docxFiles, para, picture, run, zip } from "./docx-fixtures.ts";

const deflate = (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes));
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

/** A worker that never answers, and what was done to it. */
function silentWorker(post?: () => void) {
  const done = { terminated: 0, posted: 0 };
  const worker: DocxWorker = {
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    postMessage: () => {
      done.posted += 1;
      post?.();
    },
    terminate: () => {
      done.terminated += 1;
    },
  };
  return { worker, done };
}

describe("a Word document's read in its worker ends on every path", () => {
  afterEach(() => vi.useRealTimers());

  it("F-650: a worker that never answers is ended at the deadline and the read fails", async () => {
    vi.useFakeTimers();
    const { worker, done } = silentWorker();
    const read = readDocxOffThread(
      new Uint8Array([1]),
      () => true,
      () => worker,
    );
    const settled = read.then(
      () => "read",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(MAX_DOCX_READ_MS - 1);
    expect(done.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe("deadline");
    expect(done.terminated).toBe(1);
  });

  it("F-650: a reader that moved on or closed ends its worker", async () => {
    vi.useFakeTimers();
    const { worker, done } = silentWorker();
    let wanted = true;
    const settled = readDocxOffThread(
      new Uint8Array([1]),
      () => wanted,
      () => worker,
    ).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(DOCX_WANTED_CHECK_MS * 3);
    expect(done.terminated).toBe(0);
    wanted = false;
    await vi.advanceTimersByTimeAsync(DOCX_WANTED_CHECK_MS);
    expect(await settled).toBe("not wanted");
    expect(done.terminated).toBe(1);
  });

  it("F-650: an error posting to it, or delivering its answer, ends it at once", async () => {
    const posting = silentWorker(() => {
      throw new Error("could not clone");
    });
    await expect(
      readDocxOffThread(
        new Uint8Array([1]),
        () => true,
        () => posting.worker,
      ),
    ).rejects.toThrow("post");
    expect(posting.done.terminated).toBe(1);
    const delivering = silentWorker();
    const read = readDocxOffThread(
      new Uint8Array([1]),
      () => true,
      () => delivering.worker,
    );
    delivering.worker.onmessageerror!(new MessageEvent("messageerror"));
    await expect(read).rejects.toThrow("message");
    expect(delivering.done.terminated).toBe(1);
  });
});

describe("a Word document's numbers are checked before use", () => {
  it("F-650: a number is a whole number in its range, or nothing", () => {
    expect(intIn("3", 0, 8)).toBe(3);
    for (const bad of ["1e400", "1.5", "-3", "9", "12px", "", "0x3", undefined])
      expect(intIn(bad, 0, 8)).toBeNull();
    // Numbering's own loops end on any number at all.
    expect(formatNumber(Number.POSITIVE_INFINITY, "lowerLetter")).toBe("Infinity");
    expect(formatNumber(-4, "upperLetter")).toBe("-4");
  });

  it("F-650: out-of-range list levels, starts and outline levels give sane lists and headings", async () => {
    const numbering = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="9"><w:lvl w:ilvl="0"><w:start w:val="1e400"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1)"/></w:lvl><w:lvl w:ilvl="1.5"><w:start w:val="-7"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/></w:lvl></w:abstractNum><w:num w:numId="9"><w:abstractNumId w:val="9"/><w:lvlOverride w:ilvl="-1"><w:startOverride w:val="99999999999"/></w:lvlOverride></w:num></w:numbering>`;
    const item = (level: string) =>
      para(
        run("item"),
        undefined,
        `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="9"/></w:numPr>`,
      );
    const body = [
      item("0"),
      item("1e9"),
      item("-3"),
      para(run("not a heading"), undefined, '<w:outlineLvl w:val="-5"/>'),
      para(run("not a heading either"), undefined, '<w:outlineLvl w:val="7.5"/>'),
      para(run("a fourth level"), undefined, '<w:outlineLvl w:val="3"/>'),
    ].join("");
    const files = docxFiles({ body, deflate }).map((file) =>
      file.name === "word/numbering.xml" ? { ...file, data: numbering } : file,
    );
    const doc = await readDocx(zip(files));
    const [list, first, second, fourth] = doc.blocks;
    expect(list?.kind === "list" && list.items.map((each) => each.label)).toEqual([
      "a)",
      "b)",
      "c)",
    ]);
    expect(first).toMatchObject({ kind: "paragraph" });
    expect(second).toMatchObject({ kind: "paragraph" });
    expect(fourth).toMatchObject({ kind: "heading", level: 4 });
  });

  it("F-650: a heading is drawn as one of the six heading elements, whatever its level says", () => {
    const blocks = [
      { kind: "heading", level: 9, content: [{ kind: "text", text: "Deep", marks: {} }] },
      { kind: "heading", level: 0, content: [{ kind: "text", text: "Zero", marks: {} }] },
    ] as unknown as Block[];
    const sections = [{ width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 }];
    const html = renderToStaticMarkup(
      createElement(DocxView, {
        doc: { blocks, notes: [], pictures: [], left: [], cut: false, sections },
      }),
    );
    expect(html).toMatch(
      /^<div class="md docx"><div class="docx-pages" style="[^"]*"><div class="docx-sheet" role="group" aria-label="Page 1 of 1" style="[^"]*"><h6>Deep<\/h6><h6>Zero<\/h6><\/div><\/div><\/div>$/,
    );
  });
});

describe("a Word document's inflation is charged as it comes", () => {
  it("F-650: what a refused entry inflated is charged, so the next entry doesn't get the whole budget again", async () => {
    // Each says 10 MiB; the first holds 20 MiB, so each read of it is refused after inflating 10.
    const tenMiB = 10 * 1_048_576;
    const zeros = new Uint8Array(2 * tenMiB);
    const archive = openZip(
      zip([
        { name: "liar", data: zeros, deflate, declaredSize: tenMiB },
        { name: "honest", data: zeros.subarray(0, tenMiB), deflate },
      ]),
    );
    expect(MAX_DOCX_UNPACKED_BYTES).toBeLessThan(4 * tenMiB);
    for (let n = 0; n < 3; n += 1) await expect(archive.read("liar")).rejects.toThrow();
    await expect(archive.read("honest")).rejects.toThrow("unpacks past the total budget");
  }, 60_000);

  it("F-650: a stream that unpacks far past its bound is stopped close to it", async () => {
    const data = deflate(new Uint8Array(64 * 1_048_576));
    let charged = 0;
    await expect(
      inflate(data, 1_048_576, (count) => {
        charged += count;
      }),
    ).rejects.toThrow("unpacks past its bound");
    expect(charged).toBeLessThan(2 * 1_048_576);
  }, 60_000);
});

describe("a Word document's XML is checked before anything is kept", () => {
  it("F-650: past its elements, its attributes or its namespaces, a part is refused", () => {
    expect(() => parseXml(`<r>${"<a/>".repeat(MAX_DOCX_XML_NODES)}</r>`)).toThrow(
      new XmlRefused("too many nodes"),
    );
    const attributes = (n: number) =>
      `<a ${Array.from({ length: n }, (_, at) => `x${at}="1"`).join(" ")}/>`;
    expect(() => parseXml(attributes(MAX_DOCX_XML_ATTRIBUTES))).not.toThrow();
    expect(() => parseXml(attributes(MAX_DOCX_XML_ATTRIBUTES + 1))).toThrow(
      new XmlRefused("too many attributes"),
    );
    let nested = "";
    for (let n = MAX_DOCX_XML_ATTRIBUTES; n >= 0; n -= 1)
      nested = `<p${n}:a xmlns:p${n}="urn:x${n}">${nested}</p${n}:a>`;
    expect(() => parseXml(nested)).toThrow(new XmlRefused("too many namespaces"));
  }, 60_000);

  it("F-650: a self-closing element past the depth is refused too", () => {
    const open = "<a>".repeat(MAX_DOCX_XML_DEPTH);
    const close = "</a>".repeat(MAX_DOCX_XML_DEPTH);
    expect(() => parseXml(`${open}${close}`)).not.toThrow();
    expect(() => parseXml(`${open}<b/>${close}`)).toThrow(new XmlRefused("too deep"));
  });

  it("F-650: a numeric reference is all digits, of a character XML allows", () => {
    expect(parseXml("<t>&#9;&#x41;&#66;</t>").children).toEqual(["\tAB"]);
    for (const bad of ["&#1;", "&#x1F;", "&#65x;", "&#xFFFE;", "&#xD800;", "&#;", "&#x;"])
      expect(() => parseXml(`<t>${bad}</t>`), bad).toThrow(XmlRefused);
  });

  it("F-650: nested fields show their stored results and never their code", async () => {
    const field = (code: string, result: string) =>
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText>${code}</w:instrText></w:r>${run(`${code} CODE`)}` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      run(result) +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    // A field inside another's code, one inside another's result, and a stray end.
    const body = para(
      run("A ") +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        field("INNER", "hidden") +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        run("outer ") +
        field("PAGE", "3") +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        run(" B"),
    );
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    const text = doc.blocks[0]?.kind === "paragraph" ? doc.blocks[0].content : [];
    expect(text).toEqual([{ kind: "text", text: "A outer 3 B", marks: {} }]);
  });
});

describe("a Word document's notes", () => {
  it("F-650: a note's picture is looked up in the note part's own relationships", async () => {
    const other = PNG.slice();
    other[other.length - 1] = 0x83;
    const notesRels =
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rPic1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/note.png"/></Relationships>';
    const files = docxFiles({
      body:
        para(run("See the note.") + '<w:r><w:footnoteReference w:id="1"/></w:r>') +
        para(picture("rPic1", "main", 4, 4)),
      media: { "image1.png": PNG },
      footnotes: `<w:footnote w:id="1">${para(picture("rPic1", "note", 4, 4))}</w:footnote>`,
      extra: [
        { name: "word/_rels/footnotes.xml.rels", data: notesRels },
        { name: "word/media/note.png", data: other },
      ],
      deflate,
    });
    const doc = await readDocx(zip(files));
    const notePicture = doc.notes[0]?.blocks[0];
    const index =
      notePicture?.kind === "paragraph" && notePicture.content[0]?.kind === "picture"
        ? notePicture.content[0].picture
        : -1;
    expect(doc.pictures[index]?.bytes).toEqual(other);
    expect(doc.pictures[0]?.bytes).toEqual(PNG);
  });
});

describe("a Word document's pictures", () => {
  it("F-650: a picture shown many times is read once, so its copies don't spend the budget", async () => {
    // Four megabytes that pack to almost nothing: read for each of 10 references, 40 would pass
    // the 32 MiB budget and the later copies would be dropped.
    const big = new Uint8Array(4 * 1_048_576);
    big.set(PNG);
    const files = docxFiles({
      body: para(Array.from({ length: 10 }, () => picture("rPic1", "again", 4, 4)).join("")),
      media: { "image1.png": big },
      deflate,
    });
    const doc = await readDocx(zip(files));
    expect(doc.pictures).toHaveLength(10);
    expect(doc.pictures.every((each) => each?.bytes.length === big.length)).toBe(true);
    expect(doc.left).toEqual([]);
  }, 60_000);
});

describe("a Word document's output, bounded as a whole", () => {
  it("F-650: list numbers count against the document's characters", async () => {
    // Each label is twenty numbers long; the body text fills the rest of the bound.
    const numbering = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1000"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${"%1".repeat(20)}"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
    const items = Array.from({ length: 2_000 }, () =>
      para(run("i"), undefined, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
    ).join("");
    const body = para(run("x".repeat(MAX_DOCX_CHARS - 10_000))) + items;
    const files = docxFiles({ body, deflate }).map((file) =>
      file.name === "word/numbering.xml" ? { ...file, data: numbering } : file,
    );
    const doc = await readDocx(zip(files));
    const labels = doc.blocks.flatMap((block) => (block.kind === "list" ? block.items : []));
    const drawn =
      MAX_DOCX_CHARS -
      10_000 +
      labels.reduce(
        (n, item) =>
          n +
          item.label.length +
          (item.content[0]?.kind === "text" ? item.content[0].text.length : 0),
        0,
      );
    expect(drawn).toBeLessThanOrEqual(MAX_DOCX_CHARS);
    expect(doc.cut).toBe(true);
  }, 60_000);

  it("F-650: a picture shown many times is one address on the page", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const picture = { type: "image/png", bytes };
    let made = 0;
    const addresses = pictureAddresses([picture, picture, null, picture], (type, data) => {
      made += 1;
      return `${type}:${data.length}`;
    });
    expect(addresses).toEqual(["image/png:3", "image/png:3", null, "image/png:3"]);
    expect(made).toBe(1);
  });
});
