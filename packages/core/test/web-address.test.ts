// A web address before a bot may open it: which site it leads to, and how a long one is cut. The
// site is the platform's own reading (`URL`), whatever the address looks like.
import { describe, expect, it } from "vitest";
import { cutEnd, cutMiddle, shortAddress, webAddress } from "../src/web-address.ts";

const whole = (text: string) => {
  const address = webAddress(text);
  return address && `${address.before}${address.site}${address.after}`;
};

describe("#4904: the site a web address leads to", () => {
  it.each([
    ["as it stands", "https://example.com/beds", "example.com", "https://example.com/beds"],
    ["no path", "https://example.com", "example.com", "https://example.com"],
    ["a www, as part of it", "https://www.example.com/", "www.example.com", null],
    ["a port of its own", "https://example.com:8443/a", "example.com:8443", null],
    [
      "the usual port, left out",
      "https://example.com:443/a",
      "example.com",
      "https://example.com/a",
    ],
    ["upper case", "HTTPS://Example.COM/Beds?A=B", "example.com", "https://example.com/Beds?A=B"],
    ["a name before an @", "https://example.com@example.org/a", "example.org", null],
    ["a name and password", "https://example.com:443@example.org", "example.org", null],
    ["an @ after the host", "https://example.com/@example.org", "example.com", null],
    ["an @ after a backslash", "https://example.com\\@example.org", "example.com", null],
    ["an @ in the query", "https://example.com?to=a@example.org", "example.com", null],
    ["one slash", "https:/example.com/a", "example.com", "https://example.com/a"],
    ["a number for a host", "http://0x7f.1/", "127.0.0.1", "http://127.0.0.1/"],
    ["an IPv6 host", "http://[::1]:3000/", "[::1]:3000", null],
  ])("%s", (_, text, site, shown) => {
    expect(webAddress(text)?.site).toBe(site);
    expect(whole(text)).toBe(shown ?? text);
    // What is shown leads where the address itself does.
    expect(String(new URL(whole(text)!))).toBe(String(new URL(text)));
  });

  it("letters outside plain ASCII show in their plain form, in the site and in the address", () => {
    // The first letter is Cyrillic.
    expect(webAddress("https://\u0435xample.com/a")?.site).toBe("xn--xample-2of.com");
    expect(whole("https://\u0435xample.com/a")).toBe("https://xn--xample-2of.com/a");
    expect(webAddress("https://b%C3%BCcher.example/")?.site).toBe("xn--bcher-kva.example");
    // Another way to write the same letters leads to the same site.
    expect(webAddress("https://\uff45xample.com")?.site).toBe("example.com");
    // Before the @ they are written as the address sends them, so they can't reorder the site.
    expect(whole("https://\u05d0@example.com/")).toBe("https://%D7%90@example.com/");
  });

  it("characters that don't show in the host are no part of the site", () => {
    expect(whole("https://exam\u00adple.com/a")).toBe("https://example.com/a");
    expect(whole(" https://exam\n\tple.com/a\n ")).toBe("https://example.com/a");
    // A break is no part of the path either.
    expect(whole("https://example.com/a\n\nb")).toBe("https://example.com/ab");
  });

  it("what follows the site stays as asked for", () => {
    const text = "https://example.com/G\u00e4rten/a b?q=\u202ex#Top";
    expect(whole(text)).toBe(text);
  });

  it.each([
    ["words", "the planting guide"],
    ["no scheme", "example.com/a"],
    ["another scheme", "ftp://example.com/a"],
    ["no host", "https://"],
    ["a space in the host", "https://exam ple.com/"],
    ["a host cut short", "https://example.com\u2026"],
    ["a port cut short", "https://example.com:80\u2026"],
    ["a host longer than any site's name", `https://${"beds.".repeat(60)}example.com/`],
  ])("%s can't be read as an address", (_, text) => {
    expect(webAddress(text)).toBeNull();
  });

  it("#9524: an address with a very long gap is read at once", () => {
    expect(webAddress(`https://example.com/a${" ".repeat(300_000)}b`)?.site).toBe("example.com");
  });
});

describe("#4904: a long address is cut in its middle, never in its site", () => {
  const short = (text: string, max: number) => shortAddress(webAddress(text)!, max);

  it("one that fits stays whole", () => {
    expect(short("https://example.com/a?b=c", 100)).toBe("https://example.com/a?b=c");
  });

  it("a long query keeps its start and its end", () => {
    const cut = short(`https://example.com/search?q=${"seed+".repeat(100)}&page=2`, 100);
    expect(cut).toHaveLength(100);
    expect(cut).toMatch(/^https:\/\/example\.com\/search\?q=seed\+[^…]*…[^…]*&page=2$/u);
  });

  it("a very long host stays whole, with the start and the end of the rest", () => {
    const host = `${"beds.".repeat(40)}example.com`;
    const cut = short(`https://${host}/${"a".repeat(200)}/end`, 40);
    expect(cut).toMatch(/^https:\/\/beds\.[^…]*example\.com\/a+…a+\/end$/u);
    expect(cut).toContain(host);
  });

  it("a long name before an @ gives way, and the site after it doesn't", () => {
    const cut = short(`https://example.com${"-".repeat(300)}@example.org/a`, 100);
    expect(cut).toMatch(/^https:\/\/exam[^…]*…-+@example\.org\/a$/u);
    expect(cut.length).toBeLessThanOrEqual(100);
  });

  it("text is never cut inside a character or inside a character's code", () => {
    expect(cutMiddle("🌱".repeat(10), 8)).toBe("🌱🌱…🌱");
    expect(cutMiddle(`ab[U+202E]${"c".repeat(20)}`, 9)).toBe("ab…cccc");
    expect(cutMiddle("abcdef", 6)).toBe("abcdef");
  });

  it("#4918: the start of a text is cut at neither", () => {
    expect(cutEnd("🌱".repeat(10), 8)).toBe("🌱🌱🌱…");
    expect(cutEnd(`ab[U+202E]${"c".repeat(20)}`, 9)).toBe("ab…");
    expect(cutEnd("abcdef", 6)).toBe("abcdef");
    expect(cutEnd("abcdefg", 6)).toBe("abcde…");
  });
});
