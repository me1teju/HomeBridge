package expo.modules.kiosklock

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent

// Android needs this receiver so the kiosk app can be the Device Owner.
// Older Android versions (before 12) end QR setup here instead of in PolicyComplianceActivity.
class KioskAdminReceiver : DeviceAdminReceiver() {
  override fun onProfileProvisioningComplete(context: Context, intent: Intent) {
    KioskSetup.prepare(context)
  }
}
