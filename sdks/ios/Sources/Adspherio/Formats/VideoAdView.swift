// Video ads in apps (plan 15 U6, S4, R12, R17): `AVPlayer` on an `AVPlayerLayer`, muted autoplay
// while at least half on screen, paused when away. Events: start, quartiles, complete, view (after
// `cpvViewSeconds` of real play), mute/unmute and skip. The SDK never changes the app's
// `AVAudioSession` category.
import AVFoundation
import UIKit

/// The player shared by `VideoAdView` and video interstitials.
@MainActor
final class VideoPlaybackView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }

    let player: AVPlayer
    let video: VideoBody
    let events: AdEvents
    private let viewSeconds: Double
    private(set) var watched: Double = 0
    private var lastTime: Double = 0
    private(set) var started = false
    private(set) var completed = false
    private(set) var wantsToPlay = false
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private let muteButton = UIButton(type: .system)
    private let ctaButton = UIButton(type: .system)
    private let skipButton = UIButton(type: .system)
    private let showSkip: Bool

    var onFirstPlay: (() -> Void)?
    var onClick: ((UIEvent?) -> Void)?
    var onComplete: (() -> Void)?
    var onSkip: (() -> Void)?

    init(video: VideoBody, url: URL, events: AdEvents, cpvViewSeconds: Int, showSkip: Bool) {
        self.video = video
        self.events = events
        self.showSkip = showSkip
        let duration = Double(video.durationMs) / 1_000
        let cpv = Double(cpvViewSeconds > 0 ? cpvViewSeconds : 10)
        viewSeconds = duration > 0 ? min(cpv, duration) : cpv
        player = AVPlayer(url: url)
        super.init(frame: .zero)
        backgroundColor = .black
        player.isMuted = true
        player.actionAtItemEnd = .pause
        (layer as? AVPlayerLayer)?.player = player
        (layer as? AVPlayerLayer)?.videoGravity = .resizeAspect
        setUpButtons()
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 4), queue: .main
        ) { [weak self] time in
            MainActor.assumeIsolated { self?.progress(time.seconds) }
        }
        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: player.currentItem, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.finished() }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    /// Called when the view goes away for good.
    func release() {
        player.pause()
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        endObserver = nil
        (layer as? AVPlayerLayer)?.player = nil
    }

    var isPlaying: Bool { player.timeControlStatus == .playing }

    func play() {
        guard !completed else { return }
        wantsToPlay = true
        player.play()
    }

    func pause() {
        wantsToPlay = false
        player.pause()
    }

    private func setUpButtons() {
        func style(_ button: UIButton, _ title: String, _ color: UIColor) {
            button.configuration = AdButton.configuration(title: title, color: color)
            button.translatesAutoresizingMaskIntoConstraints = false
            addSubview(button)
        }
        style(muteButton, "Unmute", UIColor.black.withAlphaComponent(0.6))
        style(ctaButton, video.ctaText ?? "Learn more", AdButton.orange)
        style(skipButton, "Skip ›", UIColor.black.withAlphaComponent(0.6))
        skipButton.isHidden = true
        muteButton.accessibilityLabel = "Unmute the ad"
        muteButton.addTarget(self, action: #selector(toggleMute(_:forEvent:)), for: .touchUpInside)
        ctaButton.addTarget(self, action: #selector(cta(_:forEvent:)), for: .touchUpInside)
        skipButton.addTarget(self, action: #selector(skip(_:forEvent:)), for: .touchUpInside)
        NSLayoutConstraint.activate([
            muteButton.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            muteButton.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            ctaButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            ctaButton.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            skipButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            skipButton.bottomAnchor.constraint(equalTo: ctaButton.topAnchor, constant: -8),
        ])
    }

    @objc private func toggleMute(_ sender: UIButton, forEvent event: UIEvent?) {
        guard RealTap.isReal(event) else { return }
        player.isMuted.toggle()
        muteButton.configuration?.title = player.isMuted ? "Unmute" : "Mute"
        muteButton.accessibilityLabel = player.isMuted ? "Unmute the ad" : "Mute the ad"
        events.track(player.isMuted ? .videoMute : .videoUnmute)
    }

    @objc private func cta(_ sender: UIButton, forEvent event: UIEvent?) {
        guard RealTap.isReal(event) else { return }
        onClick?(event)
    }

    @objc private func skip(_ sender: UIButton, forEvent event: UIEvent?) {
        guard RealTap.isReal(event) else { return }
        skipNow()
    }

    func skipNow() {
        guard !completed else { return }
        events.send(.videoSkip)
        pause()
        onSkip?()
    }

    /// Every 0.25 s of play: watched time, quartiles, the view and the skip button.
    func progress(_ now: Double, playing: Bool? = nil) {
        guard now.isFinite else { return }
        if (playing ?? isPlaying) && !started {
            started = true
            events.send(.rendered)
            events.send(.videoStart)
            onFirstPlay?()
        }
        if now > lastTime && now - lastTime < 1.5 { watched += now - lastTime }
        lastTime = now
        let itemDuration = player.currentItem?.duration.seconds ?? .nan
        let duration = itemDuration.isFinite && itemDuration > 0 ? itemDuration : Double(video.durationMs) / 1_000
        if duration > 0 && started {
            let part = now / duration
            if part >= 0.25 { events.send(.videoQ25) }
            if part >= 0.5 { events.send(.videoQ50) }
            if part >= 0.75 { events.send(.videoQ75) }
        }
        if started && watched >= viewSeconds - 0.25 { events.send(.videoView, watched: watched.rounded()) }
        if showSkip && video.skippable && skipButton.isHidden && now >= Double(video.skipAfterSeconds) {
            skipButton.isHidden = false
        }
    }

    private func finished() {
        guard !completed else { return }
        completed = true
        wantsToPlay = false
        if !started {
            started = true
            events.send(.rendered)
            events.send(.videoStart)
        }
        events.send(.videoComplete)
        events.send(.videoView, watched: watched.rounded())
        skipButton.isHidden = true
        onComplete?()
    }
}

/// The SDK's small buttons (close, mute, skip, call to action).
@MainActor
enum AdButton {
    static let orange = UIColor(red: 1, green: 0.478, blue: 0.102, alpha: 1)

    static func configuration(title: String, color: UIColor) -> UIButton.Configuration {
        var configuration = UIButton.Configuration.filled()
        configuration.title = title
        configuration.baseBackgroundColor = color
        configuration.baseForegroundColor = .white
        configuration.cornerStyle = .small
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 10, bottom: 6, trailing: 10)
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var attributes = attributes
            attributes.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
            return attributes
        }
        return configuration
    }
}

private extension AdEvents {
    /// Mute and unmute can happen more than once.
    func track(_ event: Contract.Event) {
        SdkCore.shared?.track(token, event)
    }
}

/// An inline (outstream) video ad (U6).
@MainActor
public final class VideoAdView: UIView, AdspherioAd {
    public let unitId: String
    public weak var delegate: AdspherioAdDelegate?

    /// Width / height of the loaded video (16:9 until one is loaded).
    public private(set) var aspectRatio: CGFloat = 16.0 / 9.0

    private var playback: VideoPlaybackView?
    private var posterView: UIImageView?
    private var tracker: ViewabilityTracker?
    private var clickURL: URL?
    private var loadTask: Task<Void, Never>?
    private var shown = false
    private var clickGap = ClickGap()

    public init(unitId: String) {
        self.unitId = unitId
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 180))
        clipsToBounds = true
        backgroundColor = .black
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    public func load() {
        guard let core = SdkCore.shared else {
            delegate?.adFailed(self, error: AdError(.notInitialized, "call Adspherio.initialize first"))
            return
        }
        guard loadTask == nil else { return }
        loadTask = Task { [weak self] in
            guard let self else { return }
            let result = await core.requestAd(unit: unitId)
            defer { loadTask = nil }
            switch result {
            case let .failure(error):
                delegate?.adFailed(self, error: error)
            case let .success(answer):
                guard answer.format == "video", let video = answer.video, let url = core.url(video.url) else {
                    delegate?.adFailed(self, error: AdError(.internal, "the video could not be loaded"))
                    return
                }
                let poster = await core.image(video.posterUrl)
                display(answer, video: video, url: url, poster: poster, core: core)
                delegate?.adLoaded(self)
                if window != nil { tracker?.start() }
            }
        }
    }

    public func destroy() {
        loadTask?.cancel()
        loadTask = nil
        tracker?.stop()
        tracker = nil
        playback?.release()
        playback?.removeFromSuperview()
        playback = nil
        posterView?.removeFromSuperview()
        posterView = nil
    }

    private func display(_ answer: AdResponseBody, video: VideoBody, url: URL, poster: UIImage?, core: SdkCore) {
        destroy()
        shown = false
        if video.width > 0 && video.height > 0 { aspectRatio = CGFloat(video.width) / CGFloat(video.height) }
        invalidateIntrinsicContentSize()
        clickURL = core.url(answer.clickUrl)
        let events = AdEvents(token: answer.token)
        let playback = VideoPlaybackView(
            video: video, url: url, events: events,
            cpvViewSeconds: answer.rules?.cpvViewSeconds ?? 10, showSkip: true)
        playback.frame = bounds
        playback.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(playback)
        if let poster {
            let posterView = UIImageView(image: poster)
            posterView.contentMode = .scaleAspectFit
            posterView.frame = bounds
            posterView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            posterView.isUserInteractionEnabled = false
            insertSubview(posterView, aboveSubview: playback)
            self.posterView = posterView
        }
        playback.onFirstPlay = { [weak self] in
            guard let self else { return }
            posterView?.removeFromSuperview()
            posterView = nil
            if !shown {
                shown = true
                delegate?.adShown(self)
            }
        }
        playback.onClick = { [weak self] _ in self?.click() }
        playback.onSkip = { [weak self] in
            guard let self else { return }
            tracker?.stop()
            playback.isHidden = true
            delegate?.adClosed(self)
        }
        self.playback = playback
        tracker = ViewabilityTracker(
            view: playback,
            requiredMs: answer.rules?.viewableMs ?? 2_000,
            minPercent: answer.rules?.minVisiblePercent ?? Contract.Rules.minVisiblePercent,
            condition: { [weak playback] in playback?.isPlaying == true },
            keepSampling: true,
            // Muted autoplay while at least half on screen in the foreground, paused when away.
            onSample: { [weak playback] percent, foreground in
                guard let playback, !playback.completed, !playback.isHidden else { return }
                if percent >= Contract.Rules.minVisiblePercent && foreground {
                    if !playback.wantsToPlay { playback.play() }
                } else if playback.wantsToPlay {
                    playback.pause()
                }
            },
            onViewable: { events.send(.viewable) }
        )
    }

    override public var intrinsicContentSize: CGSize {
        CGSize(width: UIView.noIntrinsicMetric, height: UIView.noIntrinsicMetric)
    }

    override public func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            tracker?.stop()
            playback?.pause()
        } else {
            tracker?.start()
        }
    }

    private func click() {
        guard let url = clickURL, shown, clickGap.allow() else { return }
        delegate?.adClicked(self)
        playback?.pause()
        ClickOpener.open(url, from: self)
    }

    // MARK: For tests

    var playbackView: VideoPlaybackView? { playback }
    var viewabilityTracker: ViewabilityTracker? { tracker }
}
