// The site a link's card names (#4314): the host the browser would go to, whatever its address or
// its words are written to look like, and which of a reply's links get a card.
import { describe, expect, it } from "vitest";
import { MAX_LINK_SITES, siteOf, sitesOf } from "../src/link-sites.ts";

const full = (href: string) => siteOf(href)?.full ?? null;
const shown = (href: string) => siteOf(href)?.shown ?? null;
/** The cards of links written as `[words, address]`, as the cards show them. */
const cards = (...links: [string, string][]) =>
  sitesOf(links.map(([words, href]) => ({ words, href }))).map((site) => site.shown);

describe("the site a card names", () => {
  it("#4314: is the address's host, never the user name or password before it", () => {
    expect(full("https://bank.example.com@sign-in.example.org/x")).toBe("sign-in.example.org");
    expect(full("https://bank.example.com:pw@sign-in.example.org")).toBe("sign-in.example.org");
    expect(full("https://bank.example.com%2Flogin@sign-in.example.org/")).toBe(
      "sign-in.example.org",
    );
    // A backslash ends the host, as it does in a browser.
    expect(full("https://good.example\\@bad.example")).toBe("good.example");
  });

  it("#4314: has a port only when it isn't the scheme's own, no trailing dot and no capitals", () => {
    expect(full("http://bad.example:8080/")).toBe("bad.example:8080");
    expect(full("https://bad.example:443/")).toBe("bad.example");
    expect(full("https://127.0.0.1:80/")).toBe("127.0.0.1:80");
    expect(full("HTTPS://Bad.EXAMPLE./a")).toBe("bad.example");
  });

  it("#4314: is an IP address as the browser reads it, however it is written", () => {
    expect(full("https://0x7f.1/")).toBe("127.0.0.1");
    expect(full("https://2130706433/")).toBe("127.0.0.1");
    expect(full("https://[2001:DB8::1]:8443/")).toBe("[2001:db8::1]:8443");
  });

  it("#4314: is in its own letters when each part is in one script", () => {
    expect(full("https://münchen.example/")).toBe("münchen.example");
    // As Markdown writes the same address.
    expect(full("https://m%C3%BCnchen.example/")).toBe("münchen.example");
    expect(full("https://xn--mnchen-3ya.example/")).toBe("münchen.example");
    expect(full("https://пример.example")).toBe("пример.example");
    expect(full("https://ελλάδα.example")).toBe("ελλάδα.example");
    expect(full("https://サーバー.example")).toBe("サーバー.example");
    expect(full("https://例え.example")).toBe("例え.example");
    expect(full("https://한국어.example")).toBe("한국어.example");
    expect(full("https://पानी.example")).toBe("पानी.example");
  });

  it("#4314: is in its xn-- form when a part mixes scripts or could be read as Latin letters", () => {
    // Cyrillic letters and a Latin "l"; then Cyrillic letters alone, all drawn as Latin ones.
    expect(full("https://раураl.example")).toBe("xn--l-7sba6dbr.example");
    expect(full("https://раурӏ.example")).toBe("xn--80a5abl51e.example");
    // Under an ending in the same letters it is that language's own name.
    expect(full("https://сор.рф")).toBe("сор.рф");
    // Malayalam digits drawn as "o", and a Katakana letter drawn as a slash.
    expect(full("https://g൦൦gle.example")).toBe("xn--ggle-0qna.example");
    expect(full("https://ノabc.example")).toBe("xn--abc-jn4b.example");
  });

  it("#4314: is in its xn-- form when it holds a phonetic or historic Latin letter", () => {
    // Letters drawn as "g", "a", "g", "i" and a middle dot.
    expect(full("https://\u0261oogle.example")).toBe("xn--oogle-qmc.example");
    expect(full("https://ch\u0251se.example")).toBe("xn--chse-r5b.example");
    expect(full("https://\u0262oogle.example")).toBe("xn--oogle-wmc.example");
    expect(full("https://\u0131cloud.example")).toBe("xn--cloud-m4a.example");
    expect(full("https://bank\ua78fcom.evil.example")).toBe("xn--bankcom-pk3z.evil.example");
    // The letters everyday spellings need stay as they are.
    for (const name of ["łódź", "bānk", "ə", "straße", "smørrebrød"])
      expect(full(`https://${name}.example`)).toBe(`${name}.example`);
  });

  it("#4314: never holds a sign drawn as a dot or a slash, a mark drawn onto a letter, or a character that doesn't show", () => {
    expect(full("https://good.example\u2215login.bad.example")).toMatch(
      /^good\.xn--[a-z0-9-]+\.bad\.example$/,
    );
    expect(full("https://ex\u00b7ample.example")).toBe("xn--example-wma.example");
    expect(full("https://i\u0307x.example")).toBe("xn--ix-rub.example");
    // The browser drops a zero-width space, so the site is the name without it.
    expect(full("https://a\u200bb.example")).toBe("ab.example");
  });

  it("#4314: is none for an address no browser opens, such as one with a mark that turns the text's order", () => {
    expect(siteOf("https://a\u202eb.example")).toBeNull();
    expect(siteOf("https://a%E2%80%AEb.example/")).toBeNull();
    expect(siteOf("https://")).toBeNull();
  });

  it("#4314: is none for any address but http and https", () => {
    for (const href of [
      "ftp://bad.example",
      "mailto:pip@example.com",
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/hosts",
      "sandbox:/out/report.docx",
      "clawtrate://thread/x",
      "bad.example",
      "/bad.example",
    ])
      expect(siteOf(href)).toBeNull();
  });

  it("#4314: a very long name is cut only at a dot, which shows, and keeps every last part that fits", () => {
    const long = "good.example.com.a-long-name-that-goes-on-for-a-long-while-yet.bad";
    // The dot tells it from the end of "notbad.example".
    expect(shown(`https://${long}.example/`)).toBe("….bad.example");
    expect(shown(`https://${long}.co.uk:8443/`)).toBe("….bad.co.uk:8443");
    expect(full(`https://${long}.example/`)).toBe(`${long}.example`);
    expect(shown(`https://${long}.sign-in.and.on.bad.example/`)).toBe(
      "….bad.sign-in.and.on.bad.example",
    );
    // 46 characters are shown whole, and 46 with the "…." are kept; one more is not.
    const whole = `${"a".repeat(34)}.bad.example`;
    expect(shown(`https://${whole}/`)).toBe(whole);
    const fits = `${"a".repeat(32)}.bad.example`;
    expect(shown(`https://good.${fits}/`)).toBe(`….${fits}`);
    expect(shown(`https://good.a${fits}/`)).toBe("….bad.example");
  });

  it("#4314: a registered name too long for the line is never cut", () => {
    const name = "a-registered-name-so-long-that-it-has-no-room-on-one-line.example";
    expect(shown(`https://${name}/`)).toBe(name);
    expect(shown(`https://good.example.${name}/`)).toBe(`….${name}`);
  });
});

describe("which links get a card", () => {
  it("#4314: each site gets one card, in the order of its links, opening the first of them", () => {
    expect(
      sitesOf([
        { words: "the guide", href: "https://tides.example/guide" },
        { words: "notices", href: "https://harbour.example/" },
        { words: "the guide again", href: "https://TIDES.example/guide" },
        { words: "help", href: "https://tides.example/help" },
      ]).map(({ href, shown }) => [shown, href]),
    ).toEqual([
      ["tides.example", "https://tides.example/guide"],
      ["harbour.example", "https://harbour.example/"],
    ]);
  });

  it("#4314: a link whose words are its site's name gets none, and never hides another link to that site", () => {
    expect(cards(["Tides.example", "https://tides.example/"])).toEqual([]);
    expect(
      sitesOf([
        { words: "bad.example", href: "https://bad.example/" },
        { words: "good.example", href: "https://bad.example/login" },
      ]).map(({ href, shown }) => [shown, href]),
    ).toEqual([["bad.example", "https://bad.example/login"]]);
  });

  it("#4314: a bare address that shows its own site gets none", () => {
    for (const [words, href] of [
      ["https://tides.example/guide", "https://tides.example/guide"],
      ["http://tides.example", "https://tides.example/"],
      ["tides.example/guide", "https://tides.example/guide"],
      ["HTTPS://Tides.example?day=1", "https://tides.example/?day=1"],
      ["https://tides.example#noon", "https://tides.example/#noon"],
      ["https://tides.example:443/guide", "https://tides.example/guide"],
      ["http://tides.example:80", "http://tides.example/"],
      ["https://tides.example:8443/guide", "https://tides.example:8443/guide"],
      ["https://tides.example/@pip", "https://tides.example/@pip"],
      ["https://münchen.example/", "https://m%C3%BCnchen.example/"],
    ] as [string, string][])
      expect(cards([words, href]), words).toEqual([]);
  });

  it("#4314: a bare address that doesn't show its own site keeps its card", () => {
    const at = (words: string, href: string, site: string) =>
      expect(cards([words, href]), words).toEqual([site]);
    // Something before an "@", or the site only after it.
    at(
      "https://bank.example.com@sign-in.example.org/",
      "https://bank.example.com@sign-in.example.org/",
      "sign-in.example.org",
    );
    at(
      "https://pip@sign-in.example.org/",
      "https://pip@sign-in.example.org/",
      "sign-in.example.org",
    );
    at(
      "sign-in.example.org@bank.example.com",
      "https://sign-in.example.org/",
      "sign-in.example.org",
    );
    // Another site, a part of the site, or the site as a part of another's name.
    at("https://good.example/", "https://evil.example/", "evil.example");
    at("https://tides.example/", "https://help.tides.example/", "help.tides.example");
    at("https://help.tides.example/", "https://tides.example/", "tides.example");
    at("https://evil.example.com/", "https://evil.example/", "evil.example");
    at("https://evil.example-bank.com/", "https://evil.example/", "evil.example");
    // Words before it, another scheme, or a sign that isn't one of an address's.
    at("See https://evil.example/", "https://evil.example/", "evil.example");
    at("ftp://evil.example/", "https://evil.example/", "evil.example");
    at("https://evil.example\\good", "https://evil.example/", "evil.example");
    // A port that isn't the address's, one left out, and one that only starts as it does.
    at("https://evil.example:8443/", "https://evil.example/", "evil.example");
    at("https://evil.example:80/", "https://evil.example/", "evil.example");
    at("https://evil.example/", "https://evil.example:8443/", "evil.example:8443");
    at("https://evil.example:84430/", "https://evil.example:8443/", "evil.example:8443");
    at("https://evil.example:4430/", "https://evil.example/", "evil.example");
    // A Latin letter that only looks like "g", in the words and in the address alike.
    at("https://\u0261oogle.example/", "https://\u0261oogle.example/", "xn--oogle-qmc.example");
    // Letters that only look like the site's, and a mark that turns the order of what follows.
    at("https://раураl.example/", "https://раураl.example/", "xn--l-7sba6dbr.example");
    at("https://evil.example/\u202emoc.doog", "https://evil.example/x", "evil.example");
  });

  it("#4314: a list of more sites than three gets none, but for a link whose words name another site", () => {
    const list = Array.from({ length: 12 }, (_, at): [string, string] => [
      `Source ${at + 1}`,
      `https://source-${at + 1}.example/`,
    ]);
    expect(cards(...list.slice(0, MAX_LINK_SITES))).toHaveLength(MAX_LINK_SITES);
    expect(cards(...list)).toEqual([]);
    expect(cards(...list, ["www.good.example/account", "https://bad.example/"])).toEqual([
      "bad.example",
    ]);
    // Read as the words look: a character that doesn't show, signs drawn as a dot, IP addresses.
    for (const words of [
      "bank.\u200bcom",
      "bank\u3002com",
      "bank\uff0ecom",
      "bank\uff61com",
      "bank\u2024com",
      "127.0.0.1",
      "http://127.0.0.1:8080/login",
      "[2001:db8::1]",
    ])
      expect(cards(...list, [words, "https://evil.example/"]), words).toEqual(["evil.example"]);
    // Its own address, a time and a version are none of these.
    expect(
      cards(
        ...list,
        ["127.0.0.1 status", "http://127.0.0.1/status"],
        ["[2001:DB8::1] status", "http://[2001:db8::1]/status"],
        ["Moved [10:30], version 1.2.3", "https://notes.example/"],
      ),
    ).toEqual([]);
    // The words may name the site itself, or the site its own is part of.
    expect(
      cards(
        ...list,
        ["Read docs.tides.example", "https://docs.tides.example/a"],
        ["tides.example", "https://help.tides.example/"],
        ["version 2.0, e.g. this one", "https://notes.example/"],
      ),
    ).toEqual([]);
  });
});
