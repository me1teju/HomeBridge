package expo.modules.kiosklock

import android.app.Activity
import android.os.Bundle

// QR-code kiosk setup, step 2 (Android 12+): the app is now Device Owner and may
// prepare the phone before setup finishes (camera/mic allowed, app is the home screen).
class PolicyComplianceActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    KioskSetup.prepare(this)
    setResult(RESULT_OK)
    finish()
  }
}
