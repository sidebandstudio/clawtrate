// The public keys an update feed's signature is checked against (Ed25519, SPKI PEM). A signature by
// any one of them is taken, so a new key is added here before the feed is signed with it.
// The first signs the feeds. The second is a spare, so updates can go on if the first is ever lost.
export const UPDATE_KEYS: readonly string[] = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAI0uuwTIWBmSsmnOkEr2n29q10RrY+6lIOAnZJ27TqSM=
-----END PUBLIC KEY-----
`,
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA/fa1k3czkiu2V5u0Wyr+N0u9uvOa97Z8OYRMaErDxI0=
-----END PUBLIC KEY-----
`,
];
