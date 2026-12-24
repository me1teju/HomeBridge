// HomeBridge ringing on iPhone (2026-11-20).
// Apple allows only one way for a closed or locked iPhone to ring for a call:
//  • a VoIP push (PushKit) wakes the app, and
//  • the app must AT ONCE show Apple's own call screen (CallKit). If it doesn't,
//    iOS ends the app and, after a few times, stops delivering VoIP pushes.
// So everything that must happen immediately is here, in native code, before
// any JS runs. JS (src/lib/incoming.native.ts) hears about Answer / Decline /
// hang-up through CallRingModule, the same names the Android version uses.
import AVFoundation
import CallKit
import Foundation
import PushKit
import UIKit

final class CallRingManager: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = CallRingManager()

  // Sends an event to JS (set by CallRingModule; nil while JS isn't running).
  var emit: ((String, [String: Any]) -> Void)?

  private let provider: CXProvider
  private let callController = CXCallController()
  private var registry: PKPushRegistry?
  private let lock = NSLock()

  // Our call id ("<uuid>" or "test-<uuid>") ↔ CallKit's UUID.
  private var callIds: [UUID: String] = [:]
  private var answered: Set<UUID> = []
  // Video calls (from the push). Only these start on the loudspeaker (2026-12-13:
  // audio calls also started on the loudspeaker; they must start on the earpiece).
  private var videoCalls: Set<UUID> = []
  // The call last answered was a video call (read in didActivate, which has no call id).
  private var answeredVideo = false
  // Answer / Decline kept until JS takes them (JS may not be listening yet: app was closed).
  private var pendingAnswer: String?
  private var pendingDecline: String?
  // Calls that rang while the parent was on another call, until JS tells the server (takePendingBusy).
  private var pendingBusy: [String] = []
  // Sees every call on this iPhone: mobile calls and apps that use Apple's call
  // screen (WhatsApp, FaceTime, Meet…). Used for "on another call" (2026-12-01).
  private let callObserver = CXCallObserver()

  private static let tokenKey = "homebridge.voip_token"
  private static let ringSeconds: Double = 60 // safety: the server stops ringing after 45 s

  override init() {
    let config = CXProviderConfiguration()
    config.supportsVideo = true
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false // calls are one-way from the kiosk; nothing to call back
    provider = CXProvider(configuration: config)
    super.init()
    provider.setDelegate(self, queue: nil) // main queue
  }

  // Called at app start (CallRingAppDelegate), so pushes that woke the app arrive.
  func start() {
    guard registry == nil else { return }
    let r = PKPushRegistry(queue: .main)
    r.delegate = self
    r.desiredPushTypes = [.voIP]
    registry = r
    CallAudio.watchEarphones()
    NotificationCenter.default.addObserver(
      self, selector: #selector(appWillTerminate),
      name: UIApplication.willTerminateNotification, object: nil)
  }

  // ---- App swiped away during a call (2026-12-15) ----
  // Swiping the app away kills it at once, so JS never gets to send "I hung up".
  // The kiosk then only noticed after LiveKit's own ~20 s timeout + our 15 s grace
  // (~40 s of the call still running). While a call is joined, JS gives us what we
  // need to send parent_leave_call ourselves; iOS tells running apps (a call keeps
  // the app running) that they're about to close, and we send it then.
  private var leaveOnQuit: (url: String, key: String, token: String, callId: String)?

  func setLeaveOnQuit(callId: String, url: String, key: String, token: String) {
    lock.lock()
    leaveOnQuit = (url, key, token, callId)
    lock.unlock()
  }

  func clearLeaveOnQuit() {
    lock.lock()
    leaveOnQuit = nil
    lock.unlock()
  }

  @objc private func appWillTerminate() {
    lock.lock()
    let leave = leaveOnQuit
    leaveOnQuit = nil
    lock.unlock()
    guard let leave = leave,
          let endpoint = URL(string: leave.url + "/rest/v1/rpc/parent_leave_call"),
          let body = try? JSONSerialization.data(withJSONObject: ["p_call_id": leave.callId])
    else { return }
    var req = URLRequest(url: endpoint, timeoutInterval: 3)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue(leave.key, forHTTPHeaderField: "apikey")
    req.setValue("Bearer " + leave.token, forHTTPHeaderField: "Authorization")
    req.httpBody = body
    // iOS gives a closing app a few seconds: wait up to 3 s for the answer, or
    // the app is gone before the message leaves. No internet: the grace still ends it.
    let done = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: req) { _, _, error in
      if let error = error { NSLog("HomeBridge: couldn't leave the call on quit: \(error.localizedDescription)") }
      done.signal()
    }.resume()
    _ = done.wait(timeout: .now() + 3)
  }

  // ---- VoIP address ----
  var voipToken: String? {
    UserDefaults.standard.string(forKey: Self.tokenKey)
  }

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    UserDefaults.standard.set(token, forKey: Self.tokenKey)
    emit?("onVoipToken", ["token": token])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    UserDefaults.standard.removeObject(forKey: Self.tokenKey)
    emit?("onVoipToken", ["token": ""])
  }

  // ---- A call is ringing ----
  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    let d = payload.dictionaryPayload
    let callId = d["call_id"] as? String ?? ""
    let name = d["student_name"] as? String ?? "Your child"
    let video = (d["call_type"] as? String) == "video"
    // Apple's rule: EVERY VoIP push must show a call. Something that isn't a real
    // call (shouldn't happen) is shown and ended at once.
    let id = callId.isEmpty ? "unknown-\(UUID().uuidString)" : callId
    // Already on a mobile or WhatsApp call? Apple's call screen then shows our call
    // the call-waiting way by itself (beeps, "Hold & Accept"); the kiosk is told by
    // JS ("onBusy" → parent_on_other_call), like on Android. Checked BEFORE our own
    // call is added. Not for the setup test call.
    if !callId.isEmpty && !callId.hasPrefix("test-") && isOnOtherCall() {
      lock.lock()
      if !pendingBusy.contains(callId) { pendingBusy.append(callId) }
      lock.unlock()
      emit?("onBusy", ["callId": callId])
    }
    showIncoming(callId: id, name: name, video: video) {
      if callId.isEmpty { self.cancel(callId: id, reason: .failed) }
      completion()
    }
  }

  func showIncoming(callId: String, name: String, video: Bool, done: (() -> Void)? = nil) {
    // The same ring delivered twice (or a call already answered here) keeps its UUID.
    let existing = existingUUID(for: callId)
    let uuid = existing ?? UUID()
    lock.lock()
    let already = existing != nil
    callIds[uuid] = callId
    if video { videoCalls.insert(uuid) } else { videoCalls.remove(uuid) }
    lock.unlock()

    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: name)
    update.localizedCallerName = name
    update.hasVideo = video
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    // Reporting the same call again just returns an error, which is fine.
    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if let error = error, !already {
        NSLog("HomeBridge: CallKit refused the call: \(error.localizedDescription)")
        self.forget(uuid)
      }
      done?()
    }
    // Never ring for ever if the "stop ringing" message is lost.
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.ringSeconds) {
      self.lock.lock()
      let stillRinging = self.callIds[uuid] != nil && !self.answered.contains(uuid)
      self.lock.unlock()
      if stillRinging { self.cancel(callId: callId, reason: .unanswered) }
    }
  }

  // Stop ringing (missed, the kiosk hung up, answered on another phone…).
  // A call that was already answered is NOT ended here: ending it would stop the
  // call's sound. Use endCall for that.
  func cancelIncoming(callId: String) {
    guard let uuid = existingUUID(for: callId) else { return }
    lock.lock()
    let isAnswered = answered.contains(uuid)
    lock.unlock()
    if !isAnswered { cancel(callId: callId, reason: .remoteEnded) }
  }

  // The call is over in the app: close Apple's call (its sound, the green bar).
  func endCall(callId: String) {
    cancel(callId: callId, reason: .remoteEnded)
  }

  private func cancel(callId: String, reason: CXCallEndedReason) {
    guard let uuid = existingUUID(for: callId) else { return }
    provider.reportCall(with: uuid, endedAt: nil, reason: reason)
    forget(uuid)
  }

  private func forget(_ uuid: UUID) {
    lock.lock()
    callIds[uuid] = nil
    answered.remove(uuid)
    videoCalls.remove(uuid)
    lock.unlock()
  }

  // ---- Buttons on Apple's call screen ----
  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    lock.lock()
    let callId = callIds[action.callUUID]
    if callId != nil { answered.insert(action.callUUID) }
    answeredVideo = videoCalls.contains(action.callUUID)
    if let callId = callId { pendingAnswer = callId } // kept until JS takes it (takePendingAnswer)
    lock.unlock()
    // Get the sound ready BEFORE telling CallKit we answered (Apple's advice):
    // a call sound type, and WebRTC waits for CallKit to switch the sound on (didActivate).
    Self.prepareCallAudio()
    action.fulfill()
    guard let callId = callId else { return }
    emit?("onAnswer", ["callId": callId])
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    lock.lock()
    let callId = callIds[action.callUUID]
    let wasAnswered = answered.contains(action.callUUID)
    if let callId = callId, !wasAnswered { pendingDecline = callId } // kept until JS takes it (takePendingDecline)
    lock.unlock()
    action.fulfill()
    forget(action.callUUID)
    guard let callId = callId else { return }
    // Not answered yet = Decline. Answered = hung up on Apple's call screen.
    emit?(wasAnswered ? "onHangUp" : "onDecline", ["callId": callId])
  }

  // Mute on Apple's call screen (or the earphones' button). It MUST be answered
  // (fulfill): unanswered, Apple undoes it, which made the button flick on and off
  // with a beep in Bluetooth earphones (2026-11-30). JS mutes the app to match.
  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    lock.lock()
    let callId = callIds[action.callUUID]
    lock.unlock()
    action.fulfill()
    guard let callId = callId else { return }
    emit?("onMute", ["callId": callId, "muted": action.isMuted])
  }

  // Mute pressed in the app: show the same on Apple's call screen.
  func setMuted(_ muted: Bool) {
    lock.lock()
    let calls = Array(answered)
    lock.unlock()
    for uuid in calls {
      callController.request(CXTransaction(action: CXSetMutedCallAction(call: uuid, muted: muted))) { error in
        if let error = error { NSLog("HomeBridge: couldn't show mute on the call screen: \(error.localizedDescription)") }
      }
    }
  }

  func providerDidReset(_ provider: CXProvider) {
    lock.lock()
    callIds.removeAll()
    answered.removeAll()
    lock.unlock()
  }

  // CallKit turns the call's sound on and off. The calling engine (WebRTC, inside
  // LiveKit) must be told, or the call has no sound at all (2026-11-30: first real
  // iPhone call was silent both ways). WebRTC is put in "manual" mode when a call is
  // answered, so it waits for CallKit, and is switched on here ("isAudioEnabled").
  // Found by name so this module doesn't depend on LiveKit's own code.
  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    guard let rtc = Self.webRTCAudioSession() else { return }
    rtc.perform(NSSelectorFromString("audioSessionDidActivate:"), with: audioSession)
    Self.set(rtc, "isAudioEnabled", true)
    // Earphones (Bluetooth or wired) if connected; otherwise video calls on the
    // loudspeaker and audio calls on the earpiece, like a normal phone call.
    lock.lock()
    let video = answeredVideo
    lock.unlock()
    CallAudio.selectStart(video: video)
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    guard let rtc = Self.webRTCAudioSession() else { return }
    Self.set(rtc, "isAudioEnabled", false)
    rtc.perform(NSSelectorFromString("audioSessionDidDeactivate:"), with: audioSession)
    // Back to normal: WebRTC handles the sound itself again for anything that isn't a CallKit call.
    Self.set(rtc, "useManualAudio", false)
  }

  private static func prepareCallAudio() {
    let session = AVAudioSession.sharedInstance()
    do {
      // A normal phone-call setting. NOT "videoChat" / "defaultToSpeaker": those keep
      // pulling the sound back to the loudspeaker, so the earpiece and Bluetooth
      // couldn't be chosen on Apple's call screen (2026-11-30). The loudspeaker is
      // switched on separately in didActivate, which Apple's screen can change.
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: CallAudio.options)
    } catch {
      NSLog("HomeBridge: couldn't set the call sound type: \(error.localizedDescription)")
    }
    guard let rtc = webRTCAudioSession() else { return }
    set(rtc, "useManualAudio", true)
    set(rtc, "isAudioEnabled", false) // switched on in didActivate
  }

  // Sets a WebRTC switch only if it exists under that name (never crashes on a renamed one).
  private static func set(_ obj: NSObject, _ key: String, _ value: Bool) {
    let setter = "set" + key.prefix(1).uppercased() + String(key.dropFirst()) + ":"
    if obj.responds(to: NSSelectorFromString(setter)) {
      obj.setValue(value, forKey: key)
    } else {
      NSLog("HomeBridge: WebRTC has no \(key) switch")
    }
  }

  // The call's sound stopped (2026-12-15: Bluetooth earphones switched off mid video
  // call left the call silent; the sound button couldn't bring it back). Activate the
  // sound again and, while WebRTC waits for CallKit ("manual audio"), tell it so.
  static func wakeCallAudio() {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setActive(true)
    } catch {
      NSLog("HomeBridge: couldn't switch the call sound back on: \(error.localizedDescription)")
    }
    guard let rtc = webRTCAudioSession() else { return }
    let manual = rtc.responds(to: NSSelectorFromString("useManualAudio")) && (rtc.value(forKey: "useManualAudio") as? Bool) == true
    if manual {
      rtc.perform(NSSelectorFromString("audioSessionDidActivate:"), with: session)
      set(rtc, "isAudioEnabled", true)
    }
  }

  private static func webRTCAudioSession() -> NSObject? {
    let shared = NSSelectorFromString("sharedInstance")
    for name in ["RTCAudioSession", "LKRTCAudioSession"] {
      guard let cls = NSClassFromString(name), let obj = (cls as AnyObject) as? NSObjectProtocol,
        obj.responds(to: shared)
      else { continue }
      if let session = obj.perform(shared)?.takeUnretainedValue() as? NSObject { return session }
    }
    return nil
  }

  // ---- On another call? ----
  // True if a call that isn't ours is going on (or ringing/dialling) on this iPhone.
  func isOnOtherCall() -> Bool {
    lock.lock()
    let ours = Set(callIds.keys)
    lock.unlock()
    return callObserver.calls.contains { !$0.hasEnded && !ours.contains($0.uuid) }
  }

  func takePendingBusy() -> [String] {
    lock.lock()
    defer { pendingBusy.removeAll(); lock.unlock() }
    return pendingBusy
  }

  // ---- Answer / Decline that JS hasn't seen yet ----
  func takePendingAnswer() -> String? {
    lock.lock()
    defer { pendingAnswer = nil; lock.unlock() }
    return pendingAnswer
  }

  func takePendingDecline() -> String? {
    lock.lock()
    defer { pendingDecline = nil; lock.unlock() }
    return pendingDecline
  }

  // The CallKit UUID of a ring that is still showing or answered for this call id
  // (nil = none). Every new ring gets a FRESH UUID: Apple refuses a UUID it has seen
  // before, so a parent added back to a call they had left (same call id) got no call
  // screen at all while the UUID was made from the call id (2026-12-15).
  private func existingUUID(for callId: String) -> UUID? {
    lock.lock()
    defer { lock.unlock() }
    return callIds.first { $0.value == callId }?.key
  }

}
