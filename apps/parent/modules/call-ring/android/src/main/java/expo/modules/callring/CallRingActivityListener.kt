package expo.modules.callring

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.lang.ref.WeakReference

// (Registered with the app by CallRingPackage.kt.)
// The app was opened by "Answer" (notification button or ringing screen):
// stop ringing, remember the call for the app's screens, and show the app over
// the lock screen so the call can start without unlocking.
class CallRingActivityListener : ReactActivityLifecycleListener {
  companion object {
    private var activity: WeakReference<Activity>? = null

    // Call over: the app goes back behind the lock screen.
    fun leaveLockScreen() {
      val a = activity?.get() ?: return
      a.runOnUiThread { setOverLockScreen(a, false) }
    }

    private fun setOverLockScreen(a: Activity, on: Boolean) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
        a.setShowWhenLocked(on)
        a.setTurnScreenOn(on)
      }
    }
  }

  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    CallRingActivityListener.activity = WeakReference(activity)
    handle(activity, activity.intent)
  }

  override fun onResume(activity: Activity) {
    CallRingActivityListener.activity = WeakReference(activity)
  }

  override fun onNewIntent(intent: Intent): Boolean {
    handle(activity?.get(), intent)
    return false
  }

  private fun handle(a: Activity?, intent: Intent?) {
    if (intent?.getStringExtra(Ringer.EXTRA_ACTION) != Ringer.ACTION_ANSWER) return
    val callId = intent.getStringExtra(Ringer.EXTRA_CALL_ID) ?: return
    intent.removeExtra(Ringer.EXTRA_ACTION) // never answer the same tap twice
    val ctx = a ?: return
    Ringer.cancel(ctx, callId)
    Ringer.savePendingAnswer(ctx, callId)
    setOverLockScreen(ctx, true)
    CallRingModule.emitAnswer(callId)
  }
}
