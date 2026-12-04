import ExpoModulesCore
import WebKit

struct ApprovalPage: Record {
  @Field var link: URL?
  @Field var callbackOrigin: URL?
}

public final class ClawtrateT3ApprovalModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateT3Approval")

    View(ClawtrateT3ApprovalView.self) {
      Events("onReturn", "onLoadFailed")
      Prop("page") { (view, page: ApprovalPage) in
        view.open(page)
      }
      Prop("light") { (view, light: Bool) in
        view.overrideUserInterfaceStyle = light ? .light : .dark
      }
    }
  }
}

final class ClawtrateT3ApprovalView: ExpoView, WKNavigationDelegate {
  let onReturn = EventDispatcher()
  let onLoadFailed = EventDispatcher()
  private let browser: WKWebView
  private var initialURL: URL?
  private var callbackOrigin: URL?

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    browser = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)
    browser.isOpaque = false
    browser.backgroundColor = .clear
    browser.navigationDelegate = self
    addSubview(browser)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    browser.frame = bounds
  }

  func open(_ page: ApprovalPage) {
    callbackOrigin = page.callbackOrigin
    guard let link = page.link, initialURL != link else { return }
    initialURL = link
    browser.load(URLRequest(url: link))
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url, url.scheme == "https" || url.scheme == "http" else {
      decisionHandler(.cancel)
      return
    }
    if let target = callbackOrigin,
       url.scheme == target.scheme, url.host == target.host, (url.port ?? 80) == (target.port ?? 80) {
      // Stop the navigation before the network. Only a top-level GET can be handed to the attempt.
      decisionHandler(.cancel)
      if action.targetFrame?.isMainFrame == true, action.request.httpMethod == "GET" {
        onReturn(["url": url.absoluteString])
      }
      return
    }
    // A link opening a new window stays within this sheet.
    if action.targetFrame == nil, action.sourceFrame.isMainFrame {
      decisionHandler(.cancel)
      webView.load(action.request)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    reportFailure(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    reportFailure(error)
  }

  private func reportFailure(_ error: Error) {
    guard (error as NSError).code != NSURLErrorCancelled else { return }
    onLoadFailed([:])
  }
}
