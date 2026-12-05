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
import android.widget.ImageButton
import android.widget.ImageView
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

  // A round icon button with its label underneath (Decline / Answer). `glow`: a
  // soft ring around it (the Answer button), drawn as a wide see-through edge.
  private fun callButton(label: String, color: Int, icon: Int, glow: Boolean, onTap: () -> Unit): LinearLayout {
    val size = if (glow) dp(100) else dp(80)
    val button = ImageButton(this).apply {
      setImageResource(icon)
      scaleType = ImageView.ScaleType.CENTER
      contentDescription = label
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
        if (glow) setStroke(dp(10), Color.argb(56, 34, 163, 90))
      }
      setOnClickListener { onTap() }
      layoutParams = LinearLayout.LayoutParams(size, size)
    }
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM
      addView(button)
      addView(text(label, 16f, true, Color.WHITE).apply { setPadding(0, dp(10), 0, 0) })
    }
  }

  // Option C (owner, 2026-12-05): an orange band with the Hello Bheta logo on top,
  // then on navy the call type, the student's name and the two buttons.
  private fun layout(name: String, video: Boolean): ViewGroup {
    val navy = Color.parseColor("#1B2A41")
    val orange = Color.parseColor("#FFB02E")
    @Suppress("DEPRECATION")
    window.statusBarColor = orange
    @Suppress("DEPRECATION")
    window.navigationBarColor = navy

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(navy)
    }

    // The orange band: rounded at the bottom, with the logo (its own orange background blends in).
    val r = dp(40).toFloat()
    val band = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM
      background = GradientDrawable().apply {
        setColor(orange)
        cornerRadii = floatArrayOf(0f, 0f, 0f, 0f, r, r, r, r)
      }
      setPadding(0, dp(48), 0, dp(20))
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1.05f)
    }
    band.addView(text("Hello Bheta", 16f, true, navy))
    band.addView(ImageView(this).apply {
      setImageResource(R.drawable.hb_ring_logo)
      scaleType = ImageView.ScaleType.FIT_CENTER
      adjustViewBounds = true
      contentDescription = "Hello Bheta"
      layoutParams = LinearLayout.LayoutParams(dp(250), 0, 1f).apply { topMargin = dp(8) }
    })
    root.addView(band)

    // The caller and the buttons, on navy.
    val bottom = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(28), dp(28), dp(28), dp(48))
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
    }
    bottom.addView(text(if (video) "VIDEO CALL" else "AUDIO CALL", 15f, true, orange).apply { letterSpacing = 0.08f })
    bottom.addView(text(name, 40f, true, Color.WHITE).apply { setPadding(0, dp(8), 0, dp(4)) })
    bottom.addView(text("is calling you", 17f, false, Color.parseColor("#B9C6E4")))
    bottom.addView(LinearLayout(this).apply {
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
    })
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.BOTTOM
    }
    val decline = callButton("Decline", Color.parseColor("#E5484D"), R.drawable.hb_ic_call_end, false) { decline() }
    val answer = callButton(
      "Answer",
      Color.parseColor("#22A35A"),
      if (video) R.drawable.hb_ic_videocam else R.drawable.hb_ic_call,
      true,
    ) { answer() }
    row.addView(decline, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    row.addView(answer, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    bottom.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    root.addView(bottom)
    return root
  }
}
