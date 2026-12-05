package expo.modules.callring

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

// "Ongoing call" notification while a parent is on a call (2026-12-01).
// Android stops the microphone and camera of an app that isn't on screen, unless
// the app runs a "foreground service" (this, with its notification). With it, the
// call keeps going when the parent presses Home or opens another app.
// Tap the notification = back to the call; "End call" = the red End button.
// Swiping the app away still ends the call (owner's decision, 2026-11-17).
class OngoingCallService : Service() {
  companion object {
    private const val CHANNEL_ID = "homebridge_ongoing_call"
    private const val NOTIFICATION_ID = 7341
    private const val EXTRA_CALL_ID = "callId"
    private const val EXTRA_NAME = "name"
    private const val EXTRA_VIDEO = "video"
    private const val ACTION_END = "expo.modules.callring.END_CALL"

    private fun granted(ctx: Context, perm: String) =
      ContextCompat.checkSelfPermission(ctx, perm) == PackageManager.PERMISSION_GRANTED

    // Called when the call has joined (the app is on screen then, which Android 14+
    // needs for a microphone/camera service). false = couldn't start.
    fun start(ctx: Context, callId: String, name: String, video: Boolean): Boolean {
      // Without the microphone permission Android refuses this kind of service
      // (the earlier attempt crashed like that), and the call can't send anything anyway.
      if (!granted(ctx, Manifest.permission.RECORD_AUDIO)) return false
      val i = Intent(ctx, OngoingCallService::class.java)
        .putExtra(EXTRA_CALL_ID, callId)
        .putExtra(EXTRA_NAME, name)
        .putExtra(EXTRA_VIDEO, video)
      return try {
        ContextCompat.startForegroundService(ctx, i)
        true
      } catch (e: RuntimeException) {
        false // e.g. Android 12+ "not allowed from the background"
      }
    }

    fun stop(ctx: Context) {
      ctx.stopService(Intent(ctx, OngoingCallService::class.java))
    }
  }

  private var callId: String? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_END) {
      // "End call" in the notification: the app's call screen hangs up.
      callId?.let { CallRingModule.emitEndCall(it) }
      stopSelf()
      return START_NOT_STICKY
    }
    val id = intent?.getStringExtra(EXTRA_CALL_ID)
    if (intent == null || id == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    callId = id
    val name = intent.getStringExtra(EXTRA_NAME) ?: "Hello Bheta"
    val video = intent.getBooleanExtra(EXTRA_VIDEO, false)

    // Ask only for what the parent allowed: microphone always, camera on video calls.
    var types = 0
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      if (granted(this, Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      if (video && granted(this, Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    }
    val n = notification(name, video)
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, n, types)
    } catch (e: RuntimeException) {
      // Camera refused for some reason: try with the microphone only.
      try {
        val micOnly = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, n, micOnly)
      } catch (e2: RuntimeException) {
        stopSelf()
      }
    }
    return START_NOT_STICKY
  }

  // The app was swiped away from the recent apps: end the call, as before.
  // Then close the app fully after 1.5 s (time for the app to tell the server it
  // left). Without that, Android could keep the swiped-away app, and with it the
  // call's connection, alive in the background, so the call went on for a long
  // time (owner, 2026-12-05). Closing it cuts the connection at once.
  override fun onTaskRemoved(rootIntent: Intent?) {
    val id = callId
    id?.let { CallRingModule.emitEndCall(it) }
    stopSelf()
    super.onTaskRemoved(rootIntent)
    if (id != null) {
      Handler(Looper.getMainLooper()).postDelayed({ Process.killProcess(Process.myPid()) }, 1500)
    }
  }

  private fun notification(name: String, video: Boolean): android.app.Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL_ID) == null) {
      val ch = NotificationChannel(CHANNEL_ID, "Ongoing call", NotificationManager.IMPORTANCE_LOW)
      ch.description = "Shown while you're on a call, so the call keeps going outside the app."
      ch.setShowBadge(false)
      nm.createNotificationChannel(ch)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
      PendingIntent.getActivity(this, NOTIFICATION_ID, it, flags)
    }
    val end = PendingIntent.getService(
      this,
      NOTIFICATION_ID + 1,
      Intent(this, OngoingCallService::class.java).setAction(ACTION_END),
      flags,
    )
    // A plain notification, not Android's call style (Android 17 refused that on a
    // Moto, 2026-11-24, see Ringer.kt).
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(name)
      .setContentText(if (video) "Video call · tap to go back to the call" else "Audio call · tap to go back to the call")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setSilent(true)
      .setUsesChronometer(true)
      .setWhen(System.currentTimeMillis())
      .setContentIntent(open)
      .addAction(0, "End call", end)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }
}
