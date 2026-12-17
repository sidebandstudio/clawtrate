import ClawtrateKit
import SwiftUI
import os

/// "Open task": from a task's screen appearing to its newest message on screen, which the checks time.
let signposter = OSSignposter(subsystem: "dev.clawtrate.mobile", category: "conversation")

/// What outlives a task's screen, which is rebuilt when an iPhone Duo opens or folds. It is not
/// observed, so typing doesn't redraw the screens around the conversation.
final class Kept {
  var drafts: [String: String] = [:]
  /// The task opened last and not yet on screen.
  var opening: OSSignpostIntervalState?
}

/// A task's conversation: the transcript anchored at its end, and the composer under it.
struct ConversationView: View {
  let core: any Core
  let taskKey: String
  let task: TaskRow?
  let kept: Kept
  @State private var draft: String
  /// The newest message is in view: a growing reply or the keyboard keeps it there. Otherwise both
  /// leave what is being read where it is.
  @State private var atEnd = true
  @FocusState private var focused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(core: any Core, taskKey: String, task: TaskRow?, kept: Kept) {
    self.core = core
    self.taskKey = taskKey
    self.task = task
    self.kept = kept
    _draft = State(initialValue: kept.drafts[taskKey] ?? "")
  }

  private var chat: ChatModel? { core.chat?.taskKey == taskKey ? core.chat : nil }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .safeAreaInset(edge: .bottom, spacing: 0) { composer }
      .navigationTitle(chat?.title ?? task?.title ?? "")
      .navigationBarTitleDisplayMode(.inline)
      .onChange(of: draft) { kept.drafts[taskKey] = draft }
  }

  @ViewBuilder private var content: some View {
    if let chat, !chat.loading {
      if chat.items.isEmpty {
        Text("Your first message starts a new task with \(chat.botName).")
          .foregroundStyle(Theme.faint)
          .multilineTextAlignment(.center)
          .padding(Theme.space4)
      } else {
        transcript(chat.items)
      }
    } else {
      // The task's newest words, where its last message will be, until the rest arrives.
      VStack {
        Spacer()
        if let preview = task?.preview {
          MarkdownText(preview)
            .foregroundStyle(Theme.faint)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(.horizontal, Theme.space4)
      .padding(.vertical, Theme.space3)
      .accessibilityIdentifier("loading")
    }
  }

  // shortcut: a `scrollPosition` binding made the transcript land short of its end and go blank
  // when the keyboard opened (iOS 26.5), so the place in a long task isn't kept when an iPhone Duo
  // opens or folds; try it again on a later iOS.
  private func transcript(_ items: [ChatItem]) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: Theme.space4) {
          ForEach(items) { item in
            MessageView(item: item)
              .onAppear {
                guard let interval = kept.opening, item.id == items.last?.id else { return }
                signposter.endInterval("Open task", interval)
                kept.opening = nil
              }
          }
        }
        .padding(.horizontal, Theme.space4)
        .padding(.vertical, Theme.space3)
      }
      // What you send is shown, even from far up the task.
      .onChange(of: items.last?.id) {
        guard let last = items.last, last.kind == .sent, !atEnd else { return }
        withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(last.id, anchor: .bottom) }
      }
    }
    .defaultScrollAnchor(.bottom)
    .defaultScrollAnchor(atEnd ? .bottom : .top, for: .sizeChanges)
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Bool.self) { geometry in
      geometry.visibleRect.maxY - geometry.contentInsets.bottom >= geometry.contentSize.height - 32
    } action: { _, isAtEnd in
      atEnd = isAtEnd
    }
    .accessibilityIdentifier("transcript")
  }

  private var composer: some View {
    HStack(alignment: .bottom, spacing: Theme.space2) {
      TextField("Ask \(chat?.botName ?? "")", text: $draft, axis: .vertical)
        .lineLimit(1...6)
        .focused($focused)
        .padding(.leading, Theme.space4)
        .padding(.vertical, 11)
        .accessibilityIdentifier("composer")
      if chat?.running == true {
        RoundButton(symbol: "stop.fill", label: "Stop", enabled: true) {
          Task { try? await core.stop(taskKey: taskKey) }
        }
      } else {
        RoundButton(symbol: "arrow.up", label: "Send", enabled: canSend, action: send)
      }
    }
    .padding(Theme.space1)
    .glassEffect(in: .rect(cornerRadius: 24))
    .padding(.horizontal, Theme.space3)
    .padding(.bottom, Theme.space2)
  }

  private var canSend: Bool {
    chat?.loading == false && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private func send() {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard canSend else { return }
    draft = ""
    Task {
      do { try await core.send(text, to: taskKey) } catch { draft = text }
    }
  }
}

private struct RoundButton: View {
  let symbol: String
  let label: String
  let enabled: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 16, weight: .bold))
        .foregroundStyle(Theme.accentOn)
        .frame(width: 36, height: 36)
        .background(enabled ? Theme.accent : Theme.faint.opacity(0.4), in: .circle)
        .frame(width: Theme.tapMin, height: Theme.tapMin)
        .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
    .accessibilityLabel(label)
  }
}

private struct MessageView: View {
  let item: ChatItem

  var body: some View {
    switch item.kind {
    case .sent:
      Text(item.text)
        .foregroundStyle(Theme.accentOn)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Theme.accent, in: .rect(cornerRadius: Theme.radiusLg))
        .padding(.leading, 48)
        .frame(maxWidth: .infinity, alignment: .trailing)
    case .reply:
      if item.text.isEmpty {
        Text("…").foregroundStyle(Theme.faint).accessibilityLabel("Replying")
      } else {
        MarkdownText(item.text).frame(maxWidth: .infinity, alignment: .leading)
      }
    case .actions:
      Label(item.text, systemImage: "checklist")
        .font(Theme.font(15, relativeTo: .subheadline))
        .foregroundStyle(Theme.faint)
    case .notice:
      Text(item.text)
        .font(Theme.font(13, relativeTo: .footnote))
        .foregroundStyle(Theme.faint)
        .frame(maxWidth: .infinity)
    }
  }
}

#Preview {
  let core = StandInCore(paired: true)
  NavigationStack {
    ConversationView(core: core, taskKey: StandInCore.longTask, task: nil, kept: Kept())
  }
}
