package expo.modules.callring

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

// The app's JavaScript side of the ringing (see Ringer.kt for how it works).
class CallRingModule : Module() {
  companion object {
    private var instance: WeakReference<CallRingModule>? = null

    // Answer tapped while the app is running: tell the app's screens at once.
    fun emitAnswer(callId: String) {
      instance?.get()?.sendEvent("onAnswer", mapOf("callId" to callId))
    }

    // "End call" in the ongoing-call notification, or the app swiped away.
    fun emitEndCall(callId: String) {
      instance?.get()?.sendEvent("onEndCall", mapOf("callId" to callId))
    }

    // The app went into (or out of) the small floating video window.
    fun emitPip(inPip: Boolean) {
      instance?.get()?.sendEvent("onPipChange", mapOf("inPip" to inPip))
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("CallRing")
    Events("onAnswer", "onEndCall", "onPipChange")
    OnCreate { instance = WeakReference(this@CallRingModule) }

    Function("showIncoming") { callId: String, name: String, video: Boolean ->
      Ringer.show(context, callId, name, video)
    }
    Function("cancelIncoming") { callId: String -> Ringer.cancel(context, callId) }
    // Is the phone already on a phone call or an internet call (WhatsApp…)?
    Function("isOnOtherCall") { Ringer.isOnOtherCall(context) }
    Function("takePendingAnswer") { Ringer.takePendingAnswer(context) }
    Function("takePendingDecline") { Ringer.takePendingDecline(context) }
    Function("leaveLockScreen") { CallRingActivityListener.leaveLockScreen() }

    // During a call (builds from 2026-12-01): keep the microphone/camera working
    // outside the app (OngoingCallService.kt), and on video calls shrink into a
    // small floating window on Home (picture-in-picture).
    Function("startOngoingCall") { callId: String, name: String, video: Boolean ->
      OngoingCallService.start(context, callId, name, video)
    }
    Function("stopOngoingCall") { OngoingCallService.stop(context) }
    Function("setPictureInPicture") { on: Boolean -> CallRingActivityListener.setPip(on) }
    Function("isInPictureInPicture") { CallRingActivityListener.isInPip() }

    // Android 14+: may the ringing screen open over the lock screen?
    Function("canUseFullScreen") {
      if (Build.VERSION.SDK_INT >= 34) {
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).canUseFullScreenIntent()
      } else {
        true
      }
    }
    Function("openFullScreenSettings") {
      if (Build.VERSION.SDK_INT >= 34) {
        context.startActivity(
          Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
    }

    // Phone brands that freeze apps in the background (calls then ring late).
    Function("isStrictBatteryBrand") {
      val brand = (Build.MANUFACTURER + " " + Build.BRAND).lowercase()
      listOf("oppo", "oneplus", "realme", "xiaomi", "redmi", "poco", "vivo", "iqoo", "huawei", "honor").any { brand.contains(it) }
    }
    Function("isBatteryUnrestricted") {
      (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(context.packageName)
    }
    Function("openAppSettings") {
      context.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }
  }
}
