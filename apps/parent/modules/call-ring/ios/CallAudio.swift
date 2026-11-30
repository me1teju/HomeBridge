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

  static func select(_ route: String) {
    let session = AVAudioSession.sharedInstance()
    do {
      // Always the normal phone-call setting ("videoChat" / "defaultToSpeaker" would
      // keep forcing the loudspeaker); the loudspeaker is a separate override.
      if session.category != .playAndRecord || session.mode != .voiceChat || session.categoryOptions != options {
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
      }
      if route == "speaker" {
        try session.setPreferredInput(nil)
        try session.overrideOutputAudioPort(.speaker)
        return
      }
      try session.overrideOutputAudioPort(.none)
      let inputs = session.availableInputs ?? []
      let wanted: AVAudioSessionPortDescription?
      switch route {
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
