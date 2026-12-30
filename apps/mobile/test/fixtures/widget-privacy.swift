for choice in [nil, Data([1]), Data([0]), Data([1, 0])] {
  func read(_ account: String) -> Data? { account == "widgetWords" ? choice : nil }
  for place in [WidgetPlace.small, .medium, .large] {
    precondition(WidgetSnapshot.showsWords(on: place, read: read))
  }
  let activity = WidgetSnapshot.showsWords(read: read)
  for place in [WidgetPlace.circular, .rectangular, .inline] {
    precondition(WidgetSnapshot.showsWords(on: place, read: read) == activity)
  }
  print(activity ? "All" : "Home Screen only")
}
