package expo.modules.kiosklock

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Kiosk lockdown (Phase 8). Works only when the kiosk app is the phone's
// Device Owner (set once per phone by QR code or adb, see docs/kiosk-setup.md).
//  lock():   the phone runs only this app. No status bar, notifications, Home,
//            Recents, power menu or lock screen; screen stays on while charging;
//            this app is the home screen, so Android starts it after a reboot
//            or a crash.
//  unlock(): maintenance after the operator's PIN: status bar, Settings and the
//            lock screen work again. The app stays the home screen, so a reboot
//            always comes back locked.
//  removeKioskSetup(): gives the phone back (no more Device Owner).
class KioskLockModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val activity: Activity
    get() = appContext.throwingActivity
  private val dpm: DevicePolicyManager
    get() = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
  private val admin: ComponentName
    get() = ComponentName(context, KioskAdminReceiver::class.java)
  private val isOwner: Boolean
    get() = dpm.isDeviceOwnerApp(context.packageName)

  override fun definition() = ModuleDefinition {
    Name("KioskLock")

    Function("isDeviceOwner") { isOwner }

    Function("isLocked") {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
    }

    AsyncFunction("lock") {
      if (!isOwner) return@AsyncFunction false
      val pkg = context.packageName
      // Camera + microphone without asking (also for kiosks set up with adb before QR setup).
      KioskSetup.grantCallPermissions(context, dpm, admin)
      dpm.setLockTaskPackages(admin, arrayOf(pkg))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        // Nothing allowed: no Home/Recents buttons, notifications, status bar info or power menu.
        dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE)
      }
      dpm.setStatusBarDisabled(admin, true)
      dpm.setKeyguardDisabled(admin, true)
      dpm.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
      // No USB debugging (adb) while locked, so a laptop + cable can't get around the lock.
      dpm.addUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES)
      // Screen stays on while plugged in (AC, USB or wireless charging).
      val plugged = BatteryManager.BATTERY_PLUGGED_AC or BatteryManager.BATTERY_PLUGGED_USB or
        BatteryManager.BATTERY_PLUGGED_WIRELESS
      dpm.setGlobalSetting(admin, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, plugged.toString())
      // This app is the home screen: Android opens it after a reboot or a crash.
      val home = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
      }
      dpm.addPersistentPreferredActivity(admin, home, ComponentName(pkg, activity.javaClass.name))
      activity.startLockTask()
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("unlock") {
      if (!isOwner) return@AsyncFunction false
      try {
        activity.stopLockTask()
      } catch (_: Exception) {
        // wasn't locked
      }
      dpm.setStatusBarDisabled(admin, false)
      dpm.setKeyguardDisabled(admin, false)
      dpm.clearUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES)
      true
    }.runOnQueue(Queues.MAIN)

    // Open Wi-Fi settings or the main Settings screen (only useful when unlocked).
    AsyncFunction("openSettings") { which: String ->
      val action = if (which == "wifi") Settings.ACTION_WIFI_SETTINGS else Settings.ACTION_SETTINGS
      activity.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }.runOnQueue(Queues.MAIN)

    // Give the phone back: no lockdown, no home-screen takeover, no Device Owner.
    AsyncFunction("removeKioskSetup") {
      if (!isOwner) return@AsyncFunction false
      try {
        activity.stopLockTask()
      } catch (_: Exception) {
      }
      dpm.setStatusBarDisabled(admin, false)
      dpm.setKeyguardDisabled(admin, false)
      dpm.clearUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
      dpm.clearUserRestriction(admin, UserManager.DISALLOW_DEBUGGING_FEATURES)
      dpm.clearPackagePersistentPreferredActivities(admin, context.packageName)
      dpm.setLockTaskPackages(admin, arrayOf())
      dpm.clearDeviceOwnerApp(context.packageName)
      true
    }.runOnQueue(Queues.MAIN)
  }
}
