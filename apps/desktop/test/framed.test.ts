// The desktop session's lock on a bot's page drawn in a frame: a frame's document and every
// request from inside a frame are refused, whatever the address; the window's own requests
// are this lock's no concern.
import { describe, expect, it } from "vitest";
import { fromFramedPage } from "../src/main/framed.ts";

const top = { parent: null };
const framed = { parent: top };

describe("the session's lock on framed pages", () => {
  it("refuses a frame's document, whoever asks for it", () => {
    expect(fromFramedPage({ resourceType: "subFrame", frame: top })).toBe(true);
    expect(fromFramedPage({ resourceType: "subFrame", frame: null })).toBe(true);
    expect(fromFramedPage({ resourceType: "subFrame" })).toBe(true);
  });

  it("refuses every request made from inside a frame", () => {
    for (const resourceType of ["image", "stylesheet", "font", "media", "ping", "other", "xhr"])
      expect(fromFramedPage({ resourceType, frame: framed })).toBe(true);
  });

  it("refuses a request whose frame can no longer be read", () => {
    const disposed = {
      get parent(): unknown {
        throw new Error("Render frame was disposed before WebFrameMain could be accessed");
      },
    };
    expect(fromFramedPage({ resourceType: "image", frame: disposed })).toBe(true);
  });

  it("leaves the window's own requests to the rest of the filter", () => {
    expect(fromFramedPage({ resourceType: "mainFrame", frame: top })).toBe(false);
    expect(fromFramedPage({ resourceType: "script", frame: top })).toBe(false);
    expect(fromFramedPage({ resourceType: "image", frame: null })).toBe(false);
    expect(fromFramedPage({ resourceType: "image" })).toBe(false);
  });
});
