package expo.modules.callring

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

// Runs the app's "HomeBridgeDecline" JavaScript task (registered in index.ts),
// which tells the server the parent declined. Works with no screen open.
class DeclineTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val callId = intent?.getStringExtra(Ringer.EXTRA_CALL_ID) ?: return null
    val data = Arguments.createMap().apply { putString("callId", callId) }
    return HeadlessJsTaskConfig("HomeBridgeDecline", data, 20_000, true)
  }
}
