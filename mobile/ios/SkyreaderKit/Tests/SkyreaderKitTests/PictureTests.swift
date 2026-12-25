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
  /// What asking a host ends in.
  var trouble: [String: URLError.Code] = [:]
  private(set) var asked: [String] = []

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    try lock.withLock {
      if isOffline { throw URLError(.notConnectedToInternet) }
      let address = request.url!.absoluteString
      asked.append(address)
      if let code = trouble[request.url!.host!] { throw URLError(code) }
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
      "b": #"<img data-epub-src="im/a+b.png">"#,
    ]
    server.pictures = ["path=im/a+b.png": "cover", "url=https://example.com/gone.png": "kept"]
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
    let cover = await shown("path=im%2Fa%2Bb.png", in: "b")
    XCTAssertEqual(cover, "cover")
    let elsewhere = await shown("path=im%2Fa%2Bb.png", in: "a")
    XCTAssertNil(elsewhere)

    web.isOffline = false
    server.isOffline = false
    await again.sync()
    await again.fetchForOffline()
    XCTAssertEqual(web.asked.count, asked, "once is enough")
  }

  func testASitesIconIsFetchedOnceAndKept() async throws {
    server.set(.sample("a"), .sample("b"))
    let icon = "https://www.google.com/s2/favicons?domain=example.com&sz=64"
    let model = try await open()
    await model.sync()
    web.isOffline = true
    let none = await model.icon(of: .sample("a"))
    XCTAssertNil(none)
    XCTAssertEqual(model.artRound, 0)
    await model.sync()
    XCTAssertEqual(model.artRound, 1, "the rows ask again")

    web.isOffline = false
    web.pictures = [icon: "icon"]
    async let one = model.icon(of: .sample("a"))
    async let other = model.icon(of: .sample("b"))
    let both = await [one, other]
    XCTAssertEqual(both.map { $0?.data }, [Data("icon".utf8), Data("icon".utf8)])
    XCTAssertEqual(web.asked, [icon])

    await model.sync()
    web.isOffline = true
    let kept = await (try open()).icon(of: .sample("a"))
    XCTAssertNotNil(kept)
    var uploaded = Save.sample("c")
    uploaded.url = "upload:abc"
    let upload = await model.icon(of: uploaded)
    XCTAssertNil(upload)
  }

  func testASiteWithNoIconIsAskedOnce() async throws {
    server.set(.sample("a"), .sample("b"))
    let model = try await open()
    await model.sync()
    _ = await model.icon(of: .sample("a"))
    await model.sync()
    let none = await model.icon(of: .sample("b"))
    XCTAssertNil(none)
    XCTAssertEqual(web.asked.count, 1)
    XCTAssertEqual(model.artRound, 0)
  }

  func testACoverIsItsOwnPictureOrABooksFirst() async throws {
    var article = Save.sample("a")
    article.image = "https://example.com/one.png"
    var book = Save.sample("b")
    book.contentType = "epub"
    var plain = Save.sample("c")
    plain.contentType = "epub"
    server.set(article, book, plain)
    let image = #"<img alt="" data-epub-src="im/a&amp;b.png">"#
    server.texts = [
      "b": "<section id=\"epub-c0\">\n<div>\(image)</div></section><p>Text</p>",
      "c": "<section>\(image) Chapter one</section>",
    ]
    web.pictures = ["https://example.com/one.png": "one"]
    server.pictures = ["path=im/a&b.png": "cover"]
    let model = try await open()
    await model.sync()
    XCTAssertNil(model.coverID(of: .sample("d")))
    XCTAssertNotNil(model.coverID(of: plain))
    let first = await model.cover(of: article)
    XCTAssertEqual(first?.data, Data("one".utf8))
    let second = await model.cover(of: book)
    XCTAssertEqual(second?.data, Data("cover".utf8))
    let third = await model.cover(of: plain)
    XCTAssertNil(third)
    XCTAssertNotNil(model.coverID(of: book))
    XCTAssertNil(model.coverID(of: plain), "it has none after all")
  }

  func testCoversAreFetchedAheadAndKeptInTheArchive() async throws {
    var article = Save.sample("a")
    article.image = "https://example.com/one.png"
    server.set(article)
    web.pictures = ["https://example.com/one.png": "one"]
    let model = try await open()
    await model.sync()
    web.isOffline = true
    let none = await model.cover(of: article)
    XCTAssertNil(none)
    XCTAssertNotNil(model.coverID(of: article), "it may still come")
    web.isOffline = false
    await model.fetchForOffline()
    model.perform(.archive(save: "a", true))
    await model.sync()

    web.isOffline = true
    let kept = await (try open()).cover(of: article)
    XCTAssertEqual(kept?.data, Data("one".utf8))
    server.remove("a")
    await model.sync()
    XCTAssertEqual(files(), 0)
  }

  func testAnArchivedBooksTextIsNotFetchedForItsCover() async throws {
    var book = Save.sample("b")
    book.contentType = "epub"
    book.archivedAt = 1
    server.set(book)
    let model = try await open()
    await model.sync()
    XCTAssertNil(model.coverID(of: book))
    let none = await model.cover(of: book)
    XCTAssertNil(none)
    XCTAssertEqual(server.textsAsked, [])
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
    model.close()
    let picture = await model.picture(.web(URL(string: "https://example.com/one.png")!), in: "a")
    XCTAssertNotNil(picture)
    XCTAssertEqual(files(), 0)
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

  func testASiteInTroubleHoldsNothingUpButSkyreaderDoes() async throws {
    server.set(.sample("a"), .sample("b"))
    server.texts = [
      "a": #"<img src="https://old.test/1.png">"#, "b": #"<img src="/one.png">"#,
    ]
    server.pictures = ["url=https://old.test/1.png": "kept"]
    web.pictures = ["https://example.com/one.png": "one"]
    for code in [URLError.Code.networkConnectionLost, .serverCertificateHasBadDate] {
      web.trouble = ["old.test": code]
      let model = try await open()
      await model.sync()
      // Wi-Fi that leads nowhere: nothing is given up on.
      server.isOffline = true
      await model.fetchPictures()
      server.isOffline = false
      await model.fetchForOffline()
      XCTAssertEqual(files(), 2)
      model.close()
      try await tearDown()
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }
  }

  func testARestoredPhoneFetchesThemAgain() async throws {
    server.set(.sample("a"))
    server.texts = ["a": #"<img src="data:," srcset="/one.png 1x, /two.png 2x">"#]
    web.pictures = ["https://example.com/one.png": "one"]
    let model = try await open()
    await model.sync()
    await model.fetchForOffline()
    XCTAssertEqual(files(), 1)
    try FileManager.default.removeItem(at: folder.appendingPathComponent("l.sqlite-pictures"))
    let again = try await open()
    await again.fetchForOffline()
    XCTAssertEqual(files(), 1)
  }

  func testAPictureIsKnownByItsBytesWhenItsTypeSaysNothing() {
    func picture(_ bytes: [UInt8]) -> String? {
      Picture(
        Data(bytes),
        HTTPURLResponse(
          url: folder, statusCode: 200, httpVersion: nil,
          headerFields: ["Content-Type": "application/octet-stream"])!)?.type
    }
    XCTAssertEqual(picture([0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg")
    XCTAssertEqual(picture(Array("RIFF0000WEBPVP8 ".utf8)), "image/webp")
    XCTAssertNil(picture(Array("<html>".utf8)))
  }
}
