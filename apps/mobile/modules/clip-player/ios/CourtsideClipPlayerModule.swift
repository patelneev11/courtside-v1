import AVFoundation
import ExpoModulesCore

public final class CourtsideClipPlayerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CourtsideClipPlayer")
    View(CourtsideClipPlayerView.self) {
      Events("onPlaybackError", "onPlaybackEnd")
      Prop("url") { (view: CourtsideClipPlayerView, value: String) in view.load(value) }
      Prop("playing") { (view: CourtsideClipPlayerView, value: Bool) in view.playing = value }
      Prop("seek") { (view: CourtsideClipPlayerView, value: [String: Double]) in view.seek(value["positionMs"] ?? 0) }
    }
  }
}

final class CourtsideClipPlayerView: ExpoView {
  let onPlaybackError = EventDispatcher()
  let onPlaybackEnd = EventDispatcher()
  private let player = AVPlayer()
  private let videoLayer = AVPlayerLayer()
  private var status: NSKeyValueObservation?
  private var endObserver: NSObjectProtocol?
  private var failureObserver: NSObjectProtocol?

  var playing = false {
    didSet {
      if playing && window != nil {
        player.play()
      } else {
        player.pause()
      }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    videoLayer.player = player
    layer.addSublayer(videoLayer)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    videoLayer.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { player.pause() }
  }

  func load(_ value: String) {
    guard let url = URL(string: value), url.scheme == "https" else {
      onPlaybackError()
      return
    }
    let item = AVPlayerItem(url: url)
    removeObservers()
    player.replaceCurrentItem(with: item)
    status = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
      if item.status == .failed {
        DispatchQueue.main.async { self?.onPlaybackError() }
      }
    }
    endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
      self?.player.seek(to: .zero)
      self?.onPlaybackEnd()
    }
    failureObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] _ in
      self?.onPlaybackError()
    }
  }

  func seek(_ ms: Double) {
    player.seek(to: CMTime(seconds: ms / 1000, preferredTimescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private func removeObservers() {
    status?.invalidate()
    if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
    if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }
  }

  deinit {
    removeObservers()
    player.pause()
  }
}
