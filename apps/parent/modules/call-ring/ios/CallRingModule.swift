// What the JS side (modules/call-ring/index.ts) can call on iPhone. Same names as
// the Android module (android/.../CallRingModule.kt); Android-only ones are no-ops.
import AVFoundation
import ExpoModulesCore
import UIKit

public class CallRingModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CallRing")
    Events("onAnswer", "onDecline", "onHangUp", "onVoipToken", "onMute", "onBusy")

    OnCreate {
      DispatchQueue.main.async { CallRingManager.shared.start() } // normally already started by CallRingAppDelegate
      CallRingManager.shared.emit = { [weak self] name, body in self?.sendEvent(name, body) }
    }
    OnDestroy {
      CallRingManager.shared.emit = nil
    }

    // ---- Ringing (same as Android) ----
    Function("showIncoming") { (callId: String, name: String, video: Bool) in
      DispatchQueue.main.async { CallRingManager.shared.showIncoming(callId: callId, name: name, video: video) }
    }
    Function("cancelIncoming") { (callId: String) in
      DispatchQueue.main.async { CallRingManager.shared.cancelIncoming(callId: callId) }
    }
    Function("takePendingAnswer") { () -> String? in CallRingManager.shared.takePendingAnswer() }
    Function("takePendingDecline") { () -> String? in CallRingManager.shared.takePendingDecline() }
    // Already on a mobile / WhatsApp call? (Same name as Android.)
    Function("isOnOtherCall") { () -> Bool in CallRingManager.shared.isOnOtherCall() }

    // ---- iPhone only ----
    // The call ended in the app: close Apple's call too.
    Function("endCall") { (callId: String) in
      DispatchQueue.main.async { CallRingManager.shared.endCall(callId: callId) }
    }
    // Mute pressed in the app → same on Apple's call screen.
    Function("setCallMuted") { (muted: Bool) in
      DispatchQueue.main.async { CallRingManager.shared.setMuted(muted) }
    }
    // Call sound: Speaker / Phone (earpiece) / Earphones / Bluetooth (CallAudio.swift).
    Function("audioRoutes") { () -> [String] in CallAudio.available() }
    Function("audioRoute") { () -> String in CallAudio.current() }
    Function("setAudioRoute") { (route: String) in CallAudio.select(route) }
    // Call sound gone silent: is the sound session stopped, and switch it back on (builds from 2026-12-15).
    Function("isAudioRouteEmpty") { () -> Bool in CallAudio.routeIsEmpty() }
    Function("repairCallAudio") { () -> Bool in CallAudio.repair() }
    // Start of a call: earphones if connected, else speaker (video) / earpiece (audio). Builds from 2026-12-15.
    Function("selectStartAudioRoute") { (video: Bool) -> String in CallAudio.selectStart(video: video) }
    // Calls that rang while on another call, not yet reported to the server (builds from 2026-12-01).
    Function("takePendingBusy") { () -> [String] in CallRingManager.shared.takePendingBusy() }
    // App swiped away during a call: tell the server we left (builds from 2026-12-15).
    Function("setLeaveOnQuit") { (callId: String, url: String, key: String, token: String) in
      CallRingManager.shared.setLeaveOnQuit(callId: callId, url: url, key: key, token: token)
    }
    Function("clearLeaveOnQuit") { CallRingManager.shared.clearLeaveOnQuit() }
    // This iPhone's VoIP address (null until iOS gives one).
    Function("voipToken") { () -> String? in CallRingManager.shared.voipToken }

    Function("mediaPermission") { () -> String in
      let cam = AVCaptureDevice.authorizationStatus(for: .video)
      let mic: String
      if #available(iOS 17.0, *) {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: mic = "granted"
        case .denied: mic = "denied"
        default: mic = "undetermined"
        }
      } else {
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: mic = "granted"
        case .denied: mic = "denied"
        default: mic = "undetermined"
        }
      }
      if cam == .authorized && mic == "granted" { return "granted" }
      if cam == .denied || cam == .restricted || mic == "denied" { return "denied" }
      return "undetermined"
    }

    // iPhone's own "Allow camera?" and "Allow microphone?" pop-ups. True if both allowed.
    AsyncFunction("requestMedia") { (promise: Promise) in
      AVCaptureDevice.requestAccess(for: .video) { cam in
        let finish: (Bool) -> Void = { mic in promise.resolve(cam && mic) }
        if #available(iOS 17.0, *) {
          AVAudioApplication.requestRecordPermission { finish($0) }
        } else {
          AVAudioSession.sharedInstance().requestRecordPermission { finish($0) }
        }
      }
    }

    Function("openAppSettings") {
      DispatchQueue.main.async {
        if let url = URL(string: UIApplication.openSettingsURLString) {
          UIApplication.shared.open(url)
        }
      }
    }

    // ---- Android-only: nothing to do on iPhone ----
    Function("leaveLockScreen") {}
    Function("canUseFullScreen") { true }
    Function("openFullScreenSettings") {}
    Function("isStrictBatteryBrand") { false }
    Function("isBatteryUnrestricted") { true }
  }
}
