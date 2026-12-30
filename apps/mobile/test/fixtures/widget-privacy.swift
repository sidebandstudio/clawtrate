for choice in [nil, Data([1]), Data([0]), Data([1, 0])] {
  func read(_ account: String) -> Data? { account == "widgetWords" ? choice : nil }
  for place in [WidgetPlace.small, .medium, .large] {
    precondition(WidgetSnapshot.showsWords(on: place, background: true, read: read))
    precondition(WidgetSnapshot.showsWords(on: place, accented: true, read: read))
  }
  let activity = WidgetSnapshot.showsWords(read: read)
  for place in [WidgetPlace.circular, .rectangular, .inline] {
    precondition(WidgetSnapshot.showsWords(on: place, background: true, read: read) == activity)
    precondition(WidgetSnapshot.showsWords(on: place, accented: true, read: read) == activity)
  }
  precondition(WidgetSnapshot.showsWords(on: .small, background: false, read: read) == activity)
  print(activity ? "All" : "Home Screen only")
}

var saved: Data? = Data([1])
func read(_ key: String) -> Data? { key == "widgetWords" ? saved : nil }
func delete(_ key: String) { if key == "widgetWords" { saved = nil } }
precondition(!WidgetSnapshot.saveWords(false, write: { _, _ in }, read: read, delete: delete))
precondition(!WidgetSnapshot.saveWords(false, write: { _, _ in saved = nil }, read: read, delete: delete))
precondition(WidgetSnapshot.saveWords(false, write: { _, data in saved = data }, read: read, delete: delete))
precondition(saved == Data([0]) && !WidgetSnapshot.showsWords(read: read))

func readBeforeWrite(_ key: String) -> Data? { saved == Data([1]) ? nil : read(key) }
let enabled = WidgetSnapshot.saveWords(true, write: { _, data in saved = data },
  read: readBeforeWrite, delete: delete)
precondition(!enabled && saved == Data([0]), "An unconfirmed opt-in must not expose words")
let failed = WidgetSnapshot.saveWords(true, write: { _, data in
  if data == Data([0]) { throw CocoaError(.fileWriteUnknown) }
  saved = data
}, read: readBeforeWrite, delete: delete)
precondition(!failed && saved == nil)
