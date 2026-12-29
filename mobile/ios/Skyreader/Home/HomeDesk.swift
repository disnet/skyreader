import SkyreaderKit
import SwiftUI

/// The Desk from a step further back: each of its pages, open where the reader left it, and a
/// place for one more.
struct HomeDesk: View {
  static let cornerRadius = 18.0
  /// What `HomeReading.centered` is there.
  static let emptyPlace = "empty"

  let pieces: [Save]
  let loose: String?
  @Bindable var home: HomeReading
  @Environment(LibraryModel.self) private var model
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  private var layout: PageLayout { home.layout }
  private var width: Double { max(1, min(0.62 * layout.width, 520)) }
  private var height: Double { max(1, min(330, 0.4 * layout.height)) }

  var body: some View {
    ScrollView(.horizontal) {
      HStack(alignment: .top, spacing: 16) {
        ForEach(pieces) { piece($0) }
        emptyPlace.id(Self.emptyPlace)
      }
      .scrollTargetLayout()
    }
    .contentMargins(
      .horizontal, max(0, (layout.width - 2 * layout.origin.x - width) / 2), for: .scrollContent
    )
    .scrollTargetBehavior(.viewAligned(limitBehavior: .always))
    .scrollPosition(id: $home.centered, anchor: .center)
    .scrollIndicators(.hidden)
    .scrollClipDisabled()
    .buttonStyle(.plain)
  }

  private func piece(_ save: Save) -> some View {
    Button {
      home.open(save.rkey, at: .desk(save.rkey))
    } label: {
      VStack(spacing: 2) {
        face(save).spot(.desk(save.rkey), in: home)
        Text(save.displayTitle).font(.headline)
          .lineLimit(typeSize.isAccessibilitySize ? 2 : 1).padding(.top, 11)
        let isLoose = save.rkey == loose
        let time = [isLoose ? "Loose" : nil, save.time].compactMap { $0 }
        if !time.isEmpty {
          Text(time.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
            .accessibilityLabel(
              [isLoose ? "Loose" : nil, save.spokenTime ?? save.time].compactMap { $0 }
                .joined(separator: ", "))
        }
      }
      .frame(width: width)
      .contentShape(.rect)
    }
    .contextMenu { HomeActions(save: save) }
    .accessibilityIdentifier("home-piece")
    .overlay(alignment: .topTrailing) {
      if save.rkey == loose, !home.isOut(.desk(save.rkey)) { pin(save) }
    }
  }

  /// Over the foot of the page, where nothing moves when it goes.
  private func pin(_ save: Save) -> some View {
    Button {
      model.changeDesk { $0.keep(save.rkey) }
      AccessibilityNotification.Announcement("Kept on your Desk").post()
    } label: {
      Label("Keep", systemImage: "pin").font(.subheadline.weight(.semibold))
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 14).frame(minHeight: 44).contentShape(.capsule)
    }
    .floats(in: .capsule)
    .accessibilityLabel("Keep “\(save.displayTitle)” on your Desk")
    .accessibilityHint("Or the next one you open takes its place")
    .accessibilityIdentifier("home-keep")
    .padding(.trailing, 10)
    .frame(height: height - 14, alignment: .bottom)
    .transition(.opacity)
  }

  private func face(_ save: Save) -> some View {
    let kept = home.pictures.kept[save.rkey]
    // Not from before the phone was turned.
    let picture = kept.flatMap { $0.pose.layout == layout ? $0.picture.image : nil }
    let scale = width / max(1, layout.width)
    let shape = RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
    let isOut = home.isOut(.desk(save.rkey))
    // The page lands there straight, and then lies loose.
    let tilt = save.rkey == loose && !isOut ? Desk.tilt : 0
    return ZStack {
      PieceFace(save: save, picture: nil, layout: layout)
      if picture != nil {
        PieceFace(save: save, picture: picture, layout: layout).transition(.opacity)
      }
    }
    .animation(.easeOut(duration: 0.2), value: picture == nil)
    .frame(width: layout.width, height: layout.height)
    .scaleEffect(scale, anchor: .topLeading)
    .frame(width: width, height: height, alignment: .topLeading)
    .overlay(alignment: .bottom) {
      VStack(spacing: 0) {
        LinearGradient(
          colors: [Color(.page).opacity(0), Color(.page)], startPoint: .top, endPoint: .bottom
        )
        .frame(height: 34)
        ZStack(alignment: .leading) {
          Color(.systemFill)
          Color.accentColor.frame(width: max(18, width * (save.fractionRead ?? 0)))
        }
        .background(Color(.page))
        .frame(height: 4)
      }
    }
    .overlay(alignment: .topTrailing) { ticks(kept?.marks ?? []) }
    .clipShape(shape)
    .background { shape.fill(Color(.page)).shadow(color: .black.opacity(0.17), radius: 12, y: 6) }
    .rotationEffect(.degrees(tilt))
    .animation(reducesMotion || isOut ? nil : .easeOut(duration: 0.25), value: tilt)
    .opacity(isOut ? 0 : 1)
    .accessibilityHidden(true)
  }

  private func ticks(_ marks: [Double]) -> some View {
    ZStack(alignment: .topTrailing) {
      ForEach(Array(marks.enumerated()), id: \.offset) { _, place in
        UnevenRoundedRectangle(topLeadingRadius: 3, bottomLeadingRadius: 3)
          .fill(Color(.tick)).frame(width: 8, height: 5)
          .offset(y: 10 + place * (height - 30))
      }
    }
  }

  private var emptyPlace: some View {
    Button {
      home.isPicking = true
    } label: {
      VStack(spacing: 8) {
        Image(systemName: "plus").font(.title2.weight(.medium))
        Text("Find something to read").multilineTextAlignment(.center)
      }
      .foregroundStyle(Color(.secondaryLabel))
      .padding(20)
      .frame(width: width, height: height)
      .overlay {
        RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
          .strokeBorder(.secondary, style: StrokeStyle(lineWidth: 2, dash: [8, 7])).opacity(0.5)
      }
      .contentShape(.rect)
    }
    .accessibilityIdentifier("home-empty-place")
  }
}

/// What the Desk's empty place opens, over Home.
struct HomePicker: View {
  let home: HomeReading
  @Environment(LibraryModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    // The keyboard makes it smaller, and nothing else does.
    GeometryReader { screen in
      ZStack {
        if home.isPicking {
          Color.black.opacity(0.25).contentShape(.rect).onTapGesture { close() }
            .accessibilityHidden(true).transition(.opacity)
          DeskPicker(
            library: model, there: model.desk.pieces.compactMap { model.library.saves[$0] },
            layout: home.layout, keyboard: 0, leading: 14,
            choose: { home.choose($0, on: model) }, close: close
          )
          .frame(width: screen.size.width, height: screen.size.height)
          .transition(
            reducesMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.85, anchor: .top)))
        }
      }
      .animation(.easeOut(duration: 0.25), value: home.isPicking)
    }
    .ignoresSafeArea(.container)
    .allowsHitTesting(home.isPicking)
  }

  private func close() { home.isPicking = false }
}

/// What holding a piece on Home offers.
struct HomeActions: View {
  let save: Save
  @Environment(LibraryModel.self) private var model
  @Environment(LibraryPrompts.self) private var prompts

  var body: some View {
    let place = model.desk.pieces.firstIndex(of: save.rkey)
    let isLoose = model.desk.loose == save.rkey
    if isLoose {
      Button("Keep on your Desk", systemImage: "pin") {
        model.changeDesk { $0.keep(save.rkey) }
      }
    }
    if let place {
      Button("Take off your Desk", systemImage: "rectangle.stack.badge.minus") {
        take()
        prompts.done = Done("Off your Desk") { putBack(at: place, loose: isLoose) }
      }
    } else {
      Button("Put on your Desk", systemImage: "rectangle.stack.badge.plus") {
        put(at: 0)
        prompts.done = Done("On your Desk") { take() }
      }
    }
    if save.isArchived {
      Button("Move to Inbox", systemImage: "tray.and.arrow.up") {
        model.perform(.archive(save: save.rkey, false))
      }
    } else {
      Button("Archive", systemImage: "archivebox") {
        let rkey = save.rkey
        let time = save.resurfaceAt
        model.perform(.archive(save: rkey, true))
        // Or it would stay where it's waiting.
        model.cameBack(rkey)
        prompts.done = Done("Archived") {
          model.perform(.archive(save: rkey, false))
          if model.library.saves[rkey]?.resurfaceAt != time {
            model.perform(.resurface(save: rkey, at: time))
          }
          if let place { putBack(at: place, loose: isLoose) }
        }
      }
    }
  }

  private func putBack(at place: Int, loose isLoose: Bool) {
    model.changeDesk { $0.putBack(save.rkey, at: place, loose: isLoose) }
  }

  private func put(at place: Int) { model.changeDesk { $0.put(save.rkey, at: place) } }

  private func take() {
    model.changeDesk { $0.take(save.rkey) }
  }
}
