// What Metro gives a module beside the language: an image import, which is the
// asset's number.
declare module "*.png" {
  const asset: number;
  export default asset;
}

declare module "clawtrate-desktop-view" {
  const html: string;
  export default html;
}

declare module "clawtrate-page-host" {
  const html: string;
  export default html;
}

// Expo's bundler writes each `EXPO_PUBLIC_` setting the build was given into the app, where this
// exact spelling reads it.
declare const process: {
  env: { EXPO_PUBLIC_CLAWTRATE_PUSH_URL?: string; EXPO_PUBLIC_CLAWTRATE_BRIEFS?: string };
};
