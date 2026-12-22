// A table style's borders are read once, when the styles are, however many tables use it (#3343):
// each table merges them, base to child, then its own. The documents are made up (docx-fixtures.ts).
import { describe, expect, it, vi } from "vitest";
import type * as Xml from "../src/work/docx/xml.ts";
import { docxFiles, stylesWith, zip } from "./docx-fixtures.ts";

/** Every look for a borders setting, by the reader, from the documents read here. */
const looks = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/work/docx/xml.ts", async (load) => {
  const xml = await load<typeof Xml>();
  return {
    ...xml,
    child: ((node, name) => {
      if (name === "w:tblBorders") looks.count += 1;
      return xml.child(node, name);
    }) as typeof xml.child,
  };
});

const { readDocx } = await import("../src/work/docx/docx.ts");
type Table = Extract<Awaited<ReturnType<typeof readDocx>>["blocks"][number], { kind: "table" }>;

const styles = stylesWith(
  "",
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="table" w:styleId="Base"><w:name w:val="Base"/><w:tblPr><w:tblBorders>' +
    '<w:top w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/></w:tblBorders></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/><w:basedOn w:val="Base"/><w:tblPr><w:tblBorders>' +
    '<w:top w:val="double" w:sz="6"/><w:left w:val="dotted" w:sz="4"/></w:tblBorders></w:tblPr></w:style>',
);
const table = (own = "") =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/>${own}</w:tblPr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/>`;

describe("#3343: a table style's borders", () => {
  it("#3343: are read once for many tables, each merging base, style and its own as before", async () => {
    const read = async (tables: number) => {
      looks.count = 0;
      const body =
        table('<w:tblBorders><w:left w:val="nil"/></w:tblBorders>') + table().repeat(tables - 1);
      const doc = await readDocx(zip(docxFiles({ body, styles })));
      return {
        looks: looks.count,
        tables: doc.blocks.filter((b): b is Table => b.kind === "table"),
      };
    };
    const one = await read(1);
    const many = await read(40);
    // One more look for each table's own settings, and none more for its style's.
    expect(many.looks - one.looks).toBe(39);
    expect(many.tables).toHaveLength(40);
    expect(many.tables[0]!.borders).toEqual({
      top: { line: "double", width: 0.75 },
      insideH: { line: "solid", width: 0.5 },
      left: { line: "none", width: 0 },
    });
    for (const each of many.tables.slice(1))
      expect(each.borders).toEqual({
        top: { line: "double", width: 0.75 },
        insideH: { line: "solid", width: 0.5 },
        left: { line: "dotted", width: 0.5 },
      });
  });
});
