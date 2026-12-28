import ImageIO
import SwiftUI
import UIKit

/// A picture from the text, shown over the whole screen.
@MainActor @Observable
final class EnlargedPicture: Identifiable {
  /// As the page drew it, until there's the whole of it.
  fileprivate(set) var image: UIImage
  let alt: String
  /// Where it was on the screen.
  let from: CGRect

  init(_ image: UIImage, alt: String, from: CGRect) {
    self.image = image
    self.alt = alt
    self.from = from
  }

  func sharpen(with data: Data) async {
    if let whole = await Task.detached(operation: { Self.image(data) }).value { image = whole }
  }

  /// Some are many times the size of the screen, and would fill the memory. Nil for one that
  /// only a web page can draw.
  nonisolated private static func image(_ data: Data) -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Double,
      let height = properties[kCGImagePropertyPixelHeight] as? Double, width > 0, height > 0
    else { return nil }
    let pixels = max(width, height) * min(1, (16_000_000 / (width * height)).squareRoot())
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: pixels,
      ] as [CFString: Any] as CFDictionary
    ).map { UIImage(cgImage: $0) }
  }
}

/// It grows out of its place in the text, and goes back there: with the button, or pulled down.
struct PictureViewer: View {
  let picture: EnlargedPicture
  let close: () -> Void
  @State private var isOpen = false
  @State private var isZoomed = false
  /// How far a finger has it from the middle.
  @State private var pull = CGSize.zero
  @Environment(\.accessibilityReduceMotion) private var reducesMotion

  var body: some View {
    ZStack {
      GeometryReader { screen in
        let size = screen.size
        let away = min(1, abs(Double(pull.height)) / 500)
        let image = picture.image.size
        let fit = min(size.width / image.width, size.height / image.height)
        let grows = !isOpen && !reducesMotion
        let scale: Double =
          grows ? picture.from.width / (image.width * fit) : 1 - 0.25 * away
        let aside =
          grows
          ? CGSize(
            width: picture.from.midX - size.width / 2, height: picture.from.midY - size.height / 2)
          : pull
        Color.black.opacity(isOpen ? 1 - 0.7 * away : 0)
        ZoomablePicture(
          image: picture.image, isOpen: isOpen, isZoomed: $isZoomed, pull: $pull, letGo: letGo
        )
        .scaleEffect(scale)
        .offset(aside)
        .opacity(isOpen || grows ? 1 : 0)
        .accessibilityElement()
        .accessibilityLabel(picture.alt.isEmpty ? "Picture" : picture.alt)
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("enlarged")
      }
      .ignoresSafeArea()
      VStack {
        Button(action: goBack) {
          Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44)
            .contentShape(.circle)
        }
        .accessibilityLabel("Close picture")
        .buttonStyle(.plain)
        .floats(in: .circle)
        .frame(maxWidth: .infinity, alignment: .trailing)
        Spacer()
        if !picture.alt.isEmpty, !isZoomed {
          Text(picture.alt).font(.footnote).lineLimit(4).multilineTextAlignment(.center)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(.black.opacity(0.6), in: .rect(cornerRadius: 12))
            .allowsHitTesting(false).accessibilityHidden(true)
            .transition(.opacity)
        }
      }
      .padding(.horizontal, 16).padding(.vertical, 8)
      .environment(\.colorScheme, .dark)
      .opacity(isOpen && pull == .zero ? 1 : 0)
      .animation(.easeOut(duration: 0.2), value: isZoomed)
      .animation(.easeOut(duration: 0.2), value: pull == .zero)
    }
    .accessibilityAction(.escape) { goBack() }
    .onAppear { withAnimation(.snappy(duration: 0.3)) { isOpen = true } }
  }

  private func letGo(_ speed: Double) {
    if pull.height + 0.2 * speed > 140 {
      goBack()
    } else {
      withAnimation(.snappy(duration: 0.25)) { pull = .zero }
    }
  }

  private func goBack() {
    withAnimation(.snappy(duration: 0.28)) {
      isOpen = false
      pull = .zero
    } completion: {
      close()
    }
  }
}

private struct ZoomablePicture: UIViewRepresentable {
  let image: UIImage
  let isOpen: Bool
  @Binding var isZoomed: Bool
  @Binding var pull: CGSize
  let letGo: (Double) -> Void

  func makeUIView(context: Context) -> ZoomView { ZoomView() }

  func updateUIView(_ view: ZoomView, context: Context) {
    view.image = image
    view.onZoom = { if isZoomed != $0 { isZoomed = $0 } }
    view.onPull = { pull = $0 }
    view.onLetGo = letGo
    if !isOpen { view.setZoomScale(1, animated: true) }
  }
}

private final class ZoomView: UIScrollView, UIScrollViewDelegate {
  var image: UIImage? {
    didSet {
      guard image !== oldValue else { return }
      picture.image = image
      setNeedsLayout()
    }
  }
  var onZoom: ((Bool) -> Void)?
  var onPull: ((CGSize) -> Void)?
  var onLetGo: ((Double) -> Void)?
  private let picture = UIImageView()
  private lazy var pullDown = UIPanGestureRecognizer(target: self, action: #selector(pulled))
  /// The screen and the picture's shape it was last fitted to.
  private var fitted = (screen: CGSize.zero, shape: 0.0)

  init() {
    super.init(frame: .zero)
    delegate = self
    contentInsetAdjustmentBehavior = .never
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    // Many a diagram is drawn in black on nothing.
    picture.backgroundColor = .white
    addSubview(picture)
    let double = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
    double.numberOfTapsRequired = 2
    addGestureRecognizer(double)
    pullDown.maximumNumberOfTouches = 1
    addGestureRecognizer(pullDown)
  }

  required init?(coder: NSCoder) { fatalError("Not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    if let image, bounds.width > 0, image.size.width > 0 {
      let shape = image.size.height / image.size.width
      if fitted.screen != bounds.size || abs(fitted.shape / shape - 1) > 0.02 {
        fitted = (bounds.size, shape)
        zoomScale = 1
        let width = min(bounds.width, bounds.height / shape)
        picture.frame = CGRect(x: 0, y: 0, width: width, height: width * shape)
        contentSize = picture.frame.size
        // A tall one has to grow a lot to be read.
        maximumZoomScale = max(5, 2 * bounds.width / width)
      }
    }
    picture.frame.origin = CGPoint(
      x: max(0, (bounds.width - picture.frame.width) / 2),
      y: max(0, (bounds.height - picture.frame.height) / 2))
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    setNeedsLayout()
    onZoom?(isZoomed)
  }

  private var isZoomed: Bool { zoomScale > 1.01 }

  @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
    if isZoomed { return setZoomScale(1, animated: true) }
    let scale = max(2.5, bounds.width / picture.frame.width)
    let point = tap.location(in: picture)
    let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
    zoom(
      to: CGRect(
        x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width,
        height: size.height), animated: true)
  }

  @objc private func pulled() {
    let way = pullDown.translation(in: window)
    switch pullDown.state {
    case .changed: onPull?(CGSize(width: way.x, height: way.y))
    case .ended: onLetGo?(pullDown.velocity(in: window).y)
    case .cancelled, .failed: onLetGo?(-.infinity)
    default: break
    }
  }

  /// All of it on the screen, a finger pulls it away. Zoomed, it moves it about.
  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    if gesture == pullDown {
      let speed = pullDown.velocity(in: window)
      return !isZoomed && speed.y > abs(speed.x)
    }
    if gesture == panGestureRecognizer, !isZoomed { return false }
    return super.gestureRecognizerShouldBegin(gesture)
  }
}
