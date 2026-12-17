import XCTest

/// The app on its stand-in core: each check is one of the moves CI films (ios-native.yml).
@MainActor
final class ClawtrateUITests: XCTestCase {
  private let lastWords = "That's everything up to today."
  private let placeholder = "Open a task to see its conversation here."

  override func setUp() {
    continueAfterFailure = false
  }

  private func launch(paired: Bool = true) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = paired ? ["-standInCore"] : ["-standInCore", "-unpaired"]
    app.launch()
    return app
  }

  /// A row or element whose spoken label starts with `words`.
  private func element(_ app: XCUIApplication, _ words: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", words))
      .firstMatch
  }

  /// The list beside the conversation: an open Duo or an iPad.
  private func isSplit(_ app: XCUIApplication) -> Bool {
    app.staticTexts[placeholder].waitForExistence(timeout: 2)
  }

  private func open(_ app: XCUIApplication, _ task: String) -> XCUIElement {
    let row = element(app, task)
    XCTAssert(row.waitForExistence(timeout: 10), "\(task) on Home")
    row.tap()
    let field = composer(app)
    XCTAssert(field.waitForExistence(timeout: 5), "the composer")
    return field
  }

  private func composer(_ app: XCUIApplication) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: "composer").firstMatch
  }

  private func transcript(_ app: XCUIApplication) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: "transcript").firstMatch
  }

  private func lastMessage(_ app: XCUIApplication) -> XCUIElement {
    transcript(app).staticTexts[lastWords]
  }

  /// On screen and above the composer, not under it, once a move such as the keyboard's has ended.
  private func assertInView(_ app: XCUIApplication, _ element: XCUIElement, _ what: String) {
    XCTAssert(element.waitForExistence(timeout: 5), "\(what) exists")
    let settled = expectation(
      for: NSPredicate { _, _ in
        element.isHittable && element.frame.maxY <= self.composer(app).frame.minY + 1
      }, evaluatedWith: nil)
    wait(for: [settled], timeout: 3)
  }

  func testPairsWithACode() {
    let app = launch(paired: false)
    let field = app.textFields["setup-code"]
    XCTAssert(field.waitForExistence(timeout: 10))
    field.tap()
    field.typeText("123")
    app.buttons["Connect"].tap()
    XCTAssert(element(app, "That isn't a setup code").waitForExistence(timeout: 5))
    field.typeText("456789")
    app.buttons["Connect"].tap()
    XCTAssert(element(app, "Juniper").waitForExistence(timeout: 5), "Home after pairing")
  }

  func testOpensATaskAndSwipesBack() throws {
    let app = launch()
    try XCTSkipIf(isSplit(app), "Swipe-back is the stack's, on a phone or a folded Duo")
    // An unread task: opening it marks it read, which changes the list while the page moves in.
    _ = open(app, "Battery chemistry survey")
    Thread.sleep(forTimeInterval: 1.5)
    XCTAssert(app.navigationBars["Battery chemistry survey"].exists, "the task stays open")
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
    edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
    XCTAssert(app.navigationBars["Clawtrate"].waitForExistence(timeout: 5), "Home after the swipe")
    XCTAssert(app.navigationBars["Battery chemistry survey"].waitForNonExistence(timeout: 5))
  }

  func testOpensTheLongTaskAtItsEnd() {
    let app = launch()
    _ = open(app, "Release notes")
    assertInView(app, lastMessage(app), "the last of 500 messages")
  }

  func testTimesOpeningTheLongTask() {
    let app = launch()
    let split = isSplit(app)
    let options = XCTMeasureOptions()
    options.invocationOptions = [.manuallyStart, .manuallyStop]
    options.iterationCount = 5
    // The clock includes XCUITest's own taps and queries; the signpost is the app's own time, from
    // the task's screen appearing to its newest message on screen (ConversationView.swift).
    let opening = XCTOSSignpostMetric(
      subsystem: "dev.clawtrate.mobile", category: "conversation", name: "Open task")
    measure(metrics: [XCTClockMetric(), opening], options: options) {
      let row = element(app, "Release notes")
      XCTAssert(row.waitForExistence(timeout: 10))
      startMeasuring()
      row.tap()
      XCTAssert(lastMessage(app).waitForExistence(timeout: 10))
      stopMeasuring()
      // Another task in between, so the next round loads the long one afresh.
      if !split { app.navigationBars.buttons.element(boundBy: 0).tap() }
      _ = open(app, "Plan the beta")
      if !split { app.navigationBars.buttons.element(boundBy: 0).tap() }
      XCTAssert(lastMessage(app).waitForNonExistence(timeout: 5))
    }
  }

  func testSendsStreamsAndStops() {
    let app = launch()
    let field = open(app, "Plan the beta")
    field.tap()
    field.typeText("Plan my week")
    app.buttons["Send"].tap()
    XCTAssert(app.buttons["Stop"].waitForExistence(timeout: 5), "Stop while the reply streams")
    let reply = transcript(app).staticTexts
      .matching(NSPredicate(format: "label BEGINSWITH 'Here is a plan'")).firstMatch
    XCTAssert(reply.waitForExistence(timeout: 5), "the reply's first words")
    let early = reply.label.count
    Thread.sleep(forTimeInterval: 0.8)
    XCTAssertGreaterThan(reply.label.count, early, "the reply grows")
    app.buttons["Stop"].tap()
    XCTAssert(app.staticTexts["You stopped this run."].waitForExistence(timeout: 5))
    XCTAssert(app.buttons["Send"].exists)
    XCTAssertFalse(app.buttons["Stop"].exists)
    let stopped = reply.label
    Thread.sleep(forTimeInterval: 0.5)
    XCTAssertEqual(reply.label, stopped, "nothing arrives after Stop")
  }

  func testSwipingDownClosesTheKeyboard() throws {
    try XCTSkipIf(
      UIDevice.current.userInterfaceIdiom == .pad,
      "A phone's gesture: an iPad Simulator types on the Mac's keyboard, with none on screen")
    let app = launch()
    let field = open(app, "Release notes")
    assertInView(app, lastMessage(app), "the last message")
    field.tap()
    XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard")
    assertInView(app, lastMessage(app), "the last message over the keyboard")
    let transcript = transcript(app)
    transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
      .press(
        forDuration: 0.05,
        thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)),
        withVelocity: .fast, thenHoldForDuration: 0)
    XCTAssert(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "the keyboard closed")
  }

  func testSplitKeepsTheListBesideTheConversation() throws {
    let app = launch()
    try XCTSkipUnless(isSplit(app), "The split is for an open Duo or an iPad")
    _ = open(app, "Release notes")
    let task = element(app, "Plan the beta")
    // The conversation scrolls under a floating list, so its composer marks where it starts.
    let conversation = composer(app).frame.minX
    XCTAssert(lastMessage(app).waitForExistence(timeout: 5))
    XCTAssert(task.isHittable, "the list stays")
    XCTAssertLessThanOrEqual(task.frame.maxX, conversation, "the list is beside the conversation")
    let window = app.windows.firstMatch.frame
    let newTask = app.buttons["New task"]
    let search = app.textFields["Search tasks"]
    for (control, name) in [(newTask, "New task"), (search, "Search")] {
      XCTAssert(control.waitForExistence(timeout: 5), name)
      XCTAssertGreaterThan(control.frame.midY, window.minY + window.height * 0.8, "\(name) at the bottom")
      XCTAssertLessThanOrEqual(control.frame.maxX, conversation, "\(name) in the list's column")
    }
  }
}
