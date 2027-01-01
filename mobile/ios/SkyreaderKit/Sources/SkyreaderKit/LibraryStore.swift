import Foundation

#if canImport(CSQLite)
  import CSQLite
#else
  import SQLite3
#endif

/// The library on the phone's disk: what the server last sent, and what the reader did that
/// it hasn't been told, or hasn't answered with yet.
public final class LibraryStore: @unchecked Sendable {
  public struct Failure: Error, Equatable {
    public var message: String
    public var code: Int32 = SQLITE_ERROR
  }

  struct Contents: Sendable {
    /// As the server sent it, without `queue`.
    var library = Library()
    /// Oldest first.
    var queue: [Queued] = []
    var cursor: String?
    /// The whole library has come at least once.
    var isWhole = false
  }

  struct Queued: Sendable {
    var action: Action
    /// The server has it, but what it made of it hasn't come back.
    var isSent = false
  }

  /// Raised when a kept save no longer holds all it should: the library is then fetched anew.
  private static let version = 3

  private var database: OpaquePointer?
  private let lock = NSLock()
  /// A file for each picture, named by its row. With no path it's the system's to clear.
  private let pictures: URL
  private var keepsPictures = true

  /// At `path`, or in memory only.
  public init(path: String?) throws {
    pictures =
      path.map(Self.pictures)
      ?? FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let hadPictures = FileManager.default.fileExists(atPath: pictures.path)
    try FileManager.default.createDirectory(at: pictures, withIntermediateDirectories: true)
    #if canImport(Darwin)
      // They can all be fetched again, so a backup needn't carry them.
      var folder = pictures
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? folder.setResourceValues(values)
    #endif
    let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
    guard sqlite3_open_v2(path ?? ":memory:", &database, flags, nil) == SQLITE_OK else {
      // Closed by deinit.
      throw failure()
    }
    sqlite3_busy_timeout(database, 2000)
    try run("PRAGMA journal_mode = WAL")
    try run(
      """
      CREATE TABLE IF NOT EXISTS saves (rkey TEXT PRIMARY KEY, json BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, json BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS queue (
        n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json BLOB NOT NULL,
        sent INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS texts (rkey TEXT PRIMARY KEY, version TEXT NOT NULL, html BLOB);
      -- Each text's words, for search (`SearchText`). `folded` comes first, to be read without the rest.
      CREATE TABLE IF NOT EXISTS words (rkey TEXT PRIMARY KEY, folded TEXT NOT NULL, plain TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS places (rkey TEXT PRIMARY KEY, json BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS pictures (
        id INTEGER PRIMARY KEY AUTOINCREMENT, rkey TEXT NOT NULL, address TEXT NOT NULL,
        type TEXT NOT NULL, size INTEGER NOT NULL, UNIQUE (rkey, address));
      CREATE TABLE IF NOT EXISTS pictured (rkey TEXT PRIMARY KEY, version TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS desk (one INTEGER PRIMARY KEY CHECK (one = 1), json BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS kept (name TEXT PRIMARY KEY, json BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS sync (one INTEGER PRIMARY KEY CHECK (one = 1), cursor TEXT, whole INTEGER);
      """)
    // From a backup, which has the database alone.
    if !hadPictures { try run("DELETE FROM pictures; DELETE FROM pictured") }
    var version = 0
    try query("PRAGMA user_version") { version = Int(sqlite3_column_int($0, 0)) }
    if version != Self.version {
      try transaction {
        try clearLibrary()
        try run("PRAGMA user_version = \(Self.version)")
      }
    }
  }

  deinit { sqlite3_close_v2(database) }

  /// At `path`, and anew if the file there is damaged: the library is fetched again.
  public static func open(path: String) throws -> LibraryStore {
    do {
      return try LibraryStore(path: path)
    } catch let failure as Failure where [SQLITE_NOTADB, SQLITE_CORRUPT].contains(failure.code) {
      for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
      try? FileManager.default.removeItem(at: pictures(path))
      return try LibraryStore(path: path)
    }
  }

  func load() throws -> Contents {
    try lock.withLock {
      var contents = Contents()
      do {
        try query("SELECT json FROM saves") { row in
          let save: Save = try decode(row, 0)
          contents.library.saves[save.rkey] = save
        }
        try query("SELECT json FROM collections") { row in
          let collection: ShelfCollection = try decode(row, 0)
          contents.library.collections[collection.id] = collection
        }
        try query("SELECT cursor, whole FROM sync") { row in
          contents.cursor = sqlite3_column_text(row, 0).map { String(cString: $0) }
          contents.isWhole = sqlite3_column_int(row, 1) != 0
        }
      } catch is DecodingError {
        // Nothing here that the server doesn't have.
        try clearLibrary()
        contents = Contents()
      }
      try query("SELECT json, sent FROM queue ORDER BY n") { row in
        guard let action = try? decode(row, 0) as Action else { return }
        contents.queue.append(Queued(action: action, isSent: sqlite3_column_int(row, 1) != 0))
      }
      return contents
    }
  }

  /// All of a page and its cursor, or none of it.
  func take(_ page: LibraryPage) throws {
    let encoder = JSONEncoder()
    try lock.withLock {
      try transaction {
        if page.full { try clearLibrary() }
        for save in page.saves {
          try run(
            "INSERT OR REPLACE INTO saves (rkey, json) VALUES (?, ?)",
            .text(save.rkey), .blob(encoder.encode(save)))
        }
        for collection in page.collections {
          try run(
            "INSERT OR REPLACE INTO collections (id, json) VALUES (?, ?)",
            .text(collection.id), .blob(encoder.encode(collection)))
        }
        for rkey in page.removedSaves { try run("DELETE FROM saves WHERE rkey = ?", .text(rkey)) }
        for id in page.removedCollections {
          try run("DELETE FROM collections WHERE id = ?", .text(id))
        }
        // Up to date once is enough: from then on there's only what changed.
        try run(
          """
          INSERT INTO sync (one, cursor, whole) VALUES (1, ?1, \(page.more ? 0 : 1))
          ON CONFLICT DO UPDATE SET cursor = excluded.cursor, whole = max(whole, excluded.whole)
          """, .text(page.cursor))
      }
    }
  }

  /// All of them, or none.
  func enqueue(_ actions: [Action]) throws {
    let encoder = JSONEncoder()
    try lock.withLock {
      try transaction {
        for action in actions {
          try run(
            "INSERT INTO queue (id, json) VALUES (?, ?)",
            .text(action.id), .blob(encoder.encode(action)))
        }
      }
    }
  }

  func settle(sent: [String], done: [String]) throws {
    try lock.withLock {
      try transaction {
        for id in sent { try run("UPDATE queue SET sent = 1 WHERE id = ?", .text(id)) }
        for id in done { try run("DELETE FROM queue WHERE id = ?", .text(id)) }
      }
    }
  }

  func desk() throws -> Desk {
    try lock.withLock {
      var desk = Desk()
      try query("SELECT json FROM desk") { desk = (try? decode($0, 0)) ?? desk }
      return desk
    }
  }

  func keep(_ desk: Desk) throws {
    let json = try JSONEncoder().encode(desk)
    try lock.withLock {
      try run("INSERT OR REPLACE INTO desk (one, json) VALUES (1, ?)", .blob(json))
    }
  }

  // MARK: Feeds

  /// Something of the Feeds page's (`FeedsModel`), by its name.
  func kept<Value: Decodable>(_ name: String, as type: Value.Type) throws -> Value? {
    try lock.withLock {
      var value: Value?
      try query("SELECT json FROM kept WHERE name = ?", [.text(name)]) { value = try decode($0, 0) }
      return value
    }
  }

  func keep(_ value: some Encodable, as name: String) throws {
    let json = try JSONEncoder().encode(value)
    try lock.withLock {
      try run("INSERT OR REPLACE INTO kept (name, json) VALUES (?, ?)", .text(name), .blob(json))
    }
  }

  // MARK: Texts, and places in them

  /// The version of each text here (`Save.textVersion`).
  func textVersions() throws -> [String: String] {
    try lock.withLock {
      var versions: [String: String] = [:]
      try query("SELECT rkey, version FROM texts") { row in
        versions[text(row, 0)] = text(row, 1)
      }
      return versions
    }
  }

  /// Nil if it isn't here, or if there's none to have. The start of it, given a `limit` in bytes.
  func text(of rkey: String, limit: Int? = nil) throws -> String? {
    let column = limit.map { "substr(html, 1, \($0))" } ?? "html"
    return try lock.withLock {
      var html: String?
      try query("SELECT \(column) FROM texts WHERE rkey = ?", [.text(rkey)]) { row in
        html = data(row, 0).map { String(decoding: $0, as: UTF8.self) }
      }
      return html
    }
  }

  func keep(_ html: String?, version: String, of rkey: String) throws {
    try lock.withLock {
      try transaction {
        try run(
          "INSERT OR REPLACE INTO texts (rkey, version, html) VALUES (?, ?, ?)",
          .text(rkey), .text(version), html.map { .blob(Data($0.utf8)) } ?? .null)
        try run("DELETE FROM words WHERE rkey = ?", .text(rkey))
      }
    }
  }

  // MARK: Search

  /// Texts whose words aren't here yet.
  func unpreparedTexts() throws -> [String] {
    try lock.withLock {
      var rkeys: [String] = []
      try query(
        "SELECT rkey FROM texts WHERE html IS NOT NULL AND rkey NOT IN (SELECT rkey FROM words)"
      ) { rkeys.append(text($0, 0)) }
      return rkeys
    }
  }

  func prepareText(of rkey: String) throws {
    var kept: (version: String, html: Data)?
    try lock.withLock {
      try query("SELECT version, html FROM texts WHERE rkey = ?", [.text(rkey)]) { row in
        kept = data(row, 1).map { (text(row, 0), $0) }
      }
    }
    // Without holding up anything else: a book takes a while.
    guard let kept else { return }
    let words = SearchText(html: String(decoding: kept.html, as: UTF8.self))
    try lock.withLock {
      // Unless another came meanwhile.
      try run(
        """
        INSERT OR REPLACE INTO words (rkey, folded, plain)
        SELECT rkey, ?, ? FROM texts WHERE rkey = ? AND version = ?
        """, .text(words.folded), .text(words.plain), .text(rkey), .text(kept.version))
    }
  }

  /// Every text with any of the query's words. A plain look through them all takes a fraction
  /// of a second, and finds words in every language.
  func find(_ search: SearchQuery) throws -> [String: TextFind] {
    let words = (search.wanted.map(\.start) + search.unwanted.map(\.whole)).map(Value.text)
    let wanted = search.wanted.count
    let columns = Array(repeating: "instr(folded, ?)", count: words.count).joined(separator: ", ")
    var finds: [String: TextFind] = [:]
    var last: Int64 = 0
    var isMore = true
    while isMore {
      try Task.checkCancellation()
      isMore = false
      // A few at a time: the screen may need the database meanwhile.
      var places: [String: Int] = [:]
      try lock.withLock {
        try query(
          "SELECT rowid, rkey, \(columns) FROM words WHERE rowid > \(last) ORDER BY rowid LIMIT 50",
          words
        ) { row in
          last = sqlite3_column_int64(row, 0)
          isMore = true
          let at = words.indices.map { Int(sqlite3_column_int64(row, Int32($0 + 2))) }
          guard let place = at.max(), place > 0 else { return }
          let find = TextFind(
            has: at.prefix(wanted).map { $0 > 0 },
            isUnwanted: at.dropFirst(wanted).contains { $0 > 0 })
          finds[text(row, 1)] = find
          if !find.isUnwanted { places[text(row, 1)] = place }
        }
      }
      for (rkey, place) in places {
        finds[rkey]?.passage = try passage(search, in: rkey, near: place)
      }
    }
    return finds
  }

  /// `place` is in the folded text. In the plain one the words are a little further on, by no
  /// more than all it's longer by, unless a letter such as "ß" was folded to two.
  private func passage(_ search: SearchQuery, in rkey: String, near place: Int) throws
    -> SearchPassage?
  {
    let from = max(1, place - 300)
    var part = ""
    var isEnd = false
    try lock.withLock {
      try query(
        """
        SELECT substr(plain, \(from), 900 + max(0, length(plain) - length(folded))),
          length(plain) FROM words WHERE rkey = ?
        """, [.text(rkey)]
      ) { row in
        part = text(row, 0)
        isEnd = from - 1 + part.unicodeScalars.count >= Int(sqlite3_column_int64(row, 1))
      }
    }
    let cut = (start: from > 1, end: !isEnd)
    if let found = SearchPassage(SearchText(plain: part), search, source: .text, cut: cut) {
      return found
    }
    try lock.withLock {
      try query("SELECT plain FROM words WHERE rkey = ?", [.text(rkey)]) { part = text($0, 0) }
    }
    return SearchPassage(SearchText(plain: part), search, source: .text)
  }

  func place(in rkey: String) throws -> KeptPlace? {
    try lock.withLock {
      var place: KeptPlace?
      try query("SELECT json FROM places WHERE rkey = ?", [.text(rkey)]) { row in
        place = try? decode(row, 0)
      }
      return place
    }
  }

  func keep(_ place: KeptPlace, in rkey: String) throws {
    let json = try JSONEncoder().encode(place)
    try lock.withLock {
      try run(
        "INSERT OR REPLACE INTO places (rkey, json) VALUES (?, ?)", .text(rkey), .blob(json))
    }
  }

  // MARK: Pictures

  private static func pictures(_ path: String) -> URL { URL(fileURLWithPath: path + "-pictures") }

  private func file(_ id: Int64) -> URL { pictures.appendingPathComponent(String(id)) }

  func picture(_ address: String, in rkey: String) throws -> Picture? {
    try lock.withLock {
      var picture: Picture?
      try query(
        "SELECT id, type FROM pictures WHERE rkey = ? AND address = ?",
        [.text(rkey), .text(address)]
      ) { row in
        guard let data = try? Data(contentsOf: file(sqlite3_column_int64(row, 0))) else { return }
        picture = Picture(data: data, type: text(row, 1))
      }
      return picture
    }
  }

  func hasPicture(_ address: String, in rkey: String) throws -> Bool {
    try lock.withLock {
      var found = false
      try query(
        "SELECT 1 FROM pictures WHERE rkey = ? AND address = ?", [.text(rkey), .text(address)]
      ) { _ in found = true }
      return found
    }
  }

  /// The folder is going: one that comes late mustn't be left in it.
  func closePictures() { lock.withLock { keepsPictures = false } }

  func keep(_ picture: Picture, _ address: String, in rkey: String) throws {
    try lock.withLock {
      guard keepsPictures else { throw Failure(message: "closed") }
      try transaction {
        try run(
          """
          INSERT INTO pictures (rkey, address, type, size) VALUES (?, ?, ?, \(picture.data.count))
          ON CONFLICT DO UPDATE SET type = excluded.type, size = excluded.size
          """, .text(rkey), .text(address), .text(picture.type))
        var id: Int64 = 0
        try query(
          "SELECT id FROM pictures WHERE rkey = ? AND address = ?", [.text(rkey), .text(address)]
        ) { id = sqlite3_column_int64($0, 0) }
        try picture.data.write(to: file(id), options: .atomic)
      }
    }
  }

  /// The version of each text whose pictures have all been asked for.
  func picturedVersions() throws -> [String: String] {
    try lock.withLock {
      var versions: [String: String] = [:]
      try query("SELECT rkey, version FROM pictured") { versions[text($0, 0)] = text($0, 1) }
      return versions
    }
  }

  func setPictured(_ rkey: String, version: String) throws {
    try lock.withLock {
      try run(
        "INSERT OR REPLACE INTO pictured (rkey, version) VALUES (?, ?)",
        .text(rkey), .text(version))
    }
  }

  /// In bytes, without the PDFs: they were asked for, and mustn't keep pictures from being fetched.
  func picturesSize() throws -> Int64 {
    try lock.withLock {
      var size: Int64 = 0
      try query("SELECT coalesce(sum(size), 0) FROM pictures WHERE type != ?", [.text(Picture.pdf)]) {
        size = sqlite3_column_int64($0, 0)
      }
      return size
    }
  }

  /// What sites' icons are kept under, in place of a save: they're every save's.
  static let icons = "icons"

  /// Saves' covers stay for as long as the save does, unlike the pictures in its text.
  private static func covers(_ rkey: String) -> String { "cover:" + rkey }

  func cover(_ id: String, of rkey: String) throws -> Picture? {
    try picture(id, in: Self.covers(rkey))
  }

  func hasCover(_ id: String, of rkey: String) throws -> Bool {
    try hasPicture(id, in: Self.covers(rkey))
  }

  func keepCover(_ picture: Picture, _ id: String, of rkey: String) throws {
    try keep(picture, id, in: Self.covers(rkey))
  }

  func dropPictures(notIn rkeys: Set<String>) throws {
    try lock.withLock {
      var gone: Set<String> = []
      let sql = """
        SELECT rkey FROM pictures UNION SELECT rkey FROM pictured
        EXCEPT SELECT 'cover:' || rkey FROM saves
        """
      try query(sql) { row in
        if text(row, 0) != Self.icons, !rkeys.contains(text(row, 0)) { gone.insert(text(row, 0)) }
      }
      for rkey in gone {
        try query("SELECT id FROM pictures WHERE rkey = ?", [.text(rkey)]) { row in
          try? FileManager.default.removeItem(at: file(sqlite3_column_int64(row, 0)))
        }
        try run("DELETE FROM pictures WHERE rkey = ?", .text(rkey))
        try run("DELETE FROM pictured WHERE rkey = ?", .text(rkey))
      }
    }
  }

  /// Once the whole library is here: what's left of saves that are gone.
  func dropOrphans() throws {
    try lock.withLock {
      try run(
        """
        DELETE FROM texts WHERE rkey NOT IN (SELECT rkey FROM saves);
        DELETE FROM words WHERE rkey NOT IN (SELECT rkey FROM saves);
        DELETE FROM places WHERE rkey NOT IN (SELECT rkey FROM saves);
        """)
    }
  }

  /// For tests: a save, and something done, that can't be read.
  func damage() throws {
    try run("UPDATE saves SET json = x'00'; INSERT INTO queue (id, json) VALUES ('x', x'00')")
  }

  private func clearLibrary() throws {
    try run("DELETE FROM saves; DELETE FROM collections; DELETE FROM sync")
  }

  // MARK: SQLite

  private enum Value {
    case text(String)
    case blob(Data)
    case null
  }

  private func failure() -> Failure {
    Failure(
      message: database.map { String(cString: sqlite3_errmsg($0)) } ?? "No database",
      code: database.map { sqlite3_errcode($0) } ?? SQLITE_ERROR)
  }

  private func transaction(_ body: () throws -> Void) throws {
    try run("BEGIN IMMEDIATE")
    do {
      try body()
      try run("COMMIT")
    } catch {
      try? run("ROLLBACK")
      throw error
    }
  }

  /// Statements without values.
  private func run(_ sql: String) throws {
    guard sqlite3_exec(database, sql, nil, nil, nil) == SQLITE_OK else { throw failure() }
  }

  private func run(_ sql: String, _ values: Value...) throws {
    try query(sql, values) { _ in }
  }

  private func query(
    _ sql: String, _ values: [Value] = [], _ eachRow: (OpaquePointer) throws -> Void
  ) throws {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
      throw failure()
    }
    defer { sqlite3_finalize(statement) }
    // SQLite makes its own copy.
    let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (index, value) in values.enumerated() {
      let place = Int32(index + 1)
      let result =
        switch value {
        case .null: sqlite3_bind_null(statement, place)
        case .text(let text): sqlite3_bind_text(statement, place, text, -1, copied)
        case .blob(let data):
          data.withUnsafeBytes {
            sqlite3_bind_blob(statement, place, $0.baseAddress, Int32($0.count), copied)
          }
        }
      guard result == SQLITE_OK else { throw failure() }
    }
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: try eachRow(statement)
      case SQLITE_DONE: return
      default: throw failure()
      }
    }
  }

  private func decode<T: Decodable>(_ row: OpaquePointer, _ column: Int32) throws -> T {
    guard let data = data(row, column) else { throw Failure(message: "An empty row") }
    return try JSONDecoder().decode(T.self, from: data)
  }

  private func data(_ row: OpaquePointer, _ column: Int32) -> Data? {
    sqlite3_column_blob(row, column).map {
      Data(bytes: $0, count: Int(sqlite3_column_bytes(row, column)))
    }
  }

  private func text(_ row: OpaquePointer, _ column: Int32) -> String {
    sqlite3_column_text(row, column).map { String(cString: $0) } ?? ""
  }
}
