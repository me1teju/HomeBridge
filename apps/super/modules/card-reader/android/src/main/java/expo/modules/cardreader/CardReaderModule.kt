package expo.modules.cardreader

import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Reads student cards (13.56 MHz, NFC-A, e.g. MIFARE Classic 1K) with the phone's NFC.
// Only the card's serial number (UID) is read: no sectors, no keys.
//
//  * Android "reader mode" for NFC-A, with no system sound and no NDEF check, so Android and
//    other NFC apps don't react to our cards while the app is open.
//  * onCard { uid, watching } when a card touches the phone.
//  * onCardRemoved { uid } the moment that card leaves the phone (Android's own "tag removed"
//    signal, NfcAdapter.ignore). `watching` is false if this phone can't report that.
//  * Reader mode is on only while the app is on screen (Android requires that); start()/stop()
//    say whether the app wants it at all.
private const val REMOVED_AFTER_MS = 1000

class CardReaderModule : Module() {
  private var wanted = false
  private val main = Handler(Looper.getMainLooper())

  private fun adapter(): NfcAdapter? =
    appContext.reactContext?.let { NfcAdapter.getDefaultAdapter(it) }

  private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02X".format(it) }

  private val onTag = NfcAdapter.ReaderCallback { tag: Tag ->
    val id = tag.id ?: return@ReaderCallback
    if (id.isEmpty()) return@ReaderCallback
    val uid = hex(id)
    // Ask Android to tell us when this card leaves the phone. While it stays, Android also
    // stops reporting it again and again.
    // 1000 ms, not less: with MIFARE Classic cards some NFC chips (seen on a OnePlus with an
    // NXP PN54x, 2026-12-02) fail Android's presence check a few ms after each read, "lose" the
    // card and find it again ~340 ms later, over and over while it is held. The removal signal
    // must only come after the card has been away longer than that.
    val watching = try {
      adapter()?.ignore(tag, REMOVED_AFTER_MS, { sendEvent("onCardRemoved", mapOf("uid" to uid)) }, main) == true
    } catch (e: Exception) {
      false
    }
    sendEvent("onCard", mapOf("uid" to uid, "watching" to watching))
  }

  private fun enable() {
    val activity = appContext.currentActivity ?: return
    val nfc = adapter() ?: return
    val flags = NfcAdapter.FLAG_READER_NFC_A or
      NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK or
      NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS
    val extras = Bundle().apply { putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 250) }
    activity.runOnUiThread {
      try {
        nfc.enableReaderMode(activity, onTag, flags, extras)
      } catch (e: Exception) {
        // NFC switched off or the screen is going away: the next start/foreground tries again.
      }
    }
  }

  private fun disable() {
    val activity = appContext.currentActivity ?: return
    val nfc = adapter() ?: return
    activity.runOnUiThread {
      try {
        nfc.disableReaderMode(activity)
      } catch (e: Exception) {
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("CardReader")
    Events("onCard", "onCardRemoved")

    Function("isSupported") { adapter() != null }
    Function("isEnabled") { adapter()?.isEnabled == true }
    Function("openSettings") {
      val context = appContext.currentActivity ?: appContext.reactContext
      try {
        context?.startActivity(Intent(Settings.ACTION_NFC_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (e: Exception) {
        context?.startActivity(Intent(Settings.ACTION_WIRELESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }
    Function("start") {
      wanted = true
      enable()
    }
    Function("stop") {
      wanted = false
      disable()
    }

    OnActivityEntersForeground { if (wanted) enable() }
    OnActivityEntersBackground { disable() }
  }
}
