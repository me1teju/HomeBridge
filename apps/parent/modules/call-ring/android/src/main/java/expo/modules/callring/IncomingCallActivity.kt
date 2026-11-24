package expo.modules.callring

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference

// HomeBridge's full-screen ringing screen (shown on a locked or idle phone):
// the student's name, "Video call"/"Audio call", and Decline / Answer buttons.
// The ringtone itself comes from the ringing notification (Ringer).
class IncomingCallActivity : Activity() {
  companion object {
    private var current: WeakReference<IncomingCallActivity>? = null

    // The call stopped ringing (answered elsewhere, missed, cancelled): close the screen.
    fun finishFor(callId: String) {
      val a = current?.get() ?: return
      if (a.callId == callId) a.runOnUiThread { a.finish() }
    }
  }

  private var callId = ""
  private val handler = Handler(Looper.getMainLooper())

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    show(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    show(intent)
  }

  private fun show(i: Intent?) {
    val id = i?.getStringExtra(Ringer.EXTRA_CALL_ID)
    // No call, or it already stopped ringing: nothing to show.
    if (id == null || !Ringer.isRinging(this, id)) {
      finish()
      return
    }
    callId = id
    current = WeakReference(this)
    val name = i.getStringExtra(Ringer.EXTRA_NAME) ?: "Your child"
    val video = i.getBooleanExtra(Ringer.EXTRA_VIDEO, false)
    setContentView(layout(name, video))
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({ finish() }, Ringer.RING_MS)
  }

  private fun answer() {
    Ringer.cancel(this, callId)
    Ringer.answerIntent(this, callId)?.let { startActivity(it) }
    finish()
  }

  private fun decline() {
    sendBroadcast(Ringer.declineIntent(this, callId))
    finish()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  // ---- The screen (built in code, no layout files) ----
  private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

  private fun text(s: String, sp: Float, bold: Boolean, color: Int) = TextView(this).apply {
    text = s
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
    setTextColor(color)
    gravity = Gravity.CENTER
    if (bold) setTypeface(typeface, Typeface.BOLD)
  }

  private fun roundButton(label: String, color: Int, onTap: () -> Unit) = Button(this).apply {
    text = label
    isAllCaps = false
    setTextColor(Color.WHITE)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
    setTypeface(typeface, Typeface.BOLD)
    background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(color)
    }
    setOnClickListener { onTap() }
    layoutParams = LinearLayout.LayoutParams(dp(110), dp(110)).apply { setMargins(dp(28), 0, dp(28), 0) }
  }

  private fun layout(name: String, video: Boolean): ViewGroup {
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(Color.parseColor("#1B2A41"))
      setPadding(dp(24), dp(96), dp(24), dp(72))
    }
    root.addView(text("Hello Bheta", 18f, false, Color.parseColor("#DFE7FF")))
    root.addView(text(name, 36f, true, Color.WHITE).apply { setPadding(0, dp(24), 0, dp(8)) })
    root.addView(text(if (video) "Video call" else "Audio call", 20f, false, Color.parseColor("#DFE7FF")))
    root.addView(LinearLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
    })
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    row.addView(roundButton("Decline", Color.parseColor("#D93025")) { decline() })
    row.addView(roundButton("Answer", Color.parseColor("#1E9E4A")) { answer() })
    root.addView(row)
    return root
  }
}
