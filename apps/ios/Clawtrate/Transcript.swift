import ClawtrateKit
import SwiftUI
import UIKit

/// A task's messages, oldest first, in a collection view whose rows are SwiftUI's `MessageView`.
///
/// It is UIKit for one reason: staying at the end. SwiftUI's lazy stacks place themselves by
/// estimated row heights, and on iOS 26.5 a bottom-anchored one landed short of its end, past it
/// (blank) on an iPad, or far up the task when the keyboard opened. Here the end is one rule: while
/// the newest message is in view, every layout (the keyboard, a reply growing, a new posture) ends
/// with the view at the end, inside the same animation. Otherwise nothing moves what is being read.
struct Transcript: UIViewControllerRepresentable {
  let items: [ChatItem]
  /// Called once the newest message is first on screen.
  let shown: () -> Void

  func makeUIViewController(context: Context) -> TranscriptController {
    TranscriptController(shown: shown)
  }

  func updateUIViewController(_ controller: TranscriptController, context: Context) {
    controller.show(items)
  }
}

final class TranscriptController: UICollectionViewController {
  private var items: [String: ChatItem] = [:]
  private var last: ChatItem?
  private var dataSource: UICollectionViewDiffableDataSource<Int, String>!
  /// The newest message is in view, so layout keeps it there.
  private var pinned = true
  private var shown: (() -> Void)?
  private var height: CGFloat = 0

  init(shown: @escaping () -> Void) {
    self.shown = shown
    var list = UICollectionLayoutListConfiguration(appearance: .plain)
    list.showsSeparators = false
    list.backgroundColor = .clear
    super.init(collectionViewLayout: UICollectionViewCompositionalLayout.list(using: list))
  }

  required init?(coder: NSCoder) { fatalError("Not from a storyboard") }

  override func viewDidLoad() {
    super.viewDidLoad()
    collectionView.backgroundColor = .clear
    collectionView.keyboardDismissMode = .interactive
    // Rows stay drawn below the view's edge while the keyboard and composer rise to meet them.
    collectionView.clipsToBounds = false
    collectionView.selfSizingInvalidation = .enabledIncludingConstraints
    collectionView.accessibilityIdentifier = "transcript"
    let row = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
      guard let item = self?.items[id] else { return }
      cell.contentConfiguration = UIHostingConfiguration { MessageView(item: item) }
        .margins(.horizontal, Theme.space4)
        .margins(.vertical, Theme.space2)
    }
    dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) {
      view, index, id in view.dequeueConfiguredReusableCell(using: row, for: index, item: id)
    }
  }

  func show(_ next: [ChatItem]) {
    let changed = next.filter { items[$0.id] != nil && items[$0.id] != $0 }.map(\.id)
    let sent = next.last.flatMap { $0.kind == .sent && $0.id != last?.id ? $0 : nil }
    items = Dictionary(uniqueKeysWithValues: next.map { ($0.id, $0) })
    last = next.last
    var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
    snapshot.appendSections([0])
    snapshot.appendItems(next.map(\.id))
    snapshot.reconfigureItems(changed)
    dataSource.apply(snapshot, animatingDifferences: false)
    // What you send is shown, even from far up the task.
    if sent != nil, !pinned {
      pinned = true
      UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.3) { self.toEnd() }
    }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let resized = height != 0 && height != collectionView.bounds.height
    height = collectionView.bounds.height
    guard pinned, !items.isEmpty else { return }
    if resized, UIView.inheritedAnimationDuration == 0, !UIAccessibility.isReduceMotionEnabled {
      // SwiftUI resizes the view at once for the keyboard, while the composer moves with the
      // keyboard's own curve (7) over its 0.25 s: the messages follow on the same curve.
      UIView.animate(
        withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .init(rawValue: 7 << 16)]
      ) { self.toEnd() }
    } else {
      toEnd()
    }
    if let shown, collectionView.contentSize.height > 0 {
      self.shown = nil
      shown()
    }
  }

  /// Rows near the end are measured as they come into view, which changes the content's height, so
  /// this places the last row and lays out again until the end stays put.
  private func toEnd() {
    let view = collectionView!
    for _ in 0..<4 {
      let end = max(
        -view.adjustedContentInset.top,
        view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height)
      if abs(view.contentOffset.y - end) < 0.5 { return }
      view.contentOffset.y = end
      view.layoutIfNeeded()
    }
  }

  override func scrollViewDidScroll(_ scrollView: UIScrollView) {
    // Only the person's own scrolling decides; layout's own moves don't.
    guard scrollView.isTracking || scrollView.isDecelerating else { return }
    pinned =
      scrollView.contentOffset.y + scrollView.bounds.height - scrollView.adjustedContentInset.bottom
      >= scrollView.contentSize.height - 32
  }
}
