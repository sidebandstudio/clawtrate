import ClawtrateKit
import SwiftUI

/// The bots, each with its tasks under it. Search and New task sit in the bar along the bottom of
/// the list, on a phone and in the split alike.
struct HomeView: View {
  let core: any Core
  @Binding var selection: String?
  @State private var closed: Set<String> = []
  @State private var query = ""

  var body: some View {
    List(selection: $selection) {
      ForEach(bots) { bot in
        Section(isExpanded: expanded(bot.id)) {
          ForEach(bot.tasks) { task in
            TaskLine(task: task).tag(task.id)
          }
          Button {
            newTask(bot.id)
          } label: {
            Label("New task", systemImage: "plus")
              .font(Theme.font(15, .medium, relativeTo: .subheadline))
          }
          .accessibilityLabel("New task with \(bot.name)")
        } header: {
          BotLine(bot: bot)
        }
      }
    }
    .listStyle(.sidebar)
    .navigationTitle("Clawtrate")
    // A field of its own in the bottom bar: the system's search goes to the top of a split's list.
    .toolbar {
      ToolbarItem(placement: .bottomBar) {
        HStack(spacing: Theme.space2) {
          Image(systemName: "magnifyingglass").foregroundStyle(Theme.faint).accessibilityHidden(true)
          TextField("Search tasks", text: $query)
            .submitLabel(.search)
            .autocorrectionDisabled()
        }
        .padding(.horizontal, Theme.space3)
        .frame(maxWidth: .infinity, minHeight: Theme.tapMin)
      }
      ToolbarSpacer(.fixed, placement: .bottomBar)
      ToolbarItem(placement: .bottomBar) {
        Menu {
          ForEach(core.bots) { bot in
            Button(bot.name) { newTask(bot.id) }
          }
        } label: {
          Label("New task", systemImage: "square.and.pencil")
        }
      }
    }
  }

  private var bots: [BotRow] {
    let words = query.trimmingCharacters(in: .whitespaces)
    guard !words.isEmpty else { return core.bots }
    return core.bots.compactMap { bot in
      let tasks = bot.tasks.filter { $0.title.localizedStandardContains(words) }
      guard !tasks.isEmpty || bot.name.localizedStandardContains(words) else { return nil }
      return BotRow(
        id: bot.id, name: bot.name, job: bot.job, time: bot.time, working: bot.working,
        unread: bot.unread, tasks: tasks)
    }
  }

  private func expanded(_ id: String) -> Binding<Bool> {
    Binding { !closed.contains(id) } set: { open in
      if open { closed.remove(id) } else { closed.insert(id) }
    }
  }

  private func newTask(_ botId: String) {
    Task {
      if let key = try? await core.newTask(botId: botId) { selection = key }
    }
  }
}

/// A bot's name never gives way: its job goes first, then its time.
private struct BotLine: View {
  let bot: BotRow

  var body: some View {
    HStack(spacing: Theme.space3) {
      Text(bot.name.prefix(1))
        .font(Theme.font(17, .semibold))
        .foregroundStyle(Theme.accent)
        .frame(width: 36, height: 36)
        .background(Theme.accentSoft, in: .circle)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(bot.name)
          .font(Theme.font(17, .semibold))
          .foregroundStyle(Theme.text)
          .lineLimit(1)
          .layoutPriority(2)
        if let job = bot.job {
          Text(job).font(Theme.font(13, relativeTo: .footnote)).foregroundStyle(Theme.faint).lineLimit(1)
        }
      }
      .layoutPriority(2)
      Spacer(minLength: Theme.space2)
      RowState(working: bot.working, unread: bot.unread, time: bot.time)
    }
    .textCase(nil)
    .padding(.vertical, Theme.space1)
    .accessibilityElement(children: .combine)
  }
}

private struct TaskLine: View {
  let task: TaskRow

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Theme.space3) {
      VStack(alignment: .leading, spacing: 2) {
        Text(task.title)
          .font(Theme.font(17, task.unread ? .semibold : .regular))
          .lineLimit(1)
        if task.working {
          Text("Working…").font(Theme.font(15, relativeTo: .subheadline)).foregroundStyle(Theme.accent)
        } else if let preview = task.preview {
          Text(preview).font(Theme.font(15, relativeTo: .subheadline)).foregroundStyle(Theme.faint).lineLimit(1)
        }
      }
      Spacer(minLength: Theme.space2)
      RowState(working: false, unread: task.unread, time: task.time)
    }
    .frame(minHeight: Theme.tapMin)
    .accessibilityElement(children: .combine)
  }
}

/// A row's time at its right end, after a dot when something is unread or a bot is working.
private struct RowState: View {
  let working: Bool
  let unread: Bool
  let time: String?

  var body: some View {
    HStack(spacing: Theme.space1) {
      if unread || working {
        Circle().fill(Theme.accent).frame(width: 8, height: 8)
          .accessibilityLabel(unread ? "Unread" : "Working")
      }
      if let time {
        Text(time).font(Theme.font(13, relativeTo: .footnote)).foregroundStyle(Theme.faint)
      }
    }
    .fixedSize()
  }
}

#Preview {
  NavigationStack {
    HomeView(core: StandInCore(paired: true), selection: .constant(nil))
  }
}
