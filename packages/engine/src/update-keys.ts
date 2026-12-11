// The public keys an update feed's signature is checked against (Ed25519, SPKI PEM). A signature by
// any one of them is taken, so a new key is added here before the feed is signed with it.
export const UPDATE_KEYS: readonly string[] = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAI0uuwTIWBmSsmnOkEr2n29q10RrY+6lIOAnZJ27TqSM=
-----END PUBLIC KEY-----
`,
];
