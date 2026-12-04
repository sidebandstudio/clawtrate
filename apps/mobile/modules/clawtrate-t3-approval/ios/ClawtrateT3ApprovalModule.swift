import ExpoModulesCore
import WebKit

struct ApprovalPage: Record {
  @Field var link: URL?
  @Field var allowedOrigins: [URL] = []
  @Field var callbackOrigin: URL?
}

private func origin(_ scheme: String, _ host: String, _ port: Int?) -> String {
  let defaultPort = scheme == "https" ? 443 : 80
  let suffix = port.map { $0 == 0 || $0 == defaultPort ? "" : ":\($0)" } ?? ""
  return "\(scheme)://\(host.lowercased())\(suffix)"
}

private func origin(_ url: URL) -> String? {
  guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
        let scheme = parts.scheme?.lowercased(), let host = parts.host,
        parts.user == nil, parts.password == nil else { return nil }
  return origin(scheme, host, parts.port)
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
  private var callbackOrigin: String?
  private var allowedOrigins = Set<String>()

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    browser = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)
    browser.navigationDelegate = self
    addSubview(browser)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    browser.frame = bounds
  }

  func open(_ page: ApprovalPage) {
    callbackOrigin = page.callbackOrigin.flatMap(origin)
    allowedOrigins = Set(page.allowedOrigins.compactMap(origin).filter { $0.hasPrefix("https://") })
    guard let link = page.link, let destination = origin(link),
          allowedOrigins.contains(destination), initialURL != link else { return }
    initialURL = link
    browser.load(URLRequest(url: link))
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url, let destination = origin(url) else {
      decisionHandler(.cancel)
      return
    }
    let frameOrigin = action.sourceFrame.securityOrigin
    let source = origin(frameOrigin.protocol, frameOrigin.host, frameOrigin.port)
    if destination == callbackOrigin {
      // Stop the navigation before the network. Only a top-level GET can be handed to the attempt.
      decisionHandler(.cancel)
      if action.sourceFrame.isMainFrame, action.targetFrame?.isMainFrame == true,
         allowedOrigins.contains(source), action.request.httpMethod == "GET" {
        onReturn(["url": url.absoluteString, "sourceOrigin": source])
      }
      return
    }
    // A top-level page (including a new window) stays on an approval origin.
    if action.targetFrame?.isMainFrame != false, !allowedOrigins.contains(destination) {
      decisionHandler(.cancel)
      return
    }
    if action.targetFrame == nil {
      decisionHandler(.cancel)
      if action.sourceFrame.isMainFrame, allowedOrigins.contains(source) {
        webView.load(action.request)
      }
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if response.isForMainFrame {
      let destination = response.response.url.flatMap(origin)
      decisionHandler(destination.map(allowedOrigins.contains) == true ? .allow : .cancel)
    } else {
      decisionHandler(.allow)
    }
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
