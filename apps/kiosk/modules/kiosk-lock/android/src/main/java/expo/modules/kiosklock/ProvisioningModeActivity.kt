package expo.modules.kiosklock

import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.os.Build
import android.os.Bundle

// QR-code kiosk setup, step 1 (Android 12+ asks every setup app this):
// "manage the whole phone or only a work profile?" → the whole phone (Device Owner).
class ProvisioningModeActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Android only asks this from version 10 on.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val result = Intent().putExtra(
        DevicePolicyManager.EXTRA_PROVISIONING_MODE,
        DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE,
      )
      setResult(RESULT_OK, result)
    }
    finish()
  }
}
