package expo.modules.kiosklock

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter

// What a kiosk phone needs right after it becomes Device Owner (QR setup or adb):
//  - camera + microphone allowed without asking (replaces the old `adb pm grant` step;
//    an "Allow camera?" question in the middle of the first call made it go wrong),
//  - this app is the home screen, so it opens (and locks) by itself when setup ends.
// Safe to run again; errors are ignored so setup never stops here.
object KioskSetup {
  fun prepare(context: Context) {
    val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    if (!dpm.isDeviceOwnerApp(context.packageName)) return
    val admin = ComponentName(context, KioskAdminReceiver::class.java)
    grantCallPermissions(context, dpm, admin)
    try {
      val home = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
      }
      val main = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
        ?: ComponentName(context.packageName, "${context.packageName}.MainActivity")
      dpm.addPersistentPreferredActivity(admin, home, main)
    } catch (_: Exception) {
    }
  }

  fun grantCallPermissions(context: Context, dpm: DevicePolicyManager, admin: ComponentName) {
    for (p in listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) {
      try {
        dpm.setPermissionGrantState(admin, context.packageName, p, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
      } catch (_: Exception) {
      }
    }
  }
}
