package expo.modules.callring

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.Person

// Incoming calls ring with HomeBridge's OWN notification and ringing screen
// ("self-managed"), not through Android's phone system. The phone system's spam
// filter (e.g. the Google Phone app) blocked our calls before (2026-11-17);
// our own notification is never checked by it.
//  • Ringing: a "call" notification (ringtone, repeats until answered/stopped,
//    Answer + Decline buttons). On a locked or idle phone Android shows our
//    full-screen ringing screen (IncomingCallActivity) instead.
//  • Answer: opens the app with the call id; the app's own call screen joins.
//  • Decline: CallActionReceiver → DeclineTaskService tells the server.
//  • Stops by itself after RING_MS (the server already calls it missed at 45 s).
object Ringer {
  const val CHANNEL_ID = "homebridge_incoming_calls"
  const val TAG = "homebridge_call"
  const val EXTRA_CALL_ID = "homebridge_call_id"
  const val EXTRA_NAME = "homebridge_call_name"
  const val EXTRA_VIDEO = "homebridge_call_video"
  const val EXTRA_ACTION = "homebridge_call_action"
  const val ACTION_ANSWER = "answer"
  const val ACTION_DECLINE = "expo.modules.callring.DECLINE"
  const val RING_MS = 60_000L

  private const val PREFS = "homebridge_call_ring"
  private const val PENDING_ANSWER = "pending_answer"
  private const val PENDING_ANSWER_AT = "pending_answer_at"
  private const val PENDING_DECLINE = "pending_decline"
  private const val PENDING_MAX_MS = 2 * 60_000L

  fun notificationId(callId: String) = callId.hashCode()

  private fun manager(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = manager(ctx)
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return
    val ch = NotificationChannel(CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH)
    ch.description = "Rings when your child calls from the college kiosk"
    ch.setSound(
      RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
      AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build(),
    )
    ch.enableVibration(true)
    ch.vibrationPattern = longArrayOf(0, 1000, 1000)
    ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    nm.createNotificationChannel(ch)
  }

  // Opens the app (its normal start screen) with "answer this call".
  fun answerIntent(ctx: Context, callId: String): Intent? {
    val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    i.putExtra(EXTRA_CALL_ID, callId)
    i.putExtra(EXTRA_ACTION, ACTION_ANSWER)
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return i
  }

  fun declineIntent(ctx: Context, callId: String): Intent =
    Intent(ctx, CallActionReceiver::class.java).setAction(ACTION_DECLINE).putExtra(EXTRA_CALL_ID, callId)

  fun show(ctx: Context, callId: String, name: String, video: Boolean) {
    ensureChannel(ctx)
    val id = notificationId(callId)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val answer = PendingIntent.getActivity(ctx, id, answerIntent(ctx, callId) ?: return, flags)
    val decline = PendingIntent.getBroadcast(ctx, id, declineIntent(ctx, callId), flags)
    val screen = PendingIntent.getActivity(
      ctx,
      id + 1,
      Intent(ctx, IncomingCallActivity::class.java)
        .putExtra(EXTRA_CALL_ID, callId)
        .putExtra(EXTRA_NAME, name)
        .putExtra(EXTRA_VIDEO, video)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION),
      flags,
    )
    val person = Person.Builder().setName(name).setImportant(true).build()
    val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(name)
      .setContentText(if (video) "Video call · HomeBridge" else "Audio call · HomeBridge")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setFullScreenIntent(screen, true)
      .setContentIntent(screen)
      .setTimeoutAfter(RING_MS)
      .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), AudioManager.STREAM_RING)
      .setVibrate(longArrayOf(0, 1000, 1000))
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer).setIsVideo(video))
      .build()
    n.flags = n.flags or Notification.FLAG_INSISTENT // keep ringing until answered or stopped
    try {
      manager(ctx).notify(TAG, id, n)
    } catch (e: SecurityException) {
      // Notifications not allowed: nothing can ring (the home screen asks for it).
    }
  }

  fun isRinging(ctx: Context, callId: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
    val id = notificationId(callId)
    return manager(ctx).activeNotifications.any { it.tag == TAG && it.id == id }
  }

  // Stop ringing (answered, declined, missed, or the student hung up).
  fun cancel(ctx: Context, callId: String) {
    manager(ctx).cancel(TAG, notificationId(callId))
    IncomingCallActivity.finishFor(callId)
  }

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // Answer tapped before the app's screens were ready: they pick it up when they start.
  fun savePendingAnswer(ctx: Context, callId: String) {
    prefs(ctx).edit().putString(PENDING_ANSWER, callId).putLong(PENDING_ANSWER_AT, System.currentTimeMillis()).apply()
  }

  fun takePendingAnswer(ctx: Context): String? {
    val p = prefs(ctx)
    val id = p.getString(PENDING_ANSWER, null)
    val at = p.getLong(PENDING_ANSWER_AT, 0)
    p.edit().remove(PENDING_ANSWER).remove(PENDING_ANSWER_AT).apply()
    return if (id != null && System.currentTimeMillis() - at < PENDING_MAX_MS) id else null
  }

  // Decline that couldn't be sent at once: sent the next time the app starts.
  fun savePendingDecline(ctx: Context, callId: String) {
    prefs(ctx).edit().putString(PENDING_DECLINE, callId).apply()
  }

  fun takePendingDecline(ctx: Context): String? {
    val p = prefs(ctx)
    val id = p.getString(PENDING_DECLINE, null)
    p.edit().remove(PENDING_DECLINE).apply()
    return id
  }
}
