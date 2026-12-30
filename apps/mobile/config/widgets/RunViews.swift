import SwiftUI

extension RunState {

  var label: String {
    switch self {
    case .working: "Working"
    case .needsYou: "Needs you"
    case .done: "Done"
    case .stopped: "Stopped"
    case .failed: "Failed"
    }
  }

  var symbol: String {
    switch self {
    case .working: "ellipsis"
    case .needsYou: "questionmark"
    case .done: "checkmark"
    case .stopped: "stop.fill"
    case .failed: "exclamationmark"
    }
  }

  /// A bot at work speaks in its own colour; the others in the app's.
  var tone: String {
    switch self {
    case .working: "tint"
    case .needsYou: "warn"
    case .done: "good"
    case .stopped: "quiet"
    case .failed: "bad"
    }
  }
}

/// One bot's work as the Live Activity and "Working now" show it. The names and the face are read
/// on the phone: only the state and its start come through Apple.
struct BotRun: Identifiable {
  let id: String
  var name = "A bot"
  /// The task's name, unless it is the bot's main task.
  var task: String?
  var face: BotScene?
  var tint = "green"
  var state = RunState.working
  var since = Date()
  /// The phone has not heard for hours, so a running clock would be a guess.
  var stale = false
  var asOf: Date?
  var expires: Date?
  var asking: Bool { !stale && state == .needsYou }
  var label: String { stale ? "Out of date" : state.label }
  var tone: String { stale ? "quiet" : state.tone }
  var lastHeard: String? {
    guard stale, let asOf else { return nil }
    return "As of " + asOf.formatted(date: .omitted, time: .shortened)
  }
  var url: URL?

  func ink(dark: Bool, plain: Bool = false) -> WidgetInk {
    WidgetInk(tint: tint, dark: dark, plain: plain)
  }
}

struct RunFace: View {
  let run: BotRun
  let ink: WidgetInk

  var body: some View {
    Group {
      if run.stale {
        Image(systemName: "clock").resizable().scaledToFit().foregroundStyle(ink.color("quiet"))
      } else if let face = run.face, ink.plain {
        // A tinted Home Screen keeps only how opaque a thing is, which makes a face a blob: so
        // bright parts are drawn solid and dark ones left open.
        ink.color("plain").scaleEffect(1.5).aspectRatio(1, contentMode: .fit).mask {
          BotFace(scene: face).background(Color.black.scaleEffect(1.5)).compositingGroup()
            .luminanceToAlpha()
        }
      } else if let face = run.face {
        BotFace(scene: face)
      } else {
        // A bot with a picture of its own has no creature to draw.
        GeometryReader { space in
          let side = min(space.size.width, space.size.height)
          Image(systemName: run.state.symbol).font(.system(size: side * 0.42, weight: .bold))
            .frame(width: side, height: side)
            .foregroundStyle(ink.color(run.tone)).background(ink.badge, in: Circle())
        }
        .aspectRatio(1, contentMode: .fit)
      }
    }
    .accessibilityElement(children: .ignore).accessibilityLabel(run.label)
  }
}

/// How long a bot has worked, or how it stands.
struct RunStanding: View {
  let run: BotRun
  let ink: WidgetInk
  var size = 15.0
  var centred = false

  var body: some View {
    Group {
      if run.state == .working, !run.stale {
        Text(run.since, style: .timer).monospacedDigit()
          .multilineTextAlignment(centred ? .center : .trailing)
      } else {
        Text(run.label)
      }
    }
    .font(.custom("Figtree-SemiBold", size: size))
    .foregroundStyle(ink.color(run.tone))
    .lineLimit(1)
  }
}

private struct RunNames: View {
  let run: BotRun
  let ink: WidgetInk
  var size = 17.0
  /// Whether the state is in words beside the names already.
  var said = true

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(run.name).font(.custom("Figtree-SemiBold", size: size))
        .foregroundStyle(ink.color("plain"))
      if let line = run.lastHeard ?? run.task ?? (said && run.state != .working ? nil : run.label) {
        Text(line).font(.custom("Figtree-Medium", size: size - 3))
          .foregroundStyle(ink.color("quiet"))
      }
    }
    .lineLimit(1).privacySensitive()
  }
}

/// A run's Live Activity on the Lock Screen, and the same under an open Dynamic Island.
struct RunBanner: View {
  let run: BotRun
  let ink: WidgetInk

  var body: some View {
    HStack(spacing: 14) {
      RunFace(run: run, ink: ink).frame(width: 58, height: 58)
      RunNames(run: run, ink: ink, size: 18, said: !run.asking).layoutPriority(1)
      Spacer(minLength: 8)
      if run.asking {
        Text("Answer").font(.custom("Figtree-SemiBold", size: 15))
          .foregroundStyle(ink.plain ? ink.color("plain") : WidgetInk.hex(0x332105))
          .padding(.horizontal, 15).padding(.vertical, 8)
          .background(ink.plain ? ink.card : WidgetInk.hex(0xF0B45A), in: Capsule())
      } else {
        RunStanding(run: run, ink: ink, size: run.state == .working && !run.stale ? 26 : 16)
          .frame(maxWidth: 104, alignment: .trailing)
      }
    }
  }
}

/// "Working now" on the Home Screen: small, medium or large.
struct RunBoard: View {
  let runs: [BotRun]
  /// Whoever keeps the empty widget company.
  let idle: BotRun?
  let small: Bool
  let rows: Int
  let dark: Bool
  let plain: Bool

  private var ink: WidgetInk { WidgetInk(tint: "green", dark: dark, plain: plain) }

  var body: some View {
    if runs.isEmpty {
      VStack(spacing: 8) {
        if let idle { RunFace(run: idle, ink: ink).frame(width: 64, height: 64) }
        Text("All quiet").font(.custom("Figtree-SemiBold", size: 16))
          .foregroundStyle(ink.color("plain"))
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else if small, runs.count == 1 {
      one(runs[0])
    } else if small {
      crowd(across: 2, most: 4, face: 44)
    } else if runs.count == 1 {
      RunBanner(run: runs[0], ink: runs[0].ink(dark: dark, plain: plain))
        .frame(maxHeight: .infinity)
    } else if runs.count > rows {
      crowd(across: 5, most: rows > 3 ? 15 : 5, face: 58)
    } else {
      list
    }
  }

  private func one(_ run: BotRun) -> some View {
    let ink = run.ink(dark: dark, plain: plain)
    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top) {
        RunFace(run: run, ink: ink).frame(width: 62, height: 62)
        Spacer(minLength: 0)
        if run.state == .working {
          RunStanding(run: run, ink: ink, size: 14).frame(maxWidth: 74, alignment: .trailing)
        }
      }
      Spacer(minLength: 0)
      if run.state != .working { RunStanding(run: run, ink: ink, size: 13) }
      RunNames(run: run, ink: ink)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// More bots than there are rows for stand side by side.
  private func crowd(across: Int, most: Int, face: Double) -> some View {
    let shown = Array(runs.prefix(runs.count > most ? most - 1 : most))
    let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: across)
    return LazyVGrid(columns: columns, spacing: small ? 8 : 16) {
      ForEach(shown) { run in
        let ink = run.ink(dark: dark, plain: plain)
        VStack(spacing: 2) {
          RunFace(run: run, ink: ink).frame(width: face, height: face)
          Text(run.name).font(.custom("Figtree-SemiBold", size: small ? 12 : 13))
            .foregroundStyle(ink.color(small && run.asking ? "warn" : "plain"))
            .privacySensitive()
          if !small { RunStanding(run: run, ink: ink, size: 12, centred: true) }
        }
        .lineLimit(1)
      }
      if runs.count > shown.count {
        Text("+\(runs.count - shown.count)").font(.custom("Figtree-SemiBold", size: 20))
          .foregroundStyle(ink.color("quiet"))
      }
    }
    .frame(maxHeight: .infinity)
  }

  private var list: some View {
    VStack(spacing: 0) {
      ForEach(runs) { run in
        let ink = run.ink(dark: dark, plain: plain)
        let row = HStack(spacing: 12) {
          RunFace(run: run, ink: ink).frame(width: 40, height: 40)
          RunNames(run: run, ink: ink, size: 16).layoutPriority(1)
          Spacer(minLength: 6)
          RunStanding(run: run, ink: ink).frame(maxWidth: 84, alignment: .trailing)
        }
        if let url = run.url { Link(destination: url) { row } } else { row }
        if run.id != runs.last?.id { Spacer(minLength: 4).frame(maxHeight: 14) }
      }
    }
    .frame(maxHeight: .infinity, alignment: rows > 3 ? .top : .center)
  }
}

/// "Working now" on the Lock Screen's rectangle.
struct RunLine: View {
  let runs: [BotRun]

  var body: some View {
    let ink = WidgetInk(tint: "green", dark: true, plain: true)
    let asking = runs.filter(\.asking)
    HStack(spacing: 8) {
      if let first = asking.first ?? runs.first {
        RunFace(run: first, ink: ink).frame(width: 44, height: 44)
      }
      VStack(alignment: .leading, spacing: 1) {
        Text(words(asking)).font(.custom("Figtree-SemiBold", size: 16)).widgetAccentable()
        if !runs.isEmpty && WidgetSnapshot.showsWords(read: BriefKeychain.read) {
          let shown = asking.isEmpty ? runs : asking
          Text(shown.compactMap(\.lastHeard).first ?? shown.map(\.name).joined(separator: ", "))
            .font(.custom("Figtree-Medium", size: 13)).foregroundStyle(ink.color("quiet"))
            .privacySensitive()
        }
      }
      .lineLimit(1)
      Spacer(minLength: 0)
    }
  }

  private func words(_ asking: [BotRun]) -> String {
    if runs.isEmpty { return "All quiet" }
    if asking.isEmpty {
      let current = runs.filter { !$0.stale }.count
      return current == 0 ? "Out of date" : "\(current) working"
    }
    return asking.count == 1 ? "1 needs you" : "\(asking.count) need you"
  }
}
