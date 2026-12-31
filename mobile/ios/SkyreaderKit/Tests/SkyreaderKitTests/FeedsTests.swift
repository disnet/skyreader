import Observation
import XCTest

@testable import SkyreaderKit

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@MainActor
final class FeedsTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_798_000_000)
  private var calendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    calendar.locale = Locale(identifier: "en_US")
    return calendar
  }

  private func post(_ id: String, hoursAgo: Double = 1) -> SitePost {
    SitePost(
      id: id, url: "https://example.com/\(id)", title: id, excerpt: "",
      publishedAt:
        now.milliseconds - hoursAgo * 3_600_000, read: false, hidden: false)
  }

  private func site(_ rkey: String, _ posts: [SitePost], room: Room = .some) -> Site {
    Site(rkey: rkey, kind: .feed, title: rkey, room: room, rules: [], posts: posts)
  }

  private func model(
    _ server: FeedServer, store: LibraryStore? = nil, outbox: Outbox? = nil
  ) async throws -> FeedsModel {
    let client = SkyreaderClient(
      baseURL: URL(string: "https://api.test")!, transport: server, wait: { _ in })
    let library = LibraryModel(
      client: client, store: try store ?? LibraryStore(path: nil),
      shared: outbox.map { ($0, "did:plc:me") })
    try await library.load()
    let feeds = FeedsModel(library: library)
    await feeds.load()
    return feeds
  }

  private func temporaryOutbox() -> Outbox {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
    return Outbox(folder: folder)
  }

  func testSitesAreDividedByTheirNewestVisiblePost() async {
    var hiding = site("hiding", [post("Open thread 3"), post("old", hoursAgo: 24 * 30)])
    hiding.rules = [.title("open THREAD")]
    var byHand = post("by hand")
    byHand.hidden = true
    let sites = [
      hiding, site("week", [post("w", hoursAgo: 60)]), site("new", [post("n", hoursAgo: 2)]),
      site("newer", [byHand, post("m", hoursAgo: 1.5)]), site("off", [post("o")], room: .none),
      site("empty", []),
    ]
    let marker = now.milliseconds - 10 * 3_600_000
    let groups = sites.grouped(since: marker, now: now, calendar: calendar)
    XCTAssertEqual(groups.map { $0.sites.map(\.rkey) }, [["newer", "new"], ["week"], ["hiding"]])
    XCTAssertEqual(groups.dropFirst().map(\.title), ["Earlier this week", "A while ago"])
    let first = sites.grouped(since: nil, now: now, calendar: calendar)
    XCTAssertEqual(first.map(\.title), ["This week", "A while ago"])
  }

  func testTheHeadingSaysWhenTheLastVisitWas() async throws {
    func title(_ last: String, now: String = "2026-12-27T09:00:00Z") throws -> String? {
      let now = try Date(now, strategy: .iso8601)
      var new = post("new")
      new.publishedAt = now.milliseconds - 1
      let marker = try Date(last, strategy: .iso8601).milliseconds
      return [site("a", [new])].grouped(since: marker, now: now, calendar: calendar).first?.title
    }
    XCTAssertEqual(try title("2026-12-27T07:00:00Z"), "Since earlier today")
    XCTAssertEqual(try title("2026-12-27T01:00:00Z"), "Since last night")
    XCTAssertEqual(try title("2026-12-26T22:00:00Z"), "Since last night")
    XCTAssertEqual(try title("2026-12-26T10:00:00Z"), "Since yesterday")
    XCTAssertEqual(try title("2026-12-24T10:00:00Z"), "Since Thursday")
    XCTAssertEqual(try title("2026-12-01T10:00:00Z"), "Since you were last here")
  }

  func testRules() async throws {
    var short = post("short")
    short.words = 90
    XCTAssertTrue(SiteRule.under(100).hides(short))
    short.words = nil
    XCTAssertFalse(SiteRule.under(100).hides(short), "it may be a long one")
    let json = #"[{"title":"Links"},{"under":300}]"#
    let rules = try JSONDecoder().decode([SiteRule].self, from: Data(json.utf8))
    XCTAssertEqual(rules, [.title("Links"), .under(300)])
    XCTAssertEqual(
      try JSONDecoder().decode([SiteRule].self, from: JSONEncoder().encode(rules)), rules)
    XCTAssertEqual(Room.line.stepped(-1), .line)
    XCTAssertEqual(Room.lots.stepped(1), .lots)
  }

  func testAVisitEndsAfterHalfAnHour() async {
    let minute = 60_000.0
    var visit = FeedsVisit().touched(at: 100 * minute)
    XCTAssertEqual(visit, .init(lastSeen: 100 * minute))
    visit = visit.touched(at: 120 * minute)
    XCTAssertNil(visit.marker)
    visit = visit.touched(at: 200 * minute)
    XCTAssertEqual(visit, .init(marker: 120 * minute, lastSeen: 200 * minute))
  }

  func testWhatTheReaderDoesShowsAtOnceAndIsSentWhenItCanBe() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    let store = try LibraryStore(path: nil)
    let feeds = try await model(server, store: store)
    await feeds.refresh()
    server.isOffline = true
    let one = feeds.sites[0]
    feeds.open(one.posts[0], in: one)
    feeds.hide(one.posts[1], in: one)
    feeds.give(one, .lots)
    XCTAssertTrue(feeds.sites[0].posts[0].read)
    XCTAssertEqual(feeds.sites[0].visiblePosts.map(\.id), ["a"])
    XCTAssertEqual(feeds.sites[0].room, .lots)
    await feeds.refresh()
    XCTAssertEqual(server.changes, [])
    XCTAssertNil(feeds.problem)

    // The app starts again.
    let again = try await model(server, store: store)
    XCTAssertEqual(again.sites, feeds.sites)
    server.isOffline = false
    await again.refresh()
    XCTAssertEqual(
      server.changes, ["POST a read", "POST b hidden", #"PATCH one {"room":3}"#])
    again.hide(one.posts[1], false, in: one)
    await again.refresh()
    XCTAssertEqual(server.changes.last, "DELETE b hidden")
  }

  func testAChangeTheServerWontHaveDoesntHoldUpTheRest() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a")]), site("gone", [])]
    let feeds = try await model(server)
    await feeds.refresh()
    server.missing = ["gone"]
    feeds.give(feeds.sites[1], .line)
    feeds.open(feeds.sites[0].posts[0], in: feeds.sites[0])
    await feeds.refresh()
    XCTAssertEqual(server.changes, ["POST a read"])
  }

  func testTheLastVisitIsSharedBetweenDevices() async throws {
    let server = FeedServer()
    let feeds = try await model(server)
    let hour = 3_600_000.0
    let start = now.milliseconds
    server.visit = .init(marker: start - 50 * hour, lastSeen: start - 2 * hour)
    feeds.look(at: now)
    await feeds.refresh()
    XCTAssertEqual(feeds.visit, .init(marker: start - 2 * hour, lastSeen: start))
    XCTAssertEqual(server.visit, feeds.visit)
    feeds.look(at: now + 60)
    await feeds.refresh()
    XCTAssertEqual(server.visit, .init(marker: start - 2 * hour, lastSeen: start + 60_000))
  }

  func testAPostIsSavedAsWhatItIsWithItsText() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    server.texts = ["a": ("<p>All of it</p>", true), "b": ("A line", false)]
    let feeds = try await model(server, outbox: temporaryOutbox())
    await feeds.refresh()
    let one = feeds.sites[0]
    server.isOffline = true
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    XCTAssertTrue(feeds.isInQueue(one.posts[0]))
    XCTAssertFalse(feeds.isInQueue(one.posts[1]))
    // Thought better of before it was sent.
    XCTAssertNotNil(feeds.save(one.posts[1], from: one))
    _ = feeds.takeOut(one.posts[1], from: one)
    XCTAssertFalse(feeds.isInQueue(one.posts[1]))
    await feeds.library.sync()
    server.isOffline = false
    await feeds.library.sync()
    XCTAssertEqual(server.saved.count, 1)
    XCTAssertEqual(server.saved[0]["source"], .string("feed"))
    XCTAssertEqual(server.saved[0]["itemGuid"], .string("a"))
    XCTAssertEqual(server.saved[0]["content"], .string("<p>All of it</p>"))
    XCTAssertEqual(server.saved[0]["wordCount"], .number(3))
    XCTAssertNotNil(feeds.save(one.posts[1], from: one))
    await feeds.library.sync()
    XCTAssertEqual(server.saved.count, 2)
    XCTAssertNil(server.saved[1]["content"], "only a summary: it’s looked for when it’s opened")
  }

  func testTheTextIsThePagesWhenTheFeedHasOnlyASummary() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    server.texts = ["a": ("A line", false), "b": ("A line", false)]
    server.pages = ["https://example.com/a": "<p>The whole of a long page</p>"]
    let feeds = try await model(server)
    await feeds.refresh()
    let one = feeds.sites[0]
    let whole = await feeds.text(of: one.posts[0], in: one)
    XCTAssertEqual(whole, .html("<p>The whole of a long page</p>"))
    let summary = await feeds.text(of: one.posts[1], in: one)
    XCTAssertEqual(summary, .html("A line"))
    server.isOffline = true
    let kept = await feeds.text(of: one.posts[0], in: one)
    XCTAssertEqual(kept, whole)
    let away = await feeds.text(of: one.posts[1], in: one)
    XCTAssertEqual(away, .unreachable)
  }

  /// A model with the sites it's given, and a library.
  private func feeds(
    _ server: FeedServer, _ posts: [SitePost], saved: [Save] = []
  ) async throws -> (FeedsModel, Site) {
    server.sites = [site("one", posts)]
    for post in posts { server.texts[post.id] = ("<p>\(post.id)</p>", true) }
    for save in saved { server.put(save) }
    let feeds = try await model(server, outbox: temporaryOutbox())
    await feeds.library.sync()
    await feeds.refresh()
    return (feeds, feeds.sites[0])
  }

  private func save(_ rkey: String, of guid: String? = nil, url: String = "") -> Save {
    var save = Save.sample(rkey)
    (save.itemGuid, save.url) = (guid, url)
    return save
  }

  func testUndoingASaveOnlyUndoesThat() async throws {
    let server = FeedServer()
    var old = save("old", of: "b")
    old.archivedAt = 5
    let (feeds, one) = try await feeds(server, [post("a"), post("b")], saved: [old])
    // A new one goes altogether.
    var undo = try XCTUnwrap(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    XCTAssertTrue(feeds.isInQueue(one.posts[0]))
    XCTAssertEqual(server.library.count, 2)
    undo()
    await feeds.library.sync()
    XCTAssertEqual(server.library.map(\.rkey), ["old"])
    // One from the Archive goes back there.
    undo = try XCTUnwrap(feeds.save(one.posts[1], from: one))
    XCTAssertTrue(feeds.isInQueue(one.posts[1]))
    await feeds.library.sync()
    undo()
    await feeds.library.sync()
    XCTAssertEqual(server.library.first?.isArchived, true)
  }

  func testWhatsDoneToAPostSavesItAndIsDoneToTheSave() async throws {
    let server = FeedServer()
    let store = try LibraryStore(path: nil)
    let outbox = temporaryOutbox()
    server.sites = [site("one", [post("a"), post("b")])]
    server.texts = ["a": ("<p>a</p>", true)]
    let feeds = try await model(server, store: store, outbox: outbox)
    await feeds.library.sync()
    await feeds.refresh()
    let library = feeds.library
    let one = feeds.sites[0]
    let a = one.posts[0]
    XCTAssertEqual(library.asSave(a, from: one).displayTitle, "a")
    server.isOffline = true
    let id = library.newCollection("Boats")
    library.perform(.collect(collection: id, save: "a", on: true), to: a, from: one)
    library.perform(.tag(save: "a", "sea", on: true), to: a, from: one)
    library.perform(.tag(save: "a", "land", on: true), to: a, from: one)
    library.perform(.tag(save: "a", "land", on: false), to: a, from: one)
    library.perform(.collect(collection: "gone", save: "a", on: true), to: a, from: one)
    XCTAssertTrue(feeds.isInQueue(a))
    // Taken out, and that undone, it's as it was.
    let undo = feeds.takeOut(a, from: one)
    XCTAssertEqual(library.asSave(a, from: one).tags, [])
    undo()
    XCTAssertEqual(library.asSave(a, from: one).tags, ["sea"])
    XCTAssertEqual(library.asSave(a, from: one).collections, [id])
    await library.sync()

    // The app is opened again, now with a connection.
    let later = try await model(server, store: store, outbox: outbox)
    XCTAssertEqual(later.library.asSave(a, from: one).collections, [id])
    server.isOffline = false
    await later.library.sync()
    XCTAssertEqual(server.library.map(\.itemGuid), ["a"])
    XCTAssertEqual(server.library.first?.tags, ["sea"])
    XCTAssertEqual(server.library.first?.collections, [id])
    XCTAssertEqual(later.library.save(of: a)?.shelved, true)
    XCTAssertEqual(later.library.unsentCount, 0)
    // By now it's done to the save itself.
    let rkey = server.library[0].rkey
    later.library.perform(.tag(save: rkey, "sea", on: false), to: a, from: one)
    await later.library.sync()
    XCTAssertEqual(server.library.first?.tags, [])
    XCTAssertEqual(server.saved.count, 1)
  }

  func testWhatsDoneToAPostWhileItsBeingSavedIsntLost() async throws {
    for path in ["/api/saved", "/api/library/sync"] {
      let server = FeedServer()
      let (feeds, one) = try await feeds(server, [post("a")])
      let library = feeds.library
      XCTAssertNotNil(feeds.save(one.posts[0], from: one))
      let tag: @Sendable () async -> Void = {
        await MainActor.run {
          library.perform(.tag(save: "a", "sea", on: true), to: one.posts[0], from: one)
        }
      }
      if path == "/api/saved" {
        server.before = (path, tag)
      } else {
        // Sent, and the library not back yet.
        server.after = ("/api/saved", { server.before = (path, tag) })
      }
      await library.sync()
      await library.sync()
      XCTAssertEqual(server.library.map(\.tags), [["sea"]], path)
      XCTAssertEqual(library.unsentCount, 0, path)
    }
  }

  func testAPostWhoseCollectionHasGoneIsStillAPost() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.isOffline = true
    let library = feeds.library
    let id = library.newCollection("Boats")
    library.perform(.collect(collection: id, save: "a", on: true), to: one.posts[0], from: one)
    library.perform(.deleteCollection(id: id))
    XCTAssertEqual(library.asSave(one.posts[0], from: one).collections, [])
    server.isOffline = false
    await library.sync()
    XCTAssertEqual(server.library.map(\.itemGuid), ["a"])
    XCTAssertEqual(library.unsentCount, 0)
  }

  func testOlderChangesToAPostDontUndoNewerOnes() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("z"), post("a")])
    let library = feeds.library
    let a = one.posts[1]
    server.isOffline = true
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    library.perform(.resurface(save: "a", at: 111), to: a, from: one)
    await library.sync()
    server.put(save("theirs", of: "a"))
    server.isOffline = false
    // The library has theirs, and the first post is still on its way.
    server.before = (
      "/api/saved",
      {
        await MainActor.run {
          XCTAssertEqual(library.asSave(a, from: one).resurfaceAt, 111)
          library.perform(.resurface(save: "theirs", at: 222), to: a, from: one)
          _ = feeds.takeOut(a, from: one)
        }
      }
    )
    await library.sync()
    let theirs = try XCTUnwrap(server.library.first { $0.rkey == "theirs" })
    XCTAssertEqual(theirs.resurfaceAt, 222)
    XCTAssertTrue(theirs.isArchived)
    XCTAssertEqual(server.library.count, 2)
  }

  func testOneArchivedElsewhereSinceItWasSavedStaysThere() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    feeds.library.perform(.tag(save: "a", "sea", on: true), to: one.posts[0], from: one)
    server.after = ("/api/saved", { server.failing = ["/api/library/sync"] })
    await feeds.library.sync()
    var mine = try XCTUnwrap(server.library.first)
    mine.archivedAt = 5
    server.put(mine)
    server.failing = []
    await feeds.library.sync()
    XCTAssertEqual(server.library.map(\.tags), [["sea"]])
    XCTAssertEqual(server.library.first?.isArchived, true)
    XCTAssertEqual(server.saved.count, 1)
  }

  func testWhatsDoneToAPostGoesToTheSaveAnotherDeviceMade() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.isOffline = true
    feeds.library.perform(.tag(save: "a", "sea", on: true), to: one.posts[0], from: one)
    await feeds.library.sync()
    server.put(save("theirs", url: "https://example.com/a"))
    server.isOffline = false
    await feeds.library.sync()
    XCTAssertEqual(server.library.map(\.rkey), ["theirs"])
    XCTAssertEqual(server.library.map(\.tags), [["sea"]])
    XCTAssertEqual(feeds.library.unsentCount, 0)
  }

  func testTakenOutOfTheQueueItsArchivedAndComesBackAsItWas() async throws {
    let server = FeedServer()
    var read = save("read", of: "a")
    read.progress = .init(paragraphIndex: 4, totalParagraphs: 9, lastReadAt: 1)
    let (feeds, one) = try await feeds(server, [post("a")], saved: [read])
    XCTAssertFalse(feeds.isArchived(one.posts[0]))
    let undo = feeds.takeOut(one.posts[0], from: one)
    XCTAssertFalse(feeds.isInQueue(one.posts[0]))
    XCTAssertTrue(feeds.isArchived(one.posts[0]))
    await feeds.library.sync()
    XCTAssertEqual(server.library.first?.isArchived, true)
    undo()
    XCTAssertFalse(feeds.isArchived(one.posts[0]))
    await feeds.library.sync()
    XCTAssertEqual(server.library, [read])
  }

  func testASaveIsOnlyOfItsOwnPost() async throws {
    let server = FeedServer()
    func post(_ id: String, _ title: String, _ url: String?) -> SitePost {
      var post = self.post(id)
      (post.title, post.url) = (title, url)
      return post
    }
    let posts = [
      post("new", "Weekly digest", nil), post("last", "Weekly digest", nil),
      post("v2", "2.0", "https://example.com/changes#v2"),
      post("v1", "1.0", "https://example.com/changes#v1"),
      post("link", "Link", "https://example.com/link?utm_source=feed"),
    ]
    var digest = save("digest", of: "last")
    digest.title = "Weekly digest"
    let (feeds, _) = try await feeds(
      server, posts,
      saved: [
        digest, save("one", url: "https://example.com/changes#v1"),
        save("two", url: "https://example.com/link"),
      ])
    XCTAssertEqual(posts.filter(feeds.isInQueue).map(\.id), ["last", "v1", "link"])
  }

  func testUndoneOnItsWayItGoesOnceItsHere() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    let undo = try XCTUnwrap(feeds.save(one.posts[0], from: one))
    server.before = ("/api/saved", { await undo() })
    await feeds.library.sync()
    XCTAssertFalse(feeds.isInQueue(one.posts[0]))
    await feeds.library.sync()
    XCTAssertEqual(server.library, [])
    // And saved again before that's known, it stays.
    let again = try XCTUnwrap(feeds.save(one.posts[0], from: one))
    server.before = (
      "/api/saved",
      {
        await MainActor.run {
          again()
          _ = feeds.save(one.posts[0], from: one)
        }
      }
    )
    await feeds.library.sync()
    await feeds.library.sync()
    XCTAssertEqual(server.library.count, 1)
    XCTAssertTrue(feeds.isInQueue(one.posts[0]))
  }

  func testSavedAgainWhileItsBeingDeletedItIsntLost() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    let undo = try XCTUnwrap(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    server.failing = ["/api/library/actions"]
    undo()
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    server.failing = []
    await feeds.library.sync()
    XCTAssertEqual(server.library.map(\.itemGuid), ["a"])
    XCTAssertTrue(feeds.isInQueue(one.posts[0]))
  }

  func testEveryRowHearsOfWhatWasDoneElsewhere() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a"), post("b")])
    let heard = Heard()
    for post in one.posts {
      withObservationTracking {
        XCTAssertFalse(feeds.isArchived(post))
      } onChange: {
        heard.posts.append(post.id)
      }
    }
    for id in ["a", "b"] {
      var archived = save("save-\(id)", of: id)
      archived.archivedAt = 5
      server.put(archived)
    }
    await feeds.library.sync()
    XCTAssertEqual(heard.posts.sorted(), ["a", "b"])
    XCTAssertTrue(one.posts.allSatisfy(feeds.isArchived))
  }

  func testItsNotSaidToBeSavedOnceItIsnt() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a"), post("b")])
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    feeds.library.perform(.delete(save: server.library[0].rkey))
    XCTAssertFalse(feeds.isInQueue(one.posts[0]))
    await feeds.library.sync()
    // Turned down.
    XCTAssertNotNil(feeds.save(one.posts[1], from: one))
    server.refusing = true
    await feeds.library.sync()
    XCTAssertNotNil(feeds.library.refusal)
    XCTAssertFalse(feeds.isInQueue(one.posts[1]))
  }

  func testOneSavedOnAnotherDeviceMeanwhileIsntSavedTwice() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.isOffline = true
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    server.put(save("theirs", url: "https://example.com/a"))
    server.isOffline = false
    await feeds.library.sync()
    XCTAssertEqual(server.library.map(\.rkey), ["theirs"])
    XCTAssertEqual(feeds.library.unsentCount, 0)
  }

  func testAPageThatCantBeAskedJustNowIsWaitedFor() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.texts["a"] = ("A line", false)
    server.failing = ["/api/extract"]
    XCTAssertNotNil(feeds.save(one.posts[0], from: one))
    await feeds.library.sync()
    XCTAssertEqual(server.library, [])
    let meanwhile = await feeds.text(of: one.posts[0], in: one)
    XCTAssertEqual(meanwhile, .html("A line"))
    server.failing = []
    server.pages = ["https://example.com/a": "<p>The whole of a long page</p>"]
    await feeds.library.sync()
    XCTAssertEqual(server.saved.last?["content"], .string("<p>The whole of a long page</p>"))
  }

  func testWhatWasSentIsStillThereOffline() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a"), post("b")])]
    let store = try LibraryStore(path: nil)
    let feeds = try await model(server, store: store)
    await feeds.refresh()
    feeds.hide(feeds.sites[0].posts[0], in: feeds.sites[0])
    XCTAssertEqual(feeds.library.unsentCount, 1)
    await feeds.send()
    XCTAssertEqual(feeds.library.unsentCount, 0)
    server.isOffline = true
    let again = try await model(server, store: store)
    XCTAssertEqual(again.sites[0].visiblePosts.map(\.id), ["b"])
  }

  func testTroubleWithAChangeDoesntKeepTheSitesAway() async throws {
    let server = FeedServer()
    server.sites = [site("one", [post("a")])]
    let feeds = try await model(server)
    server.isOffline = true
    await feeds.refresh()
    XCTAssertNil(feeds.fetchedAt)
    server.isOffline = false
    await feeds.refresh()
    XCTAssertNotNil(feeds.fetchedAt)
    server.failing = ["/api/labels"]
    feeds.open(feeds.sites[0].posts[0], in: feeds.sites[0])
    server.sites = [site("one", [post("b"), post("a")])]
    await feeds.refresh()
    XCTAssertEqual(feeds.sites[0].posts.map(\.read), [false, true])
    server.failing = []
    await feeds.refresh()
    XCTAssertEqual(server.changes, ["POST a read"])
  }

  func testOnlyWebPagesCanBeOpened() async {
    for url in ["/posts/1", "example.com/x", "mailto:a@b.c", "javascript:x", "file:///x", "tag:x"] {
      var post = post("a")
      post.url = url
      XCTAssertNil(post.webURL, url)
      XCTAssertEqual(SharedPage(post, from: site("one", []), did: "me").url, "")
    }
  }

  func testPostsThatStartAlikeCanAllBeHidden() async throws {
    let server = FeedServer()
    func post(_ id: String, _ title: String) -> SitePost {
      var post = self.post(id)
      post.title = title
      return post
    }
    let (feeds, one) = try await feeds(
      server, [post("a", "Open thread: moss"), post("b", "Open thread: rain"), post("c", "Re: x")])
    XCTAssertNil(one.opening(sharedBy: one.posts[2]))
    XCTAssertEqual(one.opening(sharedBy: one.posts[0]), "Open thread:")
    feeds.hide(one.posts[0], in: one)
    let undo = feeds.hideAll(like: one.posts[0], "Open thread:", in: one)
    var now = feeds.sites[0]
    XCTAssertEqual(now.visiblePosts.map(\.id), ["c"])
    XCTAssertEqual(now.reason(toHide: now.posts[0]), .rule(.title("Open thread:")))
    await feeds.refresh()
    XCTAssertEqual(server.changes.last, #"PATCH one {"rules":[{"title":"Open thread:"}]}"#)
    undo()
    now = feeds.sites[0]
    XCTAssertEqual(now.visiblePosts.count, 3)
    // Twice is once, and there's an end to them.
    let undoTwice = feeds.add([.under(100), .under(100)], to: now)
    feeds.add([.under(100)], to: now)()
    XCTAssertEqual(feeds.sites[0].rules, [.under(100)], "undoing nothing changes nothing")
    undoTwice()
    _ = feeds.add((0..<30).map { .title("\($0)") }, to: now)
    XCTAssertEqual(feeds.sites[0].rules.count, SiteRule.most)
    feeds.remove(.title("3"), from: now)()
    XCTAssertEqual(feeds.sites[0].rules.last, .title("3"))
  }

  func testAnUnfollowIsOnlySentOnceItCantBeUndone() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    let undo = feeds.unfollow(one)
    XCTAssertEqual(feeds.sites, [])
    await feeds.refresh()
    XCTAssertEqual(feeds.sites, [])
    XCTAssertEqual(server.changes, [])
    undo()
    XCTAssertEqual(feeds.sites.map(\.rkey), ["one"])
    // Signing out, there's no later.
    _ = feeds.unfollow(feeds.sites[0])
    feeds.open(one.posts[0], in: one)
    await feeds.send()
    XCTAssertEqual(server.changes, ["DELETE one", "POST a read"])
    let change = FeedChange(what: .unfollow(site: "a"), time: now.milliseconds)
    XCTAssertTrue(change.isHeld(at: now + 29))
    XCTAssertFalse(change.isHeld(at: now + 31))
    XCTAssertFalse(change.isHeld(at: now - 60), "the clock was set back")
  }

  func testAnUnfollowThatFailsHoldsUpNothingElse() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.failing = ["/api/subscriptions/one"]
    _ = feeds.unfollow(one)
    feeds.open(one.posts[0], in: one)
    await feeds.send()
    XCTAssertEqual(server.changes, ["POST a read"])
    server.failing = []
    await feeds.send()
    XCTAssertEqual(server.changes, ["POST a read", "DELETE one"])
  }

  func testFollowedAgainWhileItsBeingUnfollowed() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    let found = FoundSite(kind: .feed, source: "https://a.b/f", title: "A", rkey: "one", posts: [])
    _ = feeds.unfollow(one)
    let following = Holder()
    server.before = (
      "/api/subscriptions/one",
      {
        await MainActor.run { following.task = Task { try await feeds.follow(found) } }
        try? await Task.sleep(for: .milliseconds(50))
      }
    )
    await feeds.send()
    try await following.task?.value
    XCTAssertEqual(server.changes, ["DELETE one"])
    XCTAssertEqual(server.followed.count, 1)
  }

  func testTheLongListOfflineAndWithASiteThatCameOntoThePage() async throws {
    let server = FeedServer()
    server.sites = [site("one", (0..<2).map { post("p\($0)", hoursAgo: -Double($0)) })]
    // It's of the last month by the clock.
    for post in server.sites[0].posts.indices {
      server.sites[0].posts[post].publishedAt = Date.now.milliseconds - Double(post) * 1000
    }
    let store = try LibraryStore(path: nil)
    let before = try await model(server, store: store)
    await before.refresh()
    server.isOffline = true
    let library = LibraryModel(client: before.library.client, store: store)
    try await library.load()
    let feeds = FeedsModel(library: library)
    // Asked for before the phone's copy was read.
    var isThere = await feeds.loadLongList(in: nil)
    XCTAssertFalse(isThere)
    await feeds.load()
    isThere = await feeds.loadLongList(in: nil)
    XCTAssertEqual(feeds.longListPosts.map(\.post.id), ["p0", "p1"])

    server.isOffline = false
    server.archive = (0..<5).map { post("q\($0)", hoursAgo: Double($0)) }
    isThere = await feeds.loadLongList(in: nil)
    isThere = await feeds.loadLongList(in: nil, more: true)
    XCTAssertNil(feeds.longList?.next)
    server.sites.append(site("two", []))
    await feeds.refresh()
    isThere = await feeds.loadLongList(in: nil)
    XCTAssertEqual(feeds.longList?.next, "3", "it has to be asked for the rest again")
    // Two feeds can number their posts alike, and one can send a post twice.
    server.archive[1] = server.archive[0]
    isThere = await feeds.loadLongList(in: nil)
    XCTAssertEqual(feeds.longListPosts.map(\.post.id).filter { $0 == "q0" }.count, 1)
  }

  func testWhatIsDoneWhileAListIsOnItsWayStays() async throws {
    let server = FeedServer()
    let all = [post("a"), post("b", hoursAgo: 2)]
    let (feeds, one) = try await feeds(server, all)
    server.archive = all
    server.after = (
      "/api/sites/one/posts",
      {
        await MainActor.run { feeds.hide(all[0], in: one) }
        await feeds.refresh()
      }
    )
    let isThere = await feeds.loadPosts(of: one)
    XCTAssertTrue(isThere)
    XCTAssertEqual(server.changes, ["POST a hidden"])
    XCTAssertEqual(feeds.posts(of: one).map(\.hidden), [true, false])
  }

  func testAListThatNoLongerJoinsUpIsLetGo() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a", hoursAgo: 9)])
    server.archive = [post("a", hoursAgo: 9), post("older", hoursAgo: 10)]
    _ = await feeds.loadPosts(of: one)
    XCTAssertEqual(feeds.posts(of: one).count, 2)
    server.sites = [site("one", [post("new")])]
    await feeds.refresh()
    XCTAssertEqual(feeds.posts(of: one).map(\.id), ["new"])
    XCTAssertTrue(feeds.hasMorePosts(of: one))
    server.archive.insert(post("new"), at: 0)
    _ = await feeds.loadPosts(of: one, more: true)
    XCTAssertEqual(feeds.posts(of: one).map(\.id), ["new", "a", "older"])
  }

  func testWhatARuleCanBe() async {
    XCTAssertNil(SiteRule.title(typed: "  "))
    guard case .title(let words)? = SiteRule.title(typed: String(repeating: "👩‍👩‍👧‍👦", count: 40)) else {
      return XCTFail()
    }
    XCTAssertLessThanOrEqual(words.utf16.count, 100)
    var posts = [post("a"), post("b"), post("c")]
    (posts[0].title, posts[1].title, posts[2].title) = ("News: May", "News: June", "Good news: x")
    XCTAssertNil(site("one", posts).opening(sharedBy: posts[0]), "it would hide the last too")
  }

  func testFindingASiteAndFollowingIt() async throws {
    let server = FeedServer()
    let (feeds, one) = try await feeds(server, [post("a")])
    server.found = #"""
      {"found": [{"kind": "document", "source": "at://did:plc:a/p/1", "author": "did:plc:a",
        "title": "Tide", "siteUrl": "https://tide.example", "icon": null, "rkey": "one",
        "posts": [{"title": "Low", "publishedAt": null}]}],
       "named": [{"title": "Ebb", "siteUrl": "https://ebb.example/", "icon": null}]}
      """#
    let answer = try await feeds.find("tide.example")
    XCTAssertEqual(answer.named.map(\.title), ["Ebb"])
    let tide = answer.found[0]
    XCTAssertEqual(feeds.followed(tide)?.rkey, "one")
    // One just unfollowed is only kept.
    _ = feeds.unfollow(one)
    XCTAssertNil(feeds.followed(tide))
    try await feeds.follow(tide)
    XCTAssertEqual(feeds.followed(tide)?.rkey, "one")
    XCTAssertEqual(server.followed, [])
    var new = tide
    (new.source, new.rkey) = ("at://did:plc:a/p/2", nil)
    server.sites.append(site("new", [post("n")]))
    try await feeds.follow(new)
    XCTAssertEqual(feeds.followed(new)?.rkey, "new")
    XCTAssertEqual(server.followed.first?["sourceType"], .string("atproto.documents"))
    XCTAssertEqual(server.followed.first?["subjectDid"], .string("did:plc:a"))
    let both = try await feeds.find(atAnyOf: ["https://tide.example", "https://b.example"])
    XCTAssertEqual(both.map(\.title), ["Tide"], "the same one once")
    server.found = nil
    do {
      _ = try await feeds.find("gone.example")
      XCTFail()
    } catch { XCTAssertEqual(error as? FeedsTrouble, .init(message: "It isn’t there")) }
    do {
      _ = try await feeds.find(atAnyOf: ["https://a.example", "https://b.example"])
      XCTFail()
    } catch { XCTAssertEqual(error as? FeedsTrouble, .init(message: "It isn’t there")) }
  }

  func testASitesOwnListAndTheLongOneHaveWhatTheReaderDid() async throws {
    let server = FeedServer()
    let all = (0..<5).map { post("p\($0)", hoursAgo: Double($0 + 1)) }
    let (feeds, one) = try await feeds(server, Array(all.prefix(2)))
    server.archive = all
    XCTAssertEqual(feeds.posts(of: one).map(\.id), ["p0", "p1"])
    // Not sent yet.
    server.failing = ["/api/labels"]
    feeds.hide(all[1], in: one)
    var isThere = await feeds.loadPosts(of: one)
    XCTAssertTrue(isThere)
    XCTAssertEqual(feeds.posts(of: one).map(\.hidden), [false, true, false])
    XCTAssertTrue(feeds.hasMorePosts(of: one))
    // Another came meanwhile, which moves the rest along.
    server.archive.insert(post("new", hoursAgo: 0.5), at: 0)
    isThere = await feeds.loadPosts(of: one, more: true)
    XCTAssertTrue(isThere)
    XCTAssertEqual(feeds.posts(of: one).map(\.id), ["p0", "p1", "p2", "p3", "p4"])
    XCTAssertFalse(feeds.hasMorePosts(of: one))
    feeds.open(all[4], in: one)
    XCTAssertEqual(feeds.posts(of: one).last?.read, true)

    isThere = await feeds.loadLongList(in: nil)
    XCTAssertTrue(isThere)
    XCTAssertEqual(feeds.longListPosts.map(\.post.id), ["new", "p0"])
    isThere = await feeds.loadLongList(in: nil, more: true)
    XCTAssertEqual(feeds.longListPosts.count, 5)
    // From the top again, it stays as long.
    isThere = await feeds.loadLongList(in: nil)
    XCTAssertEqual(feeds.longListPosts.count, 5)
    XCTAssertNil(feeds.longList?.next)
    isThere = await feeds.loadPosts(of: one)
    XCTAssertEqual(feeds.posts(of: one).map(\.id), ["new", "p0", "p1", "p2", "p3", "p4"])
    feeds.give(one, .none)
    XCTAssertEqual(feeds.longListPosts.count, 0)
  }

  func testSitesByName() async {
    var sites = ["The Moss", "ant", "Theory", "Bark 10", "Bark 9"].map { site($0, []) }
    XCTAssertEqual(sites.byName.map(\.title), ["ant", "Bark 9", "Bark 10", "The Moss", "Theory"])
    sites[0].posts = [post("a", hoursAgo: 2), post("old", hoursAgo: 24 * 40)]
    sites[1].posts = [post("b"), post("a", hoursAgo: 2)]
    XCTAssertEqual(sites.longList(now: now).map(\.id), ["b", "a"])
    XCTAssertEqual(sites.longList(now: now)[0].site, "ant")
    let visit = FeedsVisit(marker: now.milliseconds - 3 * 24 * 3_600_000)
    XCTAssertEqual(visit.line(now: now, calendar: calendar)?.hasPrefix("You were here on "), true)
    XCTAssertNil(FeedsVisit().line())
  }

  func testOneSiteThatCantBeReadIsLeftOut() async throws {
    let json = #"""
      {"sites": [{"rkey": "a", "kind": "newer"},
        {"rkey": "b", "kind": "feed", "title": "B", "siteUrl": null, "icon": null, "folder": null,
         "room": 2, "rules": [], "posts": []}]}
      """#
    let page = try JSONDecoder().decode(SitesPage.self, from: Data(json.utf8))
    XCTAssertEqual(page.sites.map(\.rkey), ["b"])
  }
}

private final class Heard: @unchecked Sendable { var posts: [String] = [] }

@MainActor private final class Holder { var task: Task<Void, any Error>? }

private final class FeedServer: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  var sites: [Site] = []
  var visit = FeedsVisit()
  var texts: [String: (String, Bool)] = [:]
  var pages: [String: String] = [:]
  var missing: Set<String> = []
  var isOffline = false
  /// Paths that answer as a server in trouble does.
  var failing: Set<String> = []
  /// It takes no more saves.
  var refusing = false
  /// Runs once, before the next request to this path is answered.
  var before: (path: String, run: @Sendable () async -> Void)?
  /// The same, once it has been.
  var after: (path: String, run: @Sendable () async -> Void)?
  private let saves = FakeServer()
  private var rkeys: Set<String> = []
  var library: [Save] { rkeys.sorted().compactMap(saves.save) }
  private(set) var changes: [String] = []
  /// What finding a site answers; without it, that it can't be read.
  var found: String?
  private(set) var followed: [[String: JSONValue]] = []
  /// All of the first site's posts, three to a page.
  var archive: [SitePost] = []
  private(set) var saved: [[String: JSONValue]] = []

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    if let before, before.path == request.url!.path {
      self.before = nil
      await before.run()
    }
    if !isOffline, failing.contains(request.url!.path) {
      return (
        Data("{}".utf8),
        HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: nil)!
      )
    }
    if !isOffline, request.url!.path.hasPrefix("/api/library/") {
      return try await saves.send(request)
    }
    let (status, body) = try lock.withLock { try answer(request) }
    if let after, after.path == request.url!.path {
      self.after = nil
      await after.run()
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    return (body, response)
  }

  func put(_ save: Save) {
    rkeys.insert(save.rkey)
    saves.set(save)
  }

  private func answer(_ request: URLRequest) throws -> (Int, Data) {
    if isOffline { throw URLError(.notConnectedToInternet) }
    let url = request.url!
    let method = request.httpMethod!
    func body() throws -> [String: JSONValue] {
      try JSONDecoder().decode([String: JSONValue].self, from: request.httpBody!)
    }
    switch (method, url.path) {
    case ("GET", "/api/sites"): return (200, try JSONEncoder().encode(["sites": sites]))
    case ("GET", "/api/settings"): return (200, try JSONEncoder().encode(["feedsVisit": visit]))
    case ("PUT", "/api/settings"):
      visit = try JSONDecoder().decode([String: FeedsVisit].self, from: request.httpBody!)[
        "feedsVisit"]!
    case (_, "/api/labels"):
      let mark = try body()
      changes.append("\(method) \(mark["itemKey"]!.string!) \(mark["label"]!.string!)")
    case ("PATCH", _):
      let rkey = url.lastPathComponent
      if missing.contains(rkey) { return (404, Data("{}".utf8)) }
      changes.append("PATCH \(rkey) " + String(decoding: request.httpBody!, as: UTF8.self))
    case ("DELETE", _): changes.append("DELETE \(url.lastPathComponent)")
    case ("GET", "/api/sites/find"):
      guard let found else { return (502, Data(#"{"error": "It isn’t there"}"#.utf8)) }
      return (200, Data(found.utf8))
    case ("POST", "/api/subscriptions"):
      followed.append(try body())
      return (200, Data(#"{"rkey": "new"}"#.utf8))
    case ("GET", "/api/sites/one/posts"), ("GET", "/api/sites/posts"):
      let isLong = url.lastPathComponent == "posts" && url.path == "/api/sites/posts"
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems
      let from = items?.first { ["after", "cursor"].contains($0.name) }?.value.flatMap(Int.init)
      let page = archive.dropFirst(from ?? 0).prefix(3).map { post in
        var post = post
        if isLong { post.site = "one" }
        return post
      }
      let next = (from ?? 0) + 3
      let isLast = next >= archive.count
      let posts = String(decoding: try JSONEncoder().encode(page), as: UTF8.self)
      let cursor = isLast ? "null" : isLong ? "\"\(next)\"" : "\(next)"
      return (200, Data(#"{"posts": \#(posts), "next": \#(cursor)}"#.utf8))
    case ("GET", "/api/sites/one/text"):
      let id = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems![0].value!
      let (html, whole) = texts[id]!
      return (
        200, try JSONEncoder().encode(["html": JSONValue.string(html), "whole": .bool(whole)])
      )
    case ("POST", "/api/extract"):
      guard let html = pages[try body()["url"]!.string!] else { return (502, Data("{}".utf8)) }
      return (200, try JSONEncoder().encode(["content": html]))
    case ("POST", "/api/saved"):
      if refusing { return (400, Data("{}".utf8)) }
      let body = try body()
      let guid = body["itemGuid"]!.string!
      if library.contains(where: { $0.itemGuid == guid }) { return (409, Data("{}".utf8)) }
      saved.append(body)
      var save = Save.sample(body["rkey"]!.string!, title: body["title"]!.string!)
      (save.itemGuid, save.url) = (guid, body["url"]!.string!)
      put(save)
    case ("POST", "/api/saved/bodies"): return (200, Data(#"{"bodies":{}}"#.utf8))
    default: throw URLError(.badURL)
    }
    return (200, Data("{}".utf8))
  }
}
