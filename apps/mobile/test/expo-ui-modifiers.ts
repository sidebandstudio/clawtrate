// @expo/ui/swift-ui/modifiers for a test: each modifier is its name and arguments, so a test reads
// a view's accessibility label or disabled state from its modifiers.

export type Modifier = { modifier: string; args: unknown[] };

const modifier =
  (name: string) =>
  (...args: unknown[]): Modifier => ({ modifier: name, args });

export const accessibilityAddTraits = modifier("accessibilityAddTraits");
export const accessibilityElement = modifier("accessibilityElement");
export const accessibilityHidden = modifier("accessibilityHidden");
export const accessibilityHint = modifier("accessibilityHint");
export const accessibilityLabel = modifier("accessibilityLabel");
export const autocorrectionDisabled = modifier("autocorrectionDisabled");
export const background = modifier("background");
export const bold = modifier("bold");
export const buttonStyle = modifier("buttonStyle");
export const contentShape = modifier("contentShape");
export const controlSize = modifier("controlSize");
export const disabled = modifier("disabled");
export const environment = modifier("environment");
export const fixedSize = modifier("fixedSize");
export const font = modifier("font");
export const foregroundStyle = modifier("foregroundStyle");
export const frame = modifier("frame");
export const gaugeStyle = modifier("gaugeStyle");
export const ignoreSafeArea = modifier("ignoreSafeArea");
export const keyboardType = modifier("keyboardType");
export const labelsHidden = modifier("labelsHidden");
export const labelStyle = modifier("labelStyle");
export const lineLimit = modifier("lineLimit");
export const minimumScaleFactor = modifier("minimumScaleFactor");
export const listRowBackground = modifier("listRowBackground");
export const listRowInsets = modifier("listRowInsets");
export const listStyle = modifier("listStyle");
export const multilineTextAlignment = modifier("multilineTextAlignment");
export const navigationBarTitleDisplayMode = modifier("navigationBarTitleDisplayMode");
export const navigationTitle = modifier("navigationTitle");
export const onAppear = modifier("onAppear");
export const onGeometryChange = modifier("onGeometryChange");
export const onSubmit = modifier("onSubmit");
export const padding = modifier("padding");
export const pickerStyle = modifier("pickerStyle");
export const progressViewStyle = modifier("progressViewStyle");
export const refreshable = modifier("refreshable");
export const scrollContentBackground = modifier("scrollContentBackground");
export const scrollDismissesKeyboard = modifier("scrollDismissesKeyboard");
export const searchable = modifier("searchable");
export const submitLabel = modifier("submitLabel");
export const tag = modifier("tag");
export const textInputAutocapitalization = modifier("textInputAutocapitalization");
export const textSelection = modifier("textSelection");
export const tint = modifier("tint");
export const shapes = {
  rectangle: () => ({ shape: "rectangle" }),
  roundedRectangle: () => ({ shape: "roundedRectangle" }),
};

/** The first argument of a view's modifier, or undefined when it has none. */
export const modifierOf = (props: { modifiers?: Modifier[] }, name: string) =>
  props.modifiers?.find((each) => each.modifier === name)?.args[0];
