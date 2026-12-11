import { describe, expect, it } from "vitest";
import {
  isHome,
  isHost,
  isName,
  isVersion,
  portOf,
  shellQuote,
  USER_PATTERN,
} from "../src/checks.ts";

describe("shellQuote", () => {
  it("makes one single-quoted word of any text", () => {
    expect(shellQuote("plain")).toBe("'plain'");
    expect(shellQuote("")).toBe("''");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("$(x) `y` \\ \n *")).toBe("'$(x) `y` \\ \n *'");
    expect(shellQuote("''")).toBe(`''\\'''\\'''`);
  });
});

describe("the patterns", () => {
  it("take a host alias, never an option, a pattern or a space", () => {
    for (const ok of ["studio", "build-box_2", "box.example.com", "_lab", "a".repeat(253)]) {
      expect(isHost(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "-oProxyCommand=x",
      "a*",
      "a?",
      "!a",
      "a b",
      "a;b",
      "a$b",
      "a'b",
      "a\nb",
      "a/b",
      "a@b",
      "a:b",
      "a".repeat(254),
      "1234",
      "0",
    ]) {
      expect(isHost(bad), bad).toBe(false);
    }
  });

  it("take a name as an alias or user@host", () => {
    expect(isName("studio")).toBe(true);
    expect(isName("sam@studio")).toBe(true);
    expect(isName("_svc.x-1@box.example.com")).toBe(true);
    for (const bad of [
      "@studio",
      "sam@",
      "a@b@c",
      "-l@studio",
      "1sam@studio",
      "sam@-x",
      "al i@studio",
      `${"u".repeat(33)}@studio`,
    ]) {
      expect(isName(bad), bad).toBe(false);
    }
    expect(USER_PATTERN.test("u".repeat(32))).toBe(true);
  });

  it("take a port from 1 to 65535 written plainly", () => {
    expect(portOf("22")).toBe(22);
    expect(portOf("65535")).toBe(65535);
    for (const bad of ["0", "022", "65536", "99999", "-1", "22 ", "2e3", ""])
      expect(portOf(bad), bad).toBeNull();
  });

  it("take a home folder of plain parts only", () => {
    for (const ok of ["/srv/sam", "/var/people/sam", "/var/lib/svc-1", "/srv/a.b_c", "/x"])
      expect(isHome(ok), ok).toBe(true);
    for (const bad of [
      "",
      "/",
      "home/sam",
      "/srv/sam/",
      "/srv/a'b",
      "/srv/a\nb",
      "/srv/a$b",
      "/srv/a b",
      "/srv/a\\b",
      "/srv/../root",
      "/srv/./x",
      "/srv//x",
      `/${"a".repeat(64)}/${"b".repeat(64)}/${"c".repeat(64)}/${"d".repeat(64)}`,
    ]) {
      expect(isHome(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("take a release's version", () => {
    for (const ok of ["1.2.3", "0.40.1-beta.2", "10.0.0+build.7"])
      expect(isVersion(ok), ok).toBe(true);
    for (const bad of [
      "",
      "1.2",
      "v1.2.3",
      "1.2.3 ",
      "1.2.3-",
      "1.2.3;rm",
      "source",
      `1.2.3-${"a".repeat(60)}`,
    ]) {
      expect(isVersion(bad), bad).toBe(false);
    }
  });
});
