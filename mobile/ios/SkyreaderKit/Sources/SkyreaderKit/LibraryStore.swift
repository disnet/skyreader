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
  }

  struct Contents: Sendable {
    /// As the server sent it, without `queue`.
    var library = Library()
    /// Oldest first.
    var queue: [Queued] = []
    var cursor: String?
  }

  struct Queued: Sendable {
    var action: Action
    /// The server has it, but what it made of it hasn't come back.
    var isSent = false
  }

  /// Raised when a kept save no longer holds all it should: the library is then fetched anew.
  private static let version = 1

  private var database: OpaquePointer?
  private let lock = NSLock()

  /// At `path`, or in memory only.
  public init(path: String?) throws {
    let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
    guard sqlite3_open_v2(path ?? ":memory:", &database, flags, nil) == SQLITE_OK else {
      let failure = failure()
      sqlite3_close_v2(database)
      throw failure
    }
    try run("PRAGMA journal_mode = WAL")
    try run(
      """
      CREATE TABLE IF NOT EXISTS saves (rkey TEXT PRIMARY KEY, json BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, json BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS queue (
        n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json BLOB NOT NULL,
        sent INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sync (one INTEGER PRIMARY KEY CHECK (one = 1), cursor TEXT);
      """)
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

  func load() throws -> Contents {
    try lock.withLock {
      var contents = Contents()
      try query("SELECT json FROM saves") { row in
        let save: Save = try decode(row, 0)
        contents.library.saves[save.rkey] = save
      }
      try query("SELECT json FROM collections") { row in
        let collection: ShelfCollection = try decode(row, 0)
        contents.library.collections[collection.id] = collection
      }
      try query("SELECT json, sent FROM queue ORDER BY n") { row in
        let action: Action = try decode(row, 0)
        contents.queue.append(Queued(action: action, isSent: sqlite3_column_int(row, 1) != 0))
      }
      try query("SELECT cursor FROM sync") { row in
        contents.cursor = sqlite3_column_text(row, 0).map { String(cString: $0) }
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
        try run("INSERT OR REPLACE INTO sync (one, cursor) VALUES (1, ?)", .text(page.cursor))
      }
    }
  }

  func enqueue(_ action: Action) throws {
    let json = try JSONEncoder().encode(action)
    try lock.withLock {
      try run("INSERT INTO queue (id, json) VALUES (?, ?)", .text(action.id), .blob(json))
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

  private func clearLibrary() throws {
    try run("DELETE FROM saves; DELETE FROM collections; DELETE FROM sync")
  }

  // MARK: SQLite

  private enum Value {
    case text(String)
    case blob(Data)
  }

  private func failure() -> Failure {
    Failure(message: database.map { String(cString: sqlite3_errmsg($0)) } ?? "No database")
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
    guard let bytes = sqlite3_column_blob(row, column) else {
      throw Failure(message: "An empty row")
    }
    let data = Data(bytes: bytes, count: Int(sqlite3_column_bytes(row, column)))
    return try JSONDecoder().decode(T.self, from: data)
  }
}
