package expo.modules.callring

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import androidx.core.app.OnPictureInPictureModeChangedProvider
import com.facebook.react.ReactApplication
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

    // Picture-in-picture (video calls only, 2026-12-01): on Home, the call shrinks
    // into a small floating window instead of disappearing.
    @Volatile private var pipOn = false
    private var pipWatched: WeakReference<Activity>? = null

    private fun canPip(a: Activity) =
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        a.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    private fun pipParams(on: Boolean): PictureInPictureParams? {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
      val b = PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16))
      // Android 12+: Android shrinks the app by itself, smoothly, when Home is pressed.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(on)
      return b.build()
    }

    fun setPip(on: Boolean) {
      pipOn = on
      val a = activity?.get() ?: return
      if (!canPip(a)) return
      a.runOnUiThread {
        try {
          pipParams(on)?.let { a.setPictureInPictureParams(it) }
          // Call over while in the small window: close the window (the app goes
          // to the background, like WhatsApp), instead of leaving a tiny home screen.
          if (!on && a.isInPictureInPictureMode) a.moveTaskToBack(false)
        } catch (e: RuntimeException) {
          // The parent switched picture-in-picture off for this app: nothing to do.
        }
      }
    }

    fun isInPip(): Boolean {
      val a = activity?.get() ?: return false
      return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && a.isInPictureInPictureMode
    }

    // Tell the app's screens when it goes into / out of the small window.
    private fun watchPip(a: Activity) {
      if (pipWatched?.get() === a) return
      val p = a as? OnPictureInPictureModeChangedProvider ?: return
      pipWatched = WeakReference(a)
      p.addOnPictureInPictureModeChangedListener { info ->
        CallRingModule.emitPip(info.isInPictureInPictureMode)
        keepDrawingInPip(a)
      }
    }

    // Android counts the small window as "paused", and React Native stops drawing
    // screen changes while paused: the window stayed frozen with the full-size
    // buttons and a stopped timer (OnePlus, 2026-12-02). So in the small window,
    // tell React Native the app is still running. Posted, so it runs after
    // React Native's own pause (which comes after our onPause below).
    private fun keepDrawingInPip(a: Activity) {
      Handler(Looper.getMainLooper()).post {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || !a.isInPictureInPictureMode) return@post
        try {
          (a.application as? ReactApplication)?.reactHost?.onHostResume(a)
        } catch (e: RuntimeException) {
          // Leave it: the call itself keeps going either way.
        }
      }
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
    watchPip(activity)
    handle(activity, activity.intent)
  }

  override fun onResume(activity: Activity) {
    CallRingActivityListener.activity = WeakReference(activity)
    watchPip(activity)
  }

  override fun onPause(activity: Activity) {
    keepDrawingInPip(activity)
  }

  // Home pressed on Android 8–11 (12+ shrinks by itself, see pipParams).
  override fun onUserLeaveHint(activity: Activity) {
    if (!pipOn || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || !canPip(activity)) return
    try {
      pipParams(true)?.let { activity.enterPictureInPictureMode(it) }
    } catch (e: RuntimeException) {
      // Switched off by the parent, or not allowed right now: the call goes on in the background.
    }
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
    val key = intent.getStringExtra(Ringer.EXTRA_ANSWER_KEY)
    intent.removeExtra(Ringer.EXTRA_ANSWER_KEY)
    // Only our own Answer buttons know the key (security audit run 2, 2026-12-16).
    if (!Ringer.takeAnswerKey(ctx, callId, key)) {
      android.util.Log.w("HB-answer", "Answer without the right key ignored: $callId")
      return
    }
    Ringer.cancel(ctx, callId)
    Ringer.savePendingAnswer(ctx, callId)
    setOverLockScreen(ctx, true)
    CallRingModule.emitAnswer(callId)
  }
}
