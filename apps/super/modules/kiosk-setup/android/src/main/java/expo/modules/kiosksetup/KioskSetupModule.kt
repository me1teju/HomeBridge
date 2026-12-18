package expo.modules.kiosksetup

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.util.Base64
import android.view.WindowManager
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// "Set up kiosk phone" (Super app, 2026-12-18): a super user's phone does over a USB-C cable what
// a laptop's adb (or the Bugjaeger app) did: install the kiosk app on a factory-reset phone with
// USB debugging on, and make it the phone's Device Owner. See docs/kiosk-setup.md.
//
// Every function answers { ok: true, … } or { ok: false, error: "<plain English>" } and never
// throws, so the screen can show the message as it is. Progress comes as "onProgress" events:
// { stage: "download" | "install", done, total } and { stage: "allow" } (tap Allow on the kiosk phone).
class KioskSetupModule : Module() {
  private val lock = Mutex()
  private var adb: AdbUsb? = null
  private var usbConn: UsbDeviceConnection? = null
  private var usbIface: UsbInterface? = null

  private val context: Context
    get() = appContext.reactContext ?: throw AdbException("The app isn't ready yet. Try again.")

  private fun fail(e: Exception): Map<String, Any?> = mapOf(
    "ok" to false,
    "error" to (if (e is AdbException) e.message else "Something went wrong: ${e.message ?: e.javaClass.simpleName}"),
  )

  override fun definition() = ModuleDefinition {
    Name("KioskSetup")
    Events("onProgress")

    // Can this phone control another phone over a cable (USB host)? Almost every phone can.
    Function("isSupported") {
      appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_USB_HOST) == true
    }

    // Keep this phone's screen on while a setup runs (the install takes a few minutes).
    Function("keepScreenOn") { on: Boolean ->
      val activity = appContext.currentActivity ?: return@Function
      activity.runOnUiThread {
        if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }

    // Download the kiosk app once (kept for next time), and check it really is ours: right
    // app ID and signed with our key. Nothing else is ever installed on a kiosk phone.
    AsyncFunction("prepareApk") Coroutine { url: String, certSha256: String, packageName: String ->
      withContext(Dispatchers.IO) {
        try {
          prepareApk(url, certSha256, packageName)
        } catch (e: Exception) {
          fail(e)
        }
      }
    }

    // Find the kiosk phone on the cable, ask Android for permission to use it, and log in to it.
    AsyncFunction("connect") Coroutine { ->
      withContext(Dispatchers.IO) {
        lock.withLock {
          try {
            connect()
            mapOf("ok" to true)
          } catch (e: Exception) {
            disconnectNow()
            fail(e)
          }
        }
      }
    }

    // Run one shell command on the kiosk phone and return what it printed.
    AsyncFunction("shell") Coroutine { command: String ->
      withContext(Dispatchers.IO) {
        lock.withLock {
          try {
            val a = adb ?: throw AdbException("The kiosk phone isn't connected.")
            mapOf("ok" to true, "output" to a.run("shell:$command"))
          } catch (e: Exception) {
            fail(e)
          }
        }
      }
    }

    // Install the downloaded app file on the kiosk phone (replaces an older version).
    AsyncFunction("install") Coroutine { path: String ->
      withContext(Dispatchers.IO) {
        lock.withLock {
          try {
            val a = adb ?: throw AdbException("The kiosk phone isn't connected.")
            val file = File(path)
            if (!file.exists()) throw AdbException("The kiosk app file is missing. Start again.")
            val total = file.length()
            var lastPct = -1L
            val output = FileInputStream(file).use { input ->
              a.run("exec:cmd package install -r -S $total", input, { sent ->
                val pct = sent * 100 / total
                if (pct != lastPct) {
                  lastPct = pct
                  sendEvent("onProgress", mapOf("stage" to "install", "done" to sent.toDouble(), "total" to total.toDouble()))
                }
              }, timeoutMs = 300_000)
            }
            mapOf("ok" to true, "output" to output)
          } catch (e: Exception) {
            fail(e)
          }
        }
      }
    }

    // Stop whatever is running (e.g. the super user pressed Stop) and let go of the cable.
    AsyncFunction("disconnect") Coroutine { ->
      adb?.cancelled = true
      withContext(Dispatchers.IO) {
        lock.withLock { disconnectNow() }
      }
      mapOf("ok" to true)
    }

    OnDestroy {
      adb?.cancelled = true
      disconnectNow()
    }
  }

  // ---- the kiosk app file ----

  private fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

  private fun base64Url(bytes: ByteArray) =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

  private fun prepareApk(url: String, certSha256: String, packageName: String): Map<String, Any?> {
    if (!url.startsWith("https://")) throw AdbException("The kiosk app link must start with https://.")
    val dir = File(context.filesDir, "kiosk-apk").apply { mkdirs() }
    val name = base64Url(sha256(url.toByteArray())).take(16) + ".apk"
    val file = File(dir, name)

    if (file.exists()) {
      val info = checkApk(file, certSha256, packageName)
      if (info != null) return info + ("downloaded" to false)
      file.delete() // damaged or wrong: download again
    }
    // Only one kiosk app file is kept: remove older ones (156 MB each).
    dir.listFiles()?.forEach { if (it.name != name) it.delete() }

    val tmp = File(dir, "$name.part")
    var conn = URL(url).openConnection() as HttpURLConnection
    var redirects = 0
    while (true) {
      conn.connectTimeout = 20_000
      conn.readTimeout = 30_000
      conn.instanceFollowRedirects = false
      val code = conn.responseCode
      if (code in 300..399 && redirects < 5) {
        val next = conn.getHeaderField("Location") ?: break
        conn.disconnect()
        conn = URL(URL(url), next).openConnection() as HttpURLConnection
        if (conn.url.protocol != "https") throw AdbException("The kiosk app link isn't safe (not https).")
        redirects++
        continue
      }
      if (code != 200) {
        conn.disconnect()
        throw AdbException(
          if (code == 404 || code == 403) "The kiosk app link has expired. Ask for the newest Super app update."
          else "Couldn't download the kiosk app (error $code). Check this phone's internet and try again.",
        )
      }
      break
    }
    val total = conn.contentLengthLong
    try {
      conn.inputStream.use { input ->
        tmp.outputStream().use { out ->
          val buf = ByteArray(64 * 1024)
          var done = 0L
          var lastPct = -1L
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            done += n
            val pct = if (total > 0) done * 100 / total else done / (1024 * 1024)
            if (pct != lastPct) {
              lastPct = pct
              sendEvent("onProgress", mapOf("stage" to "download", "done" to done.toDouble(), "total" to total.toDouble()))
            }
          }
        }
      }
    } catch (e: Exception) {
      tmp.delete()
      throw AdbException("The download stopped. Check this phone's internet and try again.")
    } finally {
      conn.disconnect()
    }
    if (total > 0 && tmp.length() != total) {
      tmp.delete()
      throw AdbException("The download was incomplete. Check this phone's internet and try again.")
    }
    if (!tmp.renameTo(file)) throw AdbException("Couldn't save the kiosk app on this phone. Is its storage full?")
    val info = checkApk(file, certSha256, packageName)
    if (info == null) {
      file.delete()
      throw AdbException("The downloaded file isn't the Hello Bheta Kiosk app (wrong signature). Nothing was installed.")
    }
    return info + ("downloaded" to true)
  }

  // App details if the file is our kiosk app signed with our key, else null.
  @Suppress("DEPRECATION")
  private fun checkApk(file: File, certSha256: String, packageName: String): Map<String, Any?>? {
    val pm = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val info = pm.getPackageArchiveInfo(file.path, flags) ?: return null
    if (info.packageName != packageName) return null
    val signers = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
    // Android 8 and older can't read newer signatures from a file: the app ID check above must do there.
    if (Build.VERSION.SDK_INT >= 28) {
      if (signers.isNullOrEmpty() || signers.none { base64Url(sha256(it.toByteArray())) == certSha256 }) return null
    }
    val versionCode = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    return mapOf(
      "ok" to true,
      "path" to file.path,
      "size" to file.length().toDouble(),
      "versionName" to info.versionName,
      "versionCode" to versionCode.toDouble(),
    )
  }

  // ---- the cable ----

  // A phone with USB debugging on shows an "adb" part: vendor class, subclass 0x42, protocol 1.
  private fun findAdb(): Triple<UsbDevice, UsbInterface, Pair<UsbEndpoint, UsbEndpoint>>? {
    val usb = context.getSystemService(Context.USB_SERVICE) as UsbManager
    for (device in usb.deviceList.values) {
      for (i in 0 until device.interfaceCount) {
        val iface = device.getInterface(i)
        if (iface.interfaceClass != UsbConstants.USB_CLASS_VENDOR_SPEC ||
          iface.interfaceSubclass != 0x42 || iface.interfaceProtocol != 0x01
        ) continue
        var epIn: UsbEndpoint? = null
        var epOut: UsbEndpoint? = null
        for (e in 0 until iface.endpointCount) {
          val ep = iface.getEndpoint(e)
          if (ep.type != UsbConstants.USB_ENDPOINT_XFER_BULK) continue
          if (ep.direction == UsbConstants.USB_DIR_IN) epIn = ep else epOut = ep
        }
        if (epIn != null && epOut != null) return Triple(device, iface, epIn to epOut)
      }
    }
    return null
  }

  private suspend fun askPermission(usb: UsbManager, device: UsbDevice): Boolean {
    if (usb.hasPermission(device)) return true
    val ctx = context
    val action = "${ctx.packageName}.KIOSK_SETUP_USB_PERMISSION"
    return suspendCancellableCoroutine { cont ->
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
          try {
            ctx.unregisterReceiver(this)
          } catch (_: Exception) {
          }
          if (cont.isActive) cont.resume(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false))
        }
      }
      val filter = IntentFilter(action)
      if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      else ctx.registerReceiver(receiver, filter)
      cont.invokeOnCancellation {
        try {
          ctx.unregisterReceiver(receiver)
        } catch (_: Exception) {
        }
      }
      // Android fills in the answer, so the PendingIntent must be mutable; the package makes it explicit.
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val pi = PendingIntent.getBroadcast(ctx, 0, Intent(action).setPackage(ctx.packageName), flags)
      usb.requestPermission(device, pi)
    }
  }

  private suspend fun connect() {
    disconnectNow()
    val usb = context.getSystemService(Context.USB_SERVICE) as UsbManager
    val found = findAdb() ?: throw AdbException(
      if (usb.deviceList.isEmpty()) "No phone found on the cable. Check the cable is in both phones. Still nothing? Turn the cable round (swap its ends)."
      else "A phone is connected, but its USB debugging is off. On the kiosk phone: Settings → System → Developer options → USB debugging on. Then unplug and plug in again.",
    )
    val (device, iface, eps) = found
    if (!askPermission(usb, device)) throw AdbException("Permission to use the kiosk phone was refused. Tap Start again and choose OK.")
    val conn = usb.openDevice(device) ?: throw AdbException("Couldn't open the kiosk phone. Unplug and plug in again.")
    if (!conn.claimInterface(iface, true)) {
      conn.close()
      throw AdbException("Another app is using the kiosk phone (e.g. Bugjaeger). Close it, unplug and plug in again.")
    }
    usbConn = conn
    usbIface = iface
    val a = AdbUsb(conn, eps.first, eps.second)
    adb = a
    a.connect(AdbKey.load(context.noBackupFilesDir)) {
      sendEvent("onProgress", mapOf("stage" to "allow"))
    }
  }

  private fun disconnectNow() {
    adb = null
    val conn = usbConn
    val iface = usbIface
    usbConn = null
    usbIface = null
    try {
      if (conn != null && iface != null) conn.releaseInterface(iface)
    } catch (_: Exception) {
    }
    try {
      conn?.close()
    } catch (_: Exception) {
    }
  }
}
