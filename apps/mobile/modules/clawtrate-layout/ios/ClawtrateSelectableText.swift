import ExpoModulesCore
import UIKit

struct ClawtrateTextRun: Record {
  @Field var text: String = ""
  @Field var font: String = "Figtree-Regular"
  @Field var size: Double = 17
  @Field var lineHeight: Double = 24
  @Field var color: UIColor = .label
  @Field var backgroundColor: UIColor?
  @Field var strikethrough: Bool = false
  @Field var underline: Bool = false
  @Field var linkIndex: Int = -1
  @Field var paragraphSpacing: Double = 0
  @Field var headIndent: Double = 0
  @Field var firstLineHeadIndent: Double = 0
  @Field var blockquote: Bool = false
  @Field var rightToLeft: Bool = false
}

struct ClawtrateA11yAction: Record {
  @Field var name: String = ""
  @Field var label: String = ""
}

public final class ClawtrateSelectableTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateSelectableText")
    View(ClawtrateSelectableTextView.self) {
      Events("onQuote", "onLinkPress", "onLinkLongPress", "onContentSize", "onA11yAction")

      Prop("runs") { (view: ClawtrateSelectableTextView, runs: [ClawtrateTextRun]) in
        view.runs = runs
      }
      Prop("canQuote") { (view: ClawtrateSelectableTextView, canQuote: Bool) in
        view.canQuote = canQuote
      }
      Prop("quoteLabel") { (view: ClawtrateSelectableTextView, label: String) in
        view.quoteLabel = label
      }
      Prop("accentColor") { (view: ClawtrateSelectableTextView, color: UIColor) in
        view.accentColor = color
      }
      Prop("blockquoteColor") { (view: ClawtrateSelectableTextView, color: UIColor) in
        view.blockquoteColor = color
      }
      Prop("noWrap") { (view: ClawtrateSelectableTextView, noWrap: Bool) in
        view.noWrap = noWrap
      }
      Prop("spokenLabel") { (view: ClawtrateSelectableTextView, label: String?) in
        view.spokenLabel = label
      }
      Prop("a11yActions") { (view: ClawtrateSelectableTextView, actions: [ClawtrateA11yAction]) in
        view.a11yActions = actions
      }
      Prop("textId") { (view: ClawtrateSelectableTextView, id: String?) in
        view.textId = id
      }
    }
  }
}

/// Non-scrolling, read-only `UITextView` that lets a person long-press a word in place, extend the
/// system's selection handles across lines and paragraphs, and pick Quote beside Copy.
final class ClawtrateSelectableTextView: ExpoView, UITextViewDelegate {
  let onQuote = EventDispatcher()
  let onLinkPress = EventDispatcher()
  let onLinkLongPress = EventDispatcher()
  let onContentSize = EventDispatcher()
  let onA11yAction = EventDispatcher()

  private let textView = ReplyTextView()
  private var lastSize = CGSize.zero

  var runs: [ClawtrateTextRun] = [] {
    didSet { rebuildText() }
  }
  var canQuote = false
  var quoteLabel = "Quote"
  var accentColor: UIColor = .tintColor {
    didSet { textView.tintColor = accentColor }
  }
  var blockquoteColor: UIColor = .separator {
    didSet {
      textView.blockquoteBorderColor = blockquoteColor
      textView.setNeedsDisplay()
    }
  }
  var noWrap = false {
    didSet {
      guard noWrap != oldValue else { return }
      textView.textContainer.widthTracksTextView = !noWrap
      textView.textContainer.size = CGSize(
        width: noWrap ? CGFloat.greatestFiniteMagnitude : bounds.width,
        height: CGFloat.greatestFiniteMagnitude
      )
      reportSizeIfNeeded(force: true)
    }
  }
  var spokenLabel: String? {
    didSet { textView.accessibilityLabel = spokenLabel }
  }
  var a11yActions: [ClawtrateA11yAction] = [] {
    didSet { updateA11yActions() }
  }
  var textId: String? {
    didSet { textView.accessibilityIdentifier = textId }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isAccessibilityElement = false
    textView.delegate = self
    textView.isEditable = false
    textView.isSelectable = true
    textView.isScrollEnabled = false
    textView.backgroundColor = .clear
    textView.textContainerInset = .zero
    textView.textContainer.lineFragmentPadding = 0
    textView.dataDetectorTypes = []
    textView.linkTextAttributes = [:]
    textView.showsVerticalScrollIndicator = false
    textView.showsHorizontalScrollIndicator = false
    textView.adjustsFontForContentSizeCategory = false
    textView.textDragInteraction?.isEnabled = false
    addSubview(textView)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if noWrap {
      let fit = textView.sizeThatFits(
        CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
      textView.frame = CGRect(x: 0, y: 0, width: max(bounds.width, ceil(fit.width)), height: max(bounds.height, ceil(fit.height)))
    } else {
      textView.frame = bounds
    }
    if !textView.blockquoteRanges.isEmpty {
      textView.setNeedsDisplay()
    }
    reportSizeIfNeeded(force: false)
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    let width = noWrap ? CGFloat.greatestFiniteMagnitude : (size.width > 0 ? size.width : bounds.width)
    let fit = textView.sizeThatFits(CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
    return CGSize(width: ceil(fit.width), height: ceil(fit.height))
  }

  private func rebuildText() {
    let attributed = NSMutableAttributedString()
    var blockquoteRanges: [NSRange] = []
    var activeQuoteStart: Int?

    for run in runs {
      let location = attributed.length
      let font = UIFont(name: run.font, size: CGFloat(run.size))
        ?? UIFont.systemFont(ofSize: CGFloat(run.size))
      let paragraph = NSMutableParagraphStyle()
      let lineHeight = CGFloat(run.lineHeight)
      if lineHeight > 0 {
        paragraph.minimumLineHeight = lineHeight
        paragraph.maximumLineHeight = lineHeight
      }
      paragraph.paragraphSpacing = CGFloat(run.paragraphSpacing)
      paragraph.headIndent = CGFloat(run.headIndent)
      paragraph.firstLineHeadIndent = CGFloat(run.firstLineHeadIndent)
      if run.rightToLeft {
        paragraph.baseWritingDirection = .rightToLeft
        paragraph.alignment = .right
      }
      if noWrap {
        paragraph.lineBreakMode = .byClipping
      } else {
        paragraph.lineBreakMode = .byWordWrapping
      }

      // Match React Native's vertical centering within `lineHeight`.
      let baselineOffset = max(0, (lineHeight - font.lineHeight) / 2)
      var attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: run.color,
        .paragraphStyle: paragraph,
        .baselineOffset: baselineOffset,
      ]
      if let bg = run.backgroundColor {
        attrs[.backgroundColor] = bg
      }
      if run.strikethrough {
        attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
      }
      if run.underline {
        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      if run.linkIndex >= 0, let url = URL(string: "clawtrate-link://\(run.linkIndex)") {
        attrs[.link] = url
      }
      attributed.append(NSAttributedString(string: run.text, attributes: attrs))

      if run.blockquote {
        if activeQuoteStart == nil { activeQuoteStart = location }
      } else if let start = activeQuoteStart {
        let len = location - start
        if len > 0 { blockquoteRanges.append(NSRange(location: start, length: len)) }
        activeQuoteStart = nil
      }
    }
    if let start = activeQuoteStart {
      let len = attributed.length - start
      if len > 0 { blockquoteRanges.append(NSRange(location: start, length: len)) }
    }

    textView.attributedText = attributed
    textView.blockquoteRanges = blockquoteRanges
    textView.setNeedsDisplay()
    setNeedsLayout()
    reportSizeIfNeeded(force: true)
  }

  private func reportSizeIfNeeded(force: Bool) {
    let measureWidth: CGFloat
    if noWrap {
      measureWidth = CGFloat.greatestFiniteMagnitude
    } else {
      guard bounds.width > 0 else { return }
      measureWidth = bounds.width
    }
    let fit = textView.sizeThatFits(
      CGSize(width: measureWidth, height: CGFloat.greatestFiniteMagnitude))
    let next = CGSize(width: ceil(fit.width), height: ceil(fit.height))
    guard force || abs(next.height - lastSize.height) > 0.5
      || (noWrap && abs(next.width - lastSize.width) > 0.5)
    else { return }
    lastSize = next
    onContentSize(["width": Double(next.width), "height": Double(next.height)])
  }

  private func updateA11yActions() {
    textView.accessibilityCustomActions = a11yActions.map { item in
      UIAccessibilityCustomAction(name: item.label) { [weak self] _ in
        self?.onA11yAction(["name": item.name])
        return true
      }
    }
  }

  // MARK: - Edit menu (Quote beside Copy)

  func textView(
    _ textView: UITextView,
    editMenuForTextIn range: NSRange,
    suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard canQuote, range.length > 0 else {
      return UIMenu(children: suggestedActions)
    }
    let selected = (textView.text as NSString).substring(with: range)
    guard !selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return UIMenu(children: suggestedActions)
    }
    let quoteAction = UIAction(
      title: quoteLabel,
      image: UIImage(systemName: "quote.opening")
    ) { [weak self, weak textView] _ in
      guard let self else { return }
      self.onQuote(["start": range.location, "end": range.location + range.length])
      DispatchQueue.main.async {
        textView?.selectedTextRange = nil
        textView?.resignFirstResponder()
      }
    }
    // Place Quote directly beside Copy inside the standard edit group so both sit on the first bar.
    var inserted = false
    let updated: [UIMenuElement] = suggestedActions.map { element in
      guard !inserted, let menu = element as? UIMenu, menu.identifier == .standardEdit else {
        return element
      }
      var children = menu.children
      if let copyIdx = children.firstIndex(where: {
        ($0 as? UICommand)?.action == #selector(UIResponderStandardEditActions.copy(_:))
      }) {
        children.insert(quoteAction, at: copyIdx + 1)
      } else {
        children.insert(quoteAction, at: 0)
      }
      inserted = true
      return menu.replacingChildren(children)
    }
    return UIMenu(children: inserted ? updated : [quoteAction] + suggestedActions)
  }

  // MARK: - Links

  private func linkIndex(from url: URL) -> Int? {
    guard url.scheme == "clawtrate-link", let host = url.host, let index = Int(host) else {
      return nil
    }
    return index
  }

  @available(iOS 17.0, *)
  func textView(
    _ textView: UITextView,
    primaryActionFor textItem: UITextItem,
    defaultAction: UIAction
  ) -> UIAction? {
    if case .link(let url) = textItem.content, let index = linkIndex(from: url) {
      return UIAction { [weak self] _ in
        self?.onLinkPress(["index": index])
      }
    }
    return defaultAction
  }

  @available(iOS 17.0, *)
  func textView(
    _ textView: UITextView,
    menuConfigurationFor textItem: UITextItem,
    defaultMenu: UIMenu
  ) -> UITextItem.MenuConfiguration? {
    if case .link(let url) = textItem.content, let index = linkIndex(from: url) {
      DispatchQueue.main.async { [weak self] in
        self?.onLinkLongPress(["index": index])
      }
      return nil
    }
    return .init(menu: defaultMenu)
  }

  func textView(
    _ textView: UITextView,
    shouldInteractWith URL: URL,
    in characterRange: NSRange,
    interaction: UITextItemInteraction
  ) -> Bool {
    guard let index = linkIndex(from: URL) else { return false }
    if interaction == .invokeDefaultAction {
      onLinkPress(["index": index])
    } else if interaction == .presentActions {
      onLinkLongPress(["index": index])
    }
    return false
  }
}

private final class ReplyTextView: UITextView {
  var blockquoteBorderColor: UIColor?
  var blockquoteRanges: [NSRange] = []

  override func draw(_ rect: CGRect) {
    super.draw(rect)
    guard let color = blockquoteBorderColor, !blockquoteRanges.isEmpty else { return }
    color.setFill()
    for nsRange in blockquoteRanges {
      guard nsRange.location + nsRange.length <= (text as NSString).length,
            let start = position(from: beginningOfDocument, offset: nsRange.location),
            let end = position(from: start, offset: nsRange.length),
            let fullRange = textRange(from: start, to: end)
      else { continue }
      let topRect = self.firstRect(for: fullRange)
      let tailStart = position(from: end, offset: -1) ?? start
      let tailRange = textRange(from: tailStart, to: end) ?? fullRange
      let bottomRect = self.firstRect(for: tailRange)
      let top = min(topRect.minY, bottomRect.minY)
      let bottom = max(topRect.maxY, bottomRect.maxY)
      if top.isFinite, bottom.isFinite, bottom > top {
        let paragraph = textStorage.attribute(
          .paragraphStyle, at: nsRange.location, effectiveRange: nil) as? NSParagraphStyle
        let x = paragraph?.baseWritingDirection == .rightToLeft ? bounds.width - 2 : 0
        UIRectFill(CGRect(x: x, y: top + 2, width: 2, height: max(0, bottom - top - 4)))
      }
    }
  }
}
