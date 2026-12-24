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
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import java.util.UUID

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
  const val EXTRA_ANSWER_KEY = "homebridge_answer_key"
  const val ACTION_ANSWER = "answer"
  const val ACTION_DECLINE = "expo.modules.callring.DECLINE"
  const val RING_MS = 60_000L

  private const val PREFS = "homebridge_call_ring"
  private const val PENDING_ANSWER = "pending_answer"
  private const val PENDING_ANSWER_AT = "pending_answer_at"
  private const val PENDING_DECLINE = "pending_decline"
  private const val PENDING_MAX_MS = 2 * 60_000L
  private const val ANSWER_KEY = "answer_key_"
  private const val ANSWER_KEY_MAX_MS = 10 * 60_000L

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
    i.putExtra(EXTRA_ANSWER_KEY, answerKey(ctx, callId))
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return i
  }

  fun declineIntent(ctx: Context, callId: String): Intent =
    Intent(ctx, CallActionReceiver::class.java).setAction(ACTION_DECLINE).putExtra(EXTRA_CALL_ID, callId)

  // ---- Parent already on another call (2026-11-24, owner chose "option B") ----
  // A normal phone call (MODE_IN_CALL) or an internet call such as WhatsApp or
  // Meet (MODE_IN_COMMUNICATION) is going on. Then our call still rings, but
  // quietly like call waiting: a few soft beeps in the call they're on, a
  // notification with Answer/Decline, no ringtone and no full-screen takeover.
  // The app tells the server, so the kiosk shows "<name> is on another call".
  const val CHANNEL_QUIET_ID = "homebridge_calls_while_busy"
  private const val BEEP_EVERY_MS = 4_000L
  private val handler = Handler(Looper.getMainLooper())
  private val beepers = HashMap<String, Runnable>()

  fun isOnOtherCall(ctx: Context): Boolean {
    val mode = (ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode
    return mode == AudioManager.MODE_IN_CALL ||
      mode == AudioManager.MODE_IN_COMMUNICATION ||
      mode == 3 // MODE_CALL_SCREENING (Android 11+)
  }

  private fun ensureQuietChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = manager(ctx)
    if (nm.getNotificationChannel(CHANNEL_QUIET_ID) != null) return
    val ch = NotificationChannel(CHANNEL_QUIET_ID, "Calls while you're on another call", NotificationManager.IMPORTANCE_HIGH)
    ch.description = "Your child calls while you're already on a phone or WhatsApp call: a soft beep instead of the ringtone"
    ch.setSound(null, null)
    ch.enableVibration(true)
    ch.vibrationPattern = longArrayOf(0, 300)
    ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    nm.createNotificationChannel(ch)
  }

  // Soft call-waiting beeps in the call the parent is on, every few seconds,
  // until our call is answered, declined or stops ringing.
  private fun startBeeps(ctx: Context, callId: String) {
    stopBeeps(callId)
    val until = System.currentTimeMillis() + RING_MS
    val r = object : Runnable {
      override fun run() {
        if (System.currentTimeMillis() > until || !isRinging(ctx, callId)) {
          beepers.remove(callId)
          return
        }
        try {
          val tone = ToneGenerator(AudioManager.STREAM_VOICE_CALL, 60)
          tone.startTone(ToneGenerator.TONE_SUP_CALL_WAITING, 800)
          handler.postDelayed({ tone.release() }, 1_000)
        } catch (e: RuntimeException) {
          // No beep on this phone: the notification still shows.
        }
        handler.postDelayed(this, BEEP_EVERY_MS)
      }
    }
    beepers[callId] = r
    handler.postDelayed(r, 500)
  }

  private fun stopBeeps(callId: String) {
    beepers.remove(callId)?.let { handler.removeCallbacks(it) }
  }

  fun show(ctx: Context, callId: String, name: String, video: Boolean) {
    if (isOnOtherCall(ctx)) {
      showQuiet(ctx, callId, name, video)
      return
    }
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
    val text = if (video) "Video call · Hello Bheta" else "Audio call · Hello Bheta"
    try {
      post(ctx, id, ringing(ctx, name, text, screen)
        .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer).setIsVideo(video)))
    } catch (e: SecurityException) {
      // Notifications not allowed: nothing can ring (the home screen asks for it).
    } catch (e: RuntimeException) {
      // Some Android versions refuse the special call style, when it's built or when
      // it's posted (Android 17 did for the quiet notification, 2026-11-24). Then plain
      // Answer / Decline buttons: the phone still rings instead of showing nothing.
      try {
        post(ctx, id, ringing(ctx, name, text, screen).addAction(0, "Decline", decline).addAction(0, "Answer", answer))
      } catch (e2: RuntimeException) {}
    }
  }

  private fun post(ctx: Context, id: Int, b: NotificationCompat.Builder) {
    val n = b.build()
    n.flags = n.flags or Notification.FLAG_INSISTENT // keep ringing until answered or stopped
    manager(ctx).notify(TAG, id, n)
  }

  private fun ringing(ctx: Context, name: String, text: String, screen: PendingIntent) =
    NotificationCompat.Builder(ctx, CHANNEL_ID)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(name)
      .setContentText(text)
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

  // Our call while the parent is on another call: no ringtone, no full-screen
  // screen; a notification with Answer/Decline plus soft beeps.
  // NOT Android's call style: Android 17 refuses it without a full-screen screen
  // ("CallStyle notifications must be for a foreground service…", Moto, 2026-11-24),
  // so the parent saw nothing. Plain buttons work on every Android version.
  private fun showQuiet(ctx: Context, callId: String, name: String, video: Boolean) {
    ensureQuietChannel(ctx)
    val id = notificationId(callId)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val answer = PendingIntent.getActivity(ctx, id, answerIntent(ctx, callId) ?: return, flags)
    val decline = PendingIntent.getBroadcast(ctx, id, declineIntent(ctx, callId), flags)
    val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let {
      PendingIntent.getActivity(ctx, id + 2, it, flags) // tap the text: just opens the app
    }
    val n = try {
      NotificationCompat.Builder(ctx, CHANNEL_QUIET_ID)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(name)
      .setContentText(if (video) "Video call · Hello Bheta (you're on another call)" else "Audio call · Hello Bheta (you're on another call)")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setSilent(true)
      .setTimeoutAfter(RING_MS)
      .setContentIntent(open)
      .addAction(0, "Decline", decline)
      .addAction(0, "Answer", answer)
      .build()
    } catch (e: RuntimeException) {
      return
    }
    try {
      manager(ctx).notify(TAG, id, n)
    } catch (e: RuntimeException) {
      return // not allowed (SecurityException) or refused: the kiosk still shows "on another call"
    }
    startBeeps(ctx, callId)
  }

  fun isRinging(ctx: Context, callId: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
    val id = notificationId(callId)
    return manager(ctx).activeNotifications.any { it.tag == TAG && it.id == id }
  }

  // Stop ringing (answered, declined, missed, or the student hung up).
  fun cancel(ctx: Context, callId: String) {
    stopBeeps(callId)
    manager(ctx).cancel(TAG, notificationId(callId))
    IncomingCallActivity.finishFor(callId)
  }

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // ---- Secret Answer key (security audit run 2, 2026-12-16) ----
  // Any other app on the phone could open ours with "answer call <id>" and so show
  // the app over the lock screen. Our own Answer buttons (notification and ringing
  // screen) carry a random key that only this app knows, kept per call in its private
  // storage; an Answer without the right key is ignored. Each key works once.
  // (A plain "is it still ringing?" check can't be used: the ringing screen stops the
  // ringing before it opens the app.)
  private fun answerKey(ctx: Context, callId: String): String {
    val p = prefs(ctx)
    val now = System.currentTimeMillis()
    p.getString(ANSWER_KEY + callId, null)?.let { saved ->
      val at = saved.substringAfter(':').toLongOrNull() ?: 0
      if (now - at < ANSWER_KEY_MAX_MS) return saved.substringBefore(':')
    }
    val e = p.edit()
    for ((k, v) in p.all) { // keys of old calls nobody answered
      if (!k.startsWith(ANSWER_KEY)) continue
      val at = (v as? String)?.substringAfter(':')?.toLongOrNull() ?: 0
      if (now - at >= ANSWER_KEY_MAX_MS) e.remove(k)
    }
    val key = UUID.randomUUID().toString()
    e.putString(ANSWER_KEY + callId, "$key:$now").apply()
    return key
  }

  // True only for this call's key, and only once.
  fun takeAnswerKey(ctx: Context, callId: String, given: String?): Boolean {
    val p = prefs(ctx)
    val saved = p.getString(ANSWER_KEY + callId, null) ?: return false
    if (given == null || given != saved.substringBefore(':')) return false
    p.edit().remove(ANSWER_KEY + callId).apply()
    val at = saved.substringAfter(':').toLongOrNull() ?: 0
    return System.currentTimeMillis() - at < ANSWER_KEY_MAX_MS
  }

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
