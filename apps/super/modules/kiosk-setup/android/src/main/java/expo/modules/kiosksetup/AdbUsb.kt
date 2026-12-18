package expo.modules.kiosksetup

import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

// An error whose message is shown to the super user as it is: write it in plain English.
class AdbException(message: String) : Exception(message)

// A minimal adb client over a USB cable: the same messages a laptop's adb sends to a phone with
// USB debugging on (AOSP "adb protocol": 24-byte header + payload; CNXN to connect, AUTH with
// our key, OPEN a service such as "shell:…", WRTE/OKAY to move data, CLSE when done).
// One command at a time; callers must not use it from two threads at once.
internal class AdbUsb(
  private val conn: UsbDeviceConnection,
  private val epIn: UsbEndpoint,
  private val epOut: UsbEndpoint,
) {
  companion object {
    private const val A_CNXN = 0x4e584e43
    private const val A_AUTH = 0x48545541
    private const val A_OPEN = 0x4e45504f
    private const val A_OKAY = 0x59414b4f
    private const val A_CLSE = 0x45534c43
    private const val A_WRTE = 0x45545257
    private const val VERSION = 0x01000000 // the classic version: every adbd understands it
    private const val OUR_MAX_DATA = 256 * 1024
    private const val AUTH_TOKEN = 1
    private const val AUTH_SIGNATURE = 2
    private const val AUTH_RSAPUBLICKEY = 3
    private const val USB_CHUNK = 16 * 1024 // one USB transfer at most (old Android limit)
    private const val ALLOW_WAIT_MS = 120_000L // time to tap "Allow" on the kiosk phone
  }

  private class Msg(val cmd: Int, val arg0: Int, val arg1: Int, val data: ByteArray)

  @Volatile var cancelled = false
  private var deviceMaxData = 4096
  private var nextLocalId = 1

  private fun now() = System.currentTimeMillis()

  private fun checkCancelled() {
    if (cancelled) throw AdbException("Stopped.")
  }

  private fun write(cmd: Int, arg0: Int, arg1: Int, data: ByteArray = ByteArray(0), len: Int = data.size) {
    var sum = 0
    for (i in 0 until len) sum += data[i].toInt() and 0xff
    val header = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN)
      .putInt(cmd).putInt(arg0).putInt(arg1).putInt(len).putInt(sum).putInt(cmd.inv())
      .array()
    bulkOut(header, header.size)
    if (len > 0) bulkOut(data, len)
  }

  private fun bulkOut(buf: ByteArray, len: Int) {
    var off = 0
    while (off < len) {
      checkCancelled()
      val n = minOf(USB_CHUNK, len - off)
      val sent = conn.bulkTransfer(epOut, buf, off, n, 5000)
      if (sent <= 0) throw AdbException("The kiosk phone stopped answering. Check the cable and try again.")
      off += sent
    }
  }

  // The next message, or null if none arrived within timeoutMs.
  private fun read(timeoutMs: Int): Msg? {
    checkCancelled()
    val header = ByteArray(24)
    val got = conn.bulkTransfer(epIn, header, 24, timeoutMs)
    if (got <= 0) return null
    if (got != 24) throw AdbException("The kiosk phone sent something unexpected. Unplug the cable and try again.")
    val bb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
    val cmd = bb.int
    val arg0 = bb.int
    val arg1 = bb.int
    val len = bb.int
    bb.int // checksum: not checked (newer phones send 0)
    val magic = bb.int
    if (magic != cmd.inv() || len < 0 || len > 16 * 1024 * 1024) {
      throw AdbException("The kiosk phone sent something unexpected. Unplug the cable and try again.")
    }
    val data = ByteArray(len)
    var off = 0
    val deadline = now() + 10_000
    while (off < len) {
      checkCancelled()
      val n = conn.bulkTransfer(epIn, data, off, minOf(USB_CHUNK, len - off), 1000)
      if (n > 0) off += n
      else if (now() > deadline) throw AdbException("The kiosk phone stopped answering. Check the cable and try again.")
    }
    return Msg(cmd, arg0, arg1, data)
  }

  // Log in to the kiosk phone. The first time, the kiosk phone asks "Allow USB debugging?":
  // onAskAllow() is called then, so the screen can say "tap Allow on the kiosk phone".
  fun connect(key: AdbKey, onAskAllow: () -> Unit) {
    write(A_CNXN, VERSION, OUR_MAX_DATA, "host::\u0000".toByteArray())
    var sentSignature = false
    var sentKey = false
    var deadline = now() + 15_000
    while (true) {
      if (now() > deadline) {
        throw AdbException(
          if (sentKey) "Nobody tapped Allow on the kiosk phone. Unplug, plug in again, then tick \"Always allow\" and tap Allow."
          else "The kiosk phone didn't answer. Check that USB debugging is on (Developer options), then unplug and plug in again.",
        )
      }
      val m = read(500) ?: continue
      when (m.cmd) {
        A_CNXN -> {
          deviceMaxData = if (m.arg1 > 0) m.arg1 else 4096
          return
        }
        A_AUTH -> if (m.arg0 == AUTH_TOKEN) {
          if (!sentSignature) {
            // Maybe this kiosk phone already trusts us ("Always allow" earlier).
            write(A_AUTH, AUTH_SIGNATURE, 0, key.sign(m.data))
            sentSignature = true
          } else if (!sentKey) {
            // Not trusted yet: send our key, and the kiosk phone shows "Allow USB debugging?".
            write(A_AUTH, AUTH_RSAPUBLICKEY, 0, key.publicKeyForAdb())
            sentKey = true
            onAskAllow()
            deadline = now() + ALLOW_WAIT_MS
          }
        }
      }
    }
  }

  // Run one service ("shell:dpm …", "exec:cmd package install …") and return what it printed.
  // With input, that many bytes are sent to it first (the app file for an install).
  fun run(
    service: String,
    input: InputStream? = null,
    onSent: ((Long) -> Unit)? = null,
    timeoutMs: Long = 60_000,
  ): String {
    val local = nextLocalId++
    write(A_OPEN, local, 0, (service + "\u0000").toByteArray())
    val out = ByteArrayOutputStream()

    // Wait for the kiosk phone to accept.
    var remote = 0
    var deadline = now() + 15_000
    while (remote == 0) {
      if (now() > deadline) throw AdbException("The kiosk phone didn't answer. Unplug the cable and try again.")
      val m = read(500) ?: continue
      if (m.arg1 != local) continue
      when (m.cmd) {
        A_OKAY -> remote = m.arg0
        A_CLSE -> throw AdbException("The kiosk phone refused the command. Unplug the cable and try again.")
      }
    }

    // Send the input piece by piece; each piece must be acknowledged (OKAY) before the next.
    var closedEarly = false
    if (input != null) {
      val chunk = ByteArray(minOf(deviceMaxData, OUR_MAX_DATA))
      var sent = 0L
      send@ while (true) {
        val n = input.read(chunk)
        if (n <= 0) break
        write(A_WRTE, local, remote, chunk, n)
        sent += n
        onSent?.invoke(sent)
        deadline = now() + 30_000
        while (true) {
          if (now() > deadline) throw AdbException("The kiosk phone stopped answering. Check the cable and try again.")
          val m = read(500) ?: continue
          if (m.arg1 != local) continue
          when (m.cmd) {
            A_OKAY -> continue@send
            A_WRTE -> {
              out.write(m.data)
              write(A_OKAY, local, remote)
            }
            A_CLSE -> {
              closedEarly = true // it gave up (its message is in `out`)
              break@send
            }
          }
        }
      }
    }

    // Collect everything it prints until it closes.
    if (!closedEarly) {
      deadline = now() + timeoutMs
      while (true) {
        if (now() > deadline) throw AdbException("The kiosk phone took too long. Unplug the cable and try again.")
        val m = read(500) ?: continue
        if (m.arg1 != local) continue
        when (m.cmd) {
          A_WRTE -> {
            out.write(m.data)
            write(A_OKAY, local, remote)
          }
          A_CLSE -> break
        }
      }
    }
    try {
      write(A_CLSE, local, remote)
    } catch (_: Exception) {
    }
    return out.toString(Charsets.UTF_8.name())
  }
}
