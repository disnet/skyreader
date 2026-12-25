import SkyreaderKit
import WebKit

/// Answers the reader page's requests for pictures out of the library, which keeps them.
/// The page never learns more than the picture: no session goes into it.
final class PictureHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "skyreader-picture"

  private let rkey: String
  private let library: LibraryModel
  private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

  init(rkey: String, library: LibraryModel) {
    self.rkey = rkey
    self.library = library
  }

  func webView(_ webView: WKWebView, start request: any WKURLSchemeTask) {
    guard let url = request.request.url, let source = PictureSource(url) else {
      return request.didFailWithError(URLError(.badURL))
    }
    let id = ObjectIdentifier(request)
    running[id] = Task { [library, rkey, weak self] in
      let picture = await library.picture(source, in: rkey)
      // Answering one the page has given up on is an error.
      guard !Task.isCancelled, let self, running.removeValue(forKey: id) != nil else { return }
      guard let picture else { return request.didFailWithError(URLError(.resourceUnavailable)) }
      request.didReceive(
        URLResponse(
          url: url, mimeType: picture.type, expectedContentLength: picture.data.count,
          textEncodingName: nil))
      request.didReceive(picture.data)
      request.didFinish()
    }
  }

  func webView(_ webView: WKWebView, stop request: any WKURLSchemeTask) {
    running.removeValue(forKey: ObjectIdentifier(request))?.cancel()
  }
}
