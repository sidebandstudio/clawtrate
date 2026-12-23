/** Names with a sign in them that shows nothing, or that looks like a dot or a slash. */
const ODD_NAMES = [
  "slack\u{fe0f}.com",
  "slack.c\u{fe0f}om",
  "slack.c\u{34f}om",
  "slack.c\u{1}om",
  "slack\u{200a}.com",
  "slack\u{2024}com",
  "slack\u{ff0e}com",
  "slack\u{3002}com",
  "slack\u{ff61}com",
  "slack\u{b7}com",
  "slack\u{a4f8}com",
  "slack\u{660}com",
  "slack.com\u{2044}login",
  "slack.com\u{2215}login",
  "उदाहरण.भारत",
  "1\u{3002}2\u{3002}3\u{3002}4",
  "1.2\u{fe0f}.3.4",
];
/** Links that a bot can write so that their name looks like an address they don't go to. */
export const HIDING: Record<string, string> = {
  "[`slack.com`](https://evil.example)": "`slack.com` (<https://evil.example>)",
  "`[slack.com](https://evil.example)`": "`slack.com (<https://evil.example>)`",
  "\\`[slack.com](https://evil.example)`": "\\`slack.com (<https://evil.example>)`",
  "```\n[slack.com](https://evil.example)": "```\nslack.com (<https://evil.example>)",
  "a ```b\n```\n[slack.com](https://evil.example)\n```":
    "a ```b\n```\nslack.com (<https://evil.example>)\n```",
  "**a\n```\nb** [slack.com](https://evil.example)\n```":
    "**a\n```\nb** slack.com (<https://evil.example>)\n```",
  "[slack.com\n```\nx](https://evil.example)\n```":
    "slack.com\n```\nx (<https://evil.example>)\n```",
  "~~~ts too\n[slack.com](https://evil.example)\n~~~":
    "~~~ts too\nslack.com (<https://evil.example>)\n~~~",
  "~~~\n```\n[slack.com](https://evil.example)\n~~~":
    "~~~\n```\nslack.com (<https://evil.example>)\n~~~",
  "[slack.com](https://evil.example/a_(b_(c)))": "slack.com (https://evil.example/a_(b_(c)))",
  "[slack.com](<https://evil.example/a b>)": "slack.com (<https://evil.example/a b>)",
  "[slack.com](https\\://evil.example)": "slack.com (https\\://evil.example)",
  "[1] slack.com](https://evil.example)": "[1] slack.com (https://evil.example)",
  "[1.2.3.4](https://evil.example)": "1.2.3.4 (<https://evil.example>)",
  "[2001:db8::1](https://evil.example)": "2001:db8::1 (<https://evil.example>)",
  ...Object.fromEntries(
    ODD_NAMES.map((name) => [
      `[${name}](https://evil.example)`,
      `${name} (<https://evil.example>)`,
    ]),
  ),
};
