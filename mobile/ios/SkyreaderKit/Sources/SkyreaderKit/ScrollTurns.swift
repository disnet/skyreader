/// Which way a reader is scrolling, once they've gone far enough that way to mean it.
public struct ScrollTurns: Sendable {
  public enum Way: Sendable { case down, up }

  /// Reading on is plain at once. Back up a little could be only a finger settling.
  private static let down = 12.0
  private static let up = 36.0

  private var offset = 0.0
  /// How far since it last turned: below zero for up.
  private var travel = 0.0

  public init() {}

  /// Got there some other way than by the reader's finger.
  public mutating func rest(at offset: Double) {
    self.offset = offset
    travel = 0
  }

  public mutating func move(to offset: Double) -> Way? {
    let step = offset - self.offset
    self.offset = offset
    travel = step * travel < 0 ? step : travel + step
    return travel > Self.down ? .down : travel < -Self.up ? .up : nil
  }
}
