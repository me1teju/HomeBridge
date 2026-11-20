// Starts listening for VoIP pushes the moment the app starts, before any JS.
// When a call wakes a closed iPhone, iOS hands over the push right after start-up,
// and the call screen must be shown at once (see CallRingManager).
import ExpoModulesCore
import UIKit

public class CallRingAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CallRingManager.shared.start()
    return true
  }
}
