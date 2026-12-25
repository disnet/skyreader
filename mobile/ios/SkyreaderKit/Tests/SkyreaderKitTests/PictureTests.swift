import Foundation
import XCTest

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The web, and Skyreader's own copies of pictures.
private final class FakeWeb: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  var pictures: [String: String] = [:]
  var isOffline = false
  private(set) var asked: [String] = []

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    try lock.withLock {
      if isOffline { throw URLError(.notConnectedToInternet) }
      let address = request.url!.absoluteString
      asked.append(address)
      let picture = pictures[address]
      let response = HTTPURLResponse(
        url: request.url!, statusCode: picture == nil ? 404 : 200, httpVersion: nil,
        headerFields: ["Content-Type": address.hasSuffix("html") ? "text/html" : "image/png"])!
      return (Data((picture ?? "").utf8), response)
    }
  }
}

@MainActor
final class PictureTests: XCTestCase {
  private var server: FakeServer!
  private var web: FakeWeb!
  private var folder: URL!

  override func setUp() async throws {
    server = FakeServer()
    web = FakeWeb()
    folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  }

  override func tearDown() async throws { try? FileManager.default.removeItem(at: folder) }

  private func open() async throws -> LibraryModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let store = try LibraryStore.open(path: folder.appendingPathComponent("l.sqlite").path)
    let model = LibraryModel(client: client, store: store, web: web)
    try await model.load()
    return model
  }

  private func files() -> Int {
    let pictures = folder.appendingPathComponent("l.sqlite-pictures").path
    return (try? FileManager.default.contentsOfDirectory(atPath: pictures).count) ?? 0
  }

  func testPicturesAreFetchedAheadAndShownOffline() async throws {
    var book = Save.sample("b")
    book.contentType = "epub"
    server.set(.sample("a"), book)
    server.texts = [
      "a": #"<p>x</p><IMG alt="" src="/one.png?a=1&amp;b=2"><img src='http://old.test/two.png'>"#
        + #"<img src="gone.png"><img src="data:image/png;base64,AA">"#,
      "b": #"<img data-epub-src="im/cover.png">"#,
    ]
    server.pictures = ["path=im/cover.png": "cover", "url=https://example.com/gone.png": "kept"]
    web.pictures = [
      "https://example.com/one.png?a=1&b=2": "one", "https://old.test/two.png": "two",
    ]
    let model = try await open()
    await model.sync()
    await model.fetchForOffline()
    let asked = web.asked.count

    web.isOffline = true
    server.isOffline = true
    let again = try await open()
    func shown(_ query: String, in rkey: String) async -> String? {
      let source = PictureSource(URL(string: "skyreader-picture://save/\(rkey)?\(query)")!)!
      return await again.picture(source, in: rkey).map { String(decoding: $0.data, as: UTF8.self) }
    }
    let one = await shown("url=https%3A%2F%2Fexample.com%2Fone.png%3Fa%3D1%26b%3D2", in: "a")
    XCTAssertEqual(one, "one")
    let two = await shown("url=http%3A%2F%2Fold.test%2Ftwo.png", in: "a")
    XCTAssertEqual(two, "two")
    let gone = await shown("url=https%3A%2F%2Fexample.com%2Fgone.png", in: "a")
    XCTAssertEqual(gone, "kept", "Skyreader's copy")
    let cover = await shown("path=im%2Fcover.png", in: "b")
    XCTAssertEqual(cover, "cover")
    let elsewhere = await shown("path=im%2Fcover.png", in: "a")
    XCTAssertNil(elsewhere)

    web.isOffline = false
    server.isOffline = false
    await again.sync()
    await again.fetchForOffline()
    XCTAssertEqual(web.asked.count, asked, "once is enough")
  }

  func testStoppedByTheConnectionItGoesOnLater() async throws {
    server.set(.sample("a"))
    server.texts = ["a": #"<img src="/one.png">"#]
    web.pictures = ["https://example.com/one.png": "one"]
    web.isOffline = true
    let model = try await open()
    await model.sync()
    await model.fetchForOffline()
    XCTAssertEqual(files(), 0)
    web.isOffline = false
    await model.fetchForOffline()
    XCTAssertEqual(files(), 1)
  }

  func testPicturesGoWithTheirSave() async throws {
    server.set(.sample("a"), .sample("b"))
    server.texts = ["a": #"<img src="/one.png">"#, "b": #"<img src="/one.png">"#]
    web.pictures = ["https://example.com/one.png": "one"]
    let model = try await open()
    await model.sync()
    await model.fetchForOffline()
    XCTAssertEqual(files(), 2)
    server.remove("a")
    model.perform(.archive(save: "b", true))
    await model.sync()
    await model.fetchForOffline()
    XCTAssertEqual(files(), 0)
  }

  func testAPictureAfterSigningOutLeavesNothing() async throws {
    server.set(.sample("a"))
    web.pictures = ["https://example.com/one.png": "one"]
    let model = try await open()
    await model.sync()
    for file in try FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    { try FileManager.default.removeItem(at: file) }
    let picture = await model.picture(.web(URL(string: "https://example.com/one.png")!), in: "a")
    XCTAssertNotNil(picture)
    XCTAssertFalse(
      FileManager.default.fileExists(
        atPath: folder.appendingPathComponent("l.sqlite-pictures").path))
  }

  func testAPageThatIsNotAPictureIsNotKept() async throws {
    server.set(.sample("a"))
    web.pictures = ["https://example.com/x.html": "<p>"]
    let model = try await open()
    await model.sync()
    let picture = await model.picture(.web(URL(string: "https://example.com/x.html")!), in: "a")
    XCTAssertNil(picture)
    XCTAssertEqual(files(), 0)
  }
}
