export const DESKTOP_WORDS = {
  off: "Not set up",
  settingUp: "Setting up",
  setupLine: "Press to show this computer's screen here. Turns on screen viewing on the gateway.",
  signInLine: "Shows this computer's screen while your bots work.",
  needsLogin: "Needs its login",
  notSignedIn: "Not signed in",
  accountHint: "the short name you log in with",
  password: "Password",
  notNow: "Not now",
  signIn: "Sign in",
  accountRefused: "That account name or password didn't work.",
  passwordRefused: "That password didn't work.",
};

export function desktopSignInBody(name: string, passwordOnly: boolean): string {
  return passwordOnly
    ? `${name} asks for its screen-sharing password before it shares its screen. It stays on this device.`
    : `${name} asks for a login before it shares its screen. It goes only to the gateway, and Clawtrate stores it nowhere but this device.`;
}

export const desktopAccountLabel = (name: string) => `Account name on ${name}`;
