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
