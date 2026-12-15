// Where a call's sound goes on iPhone (2026-11-30): Speaker, Phone (earpiece),
// Earphones (wired) or Bluetooth. LiveKit's own iPhone code only knows
// "loudspeaker" and "iPhone's choice" (= Bluetooth if connected, else loudspeaker),
// so the earpiece couldn't be chosen while Bluetooth earphones were connected.
// iPhone picks the earpiece / Bluetooth / wired earphones by the microphone we
// prefer ("preferred input"); the loudspeaker is a separate override.
import AVFoundation

enum CallAudio {
  // Same as LiveKit's 'earpiece' setting, so the two don't keep changing it back and forth.
  static let options: AVAudioSession.CategoryOptions = [.allowAirPlay, .allowBluetooth, .allowBluetoothA2DP]
  private static let bluetoothInputs: Set<AVAudioSession.Port> = [.bluetoothHFP]
  private static let bluetoothOutputs: Set<AVAudioSession.Port> = [.bluetoothHFP, .bluetoothA2DP, .bluetoothLE]

  // What can be chosen right now, in button order: speaker, earpiece or headset, bluetooth.
  static func available() -> [String] {
    let session = AVAudioSession.sharedInstance()
    let inputs = (session.availableInputs ?? []).map(\.portType)
    let outputs = session.currentRoute.outputs.map(\.portType)
    var list = ["speaker"]
    list.append(inputs.contains(.headsetMic) || outputs.contains(.headphones) ? "headset" : "earpiece")
    if inputs.contains(where: { bluetoothInputs.contains($0) }) || outputs.contains(where: { bluetoothOutputs.contains($0) }) {
      list.append("bluetooth")
    }
    return list
  }

  // Where the sound is going now.
  static func current() -> String {
    guard let port = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType else { return "speaker" }
    if bluetoothOutputs.contains(port) { return "bluetooth" }
    switch port {
    case .builtInReceiver: return "earpiece"
    case .headphones, .usbAudio: return "headset"
    default: return "speaker"
    }
  }

  // ---- Earphones first (owner, 2026-12-15) ----
  // Connected Bluetooth or wired earphones take every call, audio and video.
  // Without them: loudspeaker for video calls, earpiece for audio calls.
  // Before, iPhone was left to pick, and a video call checked only the route at
  // that moment, so earphones still connecting lost to the loudspeaker.
  static var videoCall = false

  static func startRoute(video: Bool) -> String {
    let list = available()
    if list.contains("bluetooth") { return "bluetooth" }
    if list.contains("headset") { return "headset" }
    return video ? "speaker" : "earpiece"
  }

  // Start of a call (CallKit's didActivate, and again from JS once the call has joined).
  @discardableResult
  static func selectStart(video: Bool) -> String {
    videoCall = video
    let route = startRoute(video: video)
    select(route)
    return route
  }

  private static var watching = false
  // Earphones connected or taken off DURING a call: move the sound like a phone call does.
  static func watchEarphones() {
    guard !watching else { return }
    watching = true
    NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { note in
      let session = AVAudioSession.sharedInstance()
      // Only during a call (the app uses this sound setting only for calls).
      guard session.category == .playAndRecord, session.mode == .voiceChat else { return }
      guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
            let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }
      switch reason {
      case .newDeviceAvailable:
        // New earphones: move the sound to them (a Bluetooth link needs a moment).
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
          let route = startRoute(video: videoCall)
          if route == "bluetooth" || route == "headset" { select(route) }
        }
      case .oldDeviceUnavailable:
        // Earphones gone: back to the start output (iPhone itself would pick the earpiece).
        // Wait 1 s: the calling engine restarts its sound for the new output first, and
        // switching again in the middle of that restart can leave it silent.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
          repair()
        }
      default:
        break
      }
    }
  }

  // No output at all = the sound session isn't running (the button would still say "speaker").
  static func routeIsEmpty() -> Bool {
    AVAudioSession.sharedInstance().currentRoute.outputs.isEmpty
  }

  // Sound gone silent: switch the session back on if it stopped, then put the sound
  // where it belongs (earphones, else speaker for video / earpiece for audio).
  // Returns true if the session had stopped.
  @discardableResult
  static func repair() -> Bool {
    let stopped = routeIsEmpty()
    if stopped { CallRingManager.wakeCallAudio() }
    select(startRoute(video: videoCall))
    return stopped
  }

  static func select(_ route: String) {
    let session = AVAudioSession.sharedInstance()
    do {
      // Always the normal phone-call setting ("videoChat" / "defaultToSpeaker" would
      // keep forcing the loudspeaker); the loudspeaker is a separate override.
      if session.category != .playAndRecord || session.mode != .voiceChat || session.categoryOptions != options {
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
      }
      if route == "speaker" {
        // The phone's own microphone with the loudspeaker, even while earphones are
        // still connected (owner, 2026-12-15: the microphone must follow the output).
        try session.setPreferredInput((session.availableInputs ?? []).first { $0.portType == .builtInMic })
        try session.overrideOutputAudioPort(.speaker)
        return
      }
      try session.overrideOutputAudioPort(.none)
      let inputs = session.availableInputs ?? []
      let wanted: AVAudioSessionPortDescription?
      switch route {
      // Bluetooth / wired earphones: their own microphone. One without a microphone gets
      // nil = iPhone's choice (its own microphone): preferring the built-in microphone
      // here could pull the sound to the earpiece.
      case "bluetooth": wanted = inputs.first { bluetoothInputs.contains($0.portType) }
      case "headset": wanted = inputs.first { $0.portType == .headsetMic }
      default: wanted = inputs.first { $0.portType == .builtInMic } // earpiece
      }
      try session.setPreferredInput(wanted)
    } catch {
      NSLog("HomeBridge: couldn't move the call sound to \(route): \(error.localizedDescription)")
    }
  }
}
