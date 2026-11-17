package expo.modules.callring

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService

// Decline (from the ringing notification or the ringing screen): stop ringing and
// tell the server. The server call is made by the app's JavaScript
// (DeclineTaskService → "HomeBridgeDecline" in index.ts), even if no screen is open.
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Ringer.ACTION_DECLINE) return
    val callId = intent.getStringExtra(Ringer.EXTRA_CALL_ID) ?: return
    Ringer.cancel(context, callId)
    try {
      context.startService(Intent(context, DeclineTaskService::class.java).putExtra(Ringer.EXTRA_CALL_ID, callId))
      HeadlessJsTaskService.acquireWakeLockNow(context)
    } catch (e: Exception) {
      // Android didn't allow it right now: send the Decline the next time the app starts.
      Ringer.savePendingDecline(context, callId)
    }
  }
}
