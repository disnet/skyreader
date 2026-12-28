import XCTest

@testable import SkyreaderKit

@MainActor
final class OriginalTests: XCTestCase {
  private func model(_ server: FakeServer) async throws -> LibraryModel {
    var pdf = Save.sample("p")
    pdf.contentType = "pdf"
    pdf.shelved = true
    server.set(pdf)
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, sessionID: "s", transport: server,
      wait: { _ in })
    let model = LibraryModel(client: client, store: try LibraryStore(path: nil))
    try await model.load()
    await model.sync()
    return model
  }

  func testAnOriginalIsKeptOnceOpened() async throws {
    let server = FakeServer()
    let model = try await model(server)
    let save = model.library.saves["p"]!

    server.isOffline = true
    let offline = await model.original(of: save)
    XCTAssertEqual(offline, .unreachable)

    server.isOffline = false
    server.next = [(502, #"{"error": "Couldn't fetch the PDF from its site."}"#)]
    let refused = await model.original(of: save)
    XCTAssertEqual(refused, .missing)

    server.next = [(200, "<html>")]
    let page = await model.original(of: save)
    XCTAssertEqual(page, .missing)

    server.next = [(200, "%PDF-1.7 pages")]
    let first = await model.original(of: save)
    XCTAssertEqual(first, .pdf(Data("%PDF-1.7 pages".utf8)))
    XCTAssertEqual(server.requests.last?.url?.path, "/api/saved/p/file")

    server.isOffline = true
    let again = await model.original(of: save)
    XCTAssertEqual(again, first)
    XCTAssertEqual(try model.store.picturesSize(), 0, "it takes no room from pictures")
  }

  func testThePlaceIsSharedAndCountsAsProgress() async throws {
    let server = FakeServer()
    let model = try await model(server)
    XCTAssertNil(model.library.saves["p"]?.printedPlace)
    model.perform(.progress(save: "p", paragraphIndex: 0, totalParagraphs: 10))

    let place = PrintedPlace(page: 5, at: 0.5, pages: 10)
    model.share(place, in: "p")
    XCTAssertEqual(model.library.saves["p"]?.printedPlace, place)
    XCTAssertEqual(model.library.saves["p"]?.fractionRead, 0.45)
    await model.sync()
    XCTAssertEqual(server.save("p")?.printedPlace, place)

    // The text, read on since.
    var save = model.library.saves["p"]!
    save.progress!.lastReadAt = save.pdfPlace!["lastReadAt"]!.number! + 1
    XCTAssertEqual(save.fractionRead, 0.1)
    // One that doesn't say how many pages there are says nothing of how far through it is.
    save.pdfPlace = .object(["page": .number(3), "at": .number(0), "lastReadAt": .number(9e15)])
    XCTAssertEqual(save.fractionRead, 0.1)
    XCTAssertNotNil(PrintedPlace(page: 1, at: 0, pages: Int.max).fraction)
    XCTAssertEqual(PrintedPlace(page: 10, at: 1, pages: 10).fraction, 1)
  }

  func testAHighlightIsFoundOnThePages() {
    let pages = [
      "Bark heals.\nThe wound closes from its edges, slowly.",
      "The wound closes from its edges, inter-\nnationally, and is ﬁnally sealed 😀 over\n",
      "by new wood. Café",
    ]
    let text = PrintedText(pages: pages)
    func words(_ exact: String, _ prefix: String? = nil, _ suffix: String? = nil) -> [String] {
      text.find(exact, prefix: prefix, suffix: suffix).map {
        "\($0.page): " + (pages[$0.page] as NSString).substring(with: $0.range)
      }
    }
    XCTAssertEqual(words("closes from its edges"), ["0: closes from its edges"])
    XCTAssertEqual(
      words("closes from its edges", "wound ", ", internationally"),
      ["1: closes from its edges"])
    XCTAssertEqual(
      words("internationally, and is finally"), ["1: inter-\nnationally, and is ﬁnally"])
    XCTAssertEqual(words("sealed 😀 over by new"), ["1: sealed 😀 over", "2: by new"])
    XCTAssertEqual(words("Cafe\u{301}"), ["2: Café"])
    XCTAssertEqual(words("not there"), [])
    XCTAssertEqual(words("…"), [])
    // With a page number and a header in the middle.
    let paper = ["A tree\nBark closes slowly over\n12", "Trees\nthe wound from its edges\n13"]
    XCTAssertEqual(
      PrintedText(pages: paper).find("closes slowly over the wound").map {
        (paper[$0.page] as NSString).substring(with: $0.range)
      }, ["closes slowly over", "the wound"])
    XCTAssertEqual(PrintedText(pages: paper).find("closes slowly under the wound"), [])
    XCTAssertEqual(PrintedText(pages: []).find("a"), [])
  }
}
