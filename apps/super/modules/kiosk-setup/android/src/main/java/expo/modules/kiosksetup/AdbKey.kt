package expo.modules.kiosksetup

import android.util.Base64
import java.io.File
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher

// This phone's "USB debugging" key, like the key a laptop's adb keeps in ~/.android/adbkey.
// The kiosk phone shows "Allow USB debugging?" for it once (or never again with "Always allow").
// Made once and kept in the app's private no-backup folder; it only lets this phone use
// USB debugging on phones that allowed it, and set-up kiosks switch USB debugging off when they lock.
internal class AdbKey private constructor(private val pair: KeyPair) {
  companion object {
    private const val KEY_BITS = 2048
    private const val KEY_WORDS = KEY_BITS / 32

    // adb signs the 20-byte token as if it were a SHA-1 hash: PKCS#1 v1.5 type 1 padding plus
    // the SHA-1 DigestInfo prefix, then the raw RSA private-key operation (same as AOSP adb).
    private val SIGNATURE_PADDING: ByteArray = run {
      val digestInfo = byteArrayOf(
        0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
      )
      val padLen = KEY_BITS / 8 - 20 // 236: everything before the token
      val out = ByteArray(padLen) { 0xff.toByte() }
      out[0] = 0x00
      out[1] = 0x01
      out[padLen - digestInfo.size - 1] = 0x00
      System.arraycopy(digestInfo, 0, out, padLen - digestInfo.size, digestInfo.size)
      out
    }

    fun load(dir: File): AdbKey {
      val privFile = File(dir, "kiosk-setup-adbkey")
      val pubFile = File(dir, "kiosk-setup-adbkey.pub")
      val kf = KeyFactory.getInstance("RSA")
      if (privFile.exists() && pubFile.exists()) {
        try {
          return AdbKey(
            KeyPair(
              kf.generatePublic(X509EncodedKeySpec(pubFile.readBytes())),
              kf.generatePrivate(PKCS8EncodedKeySpec(privFile.readBytes())),
            ),
          )
        } catch (_: Exception) {
          // damaged: make a new one below (the kiosk phone just asks "Allow?" again)
        }
      }
      val gen = KeyPairGenerator.getInstance("RSA")
      gen.initialize(KEY_BITS)
      val kp = gen.genKeyPair()
      privFile.writeBytes(kp.private.encoded)
      pubFile.writeBytes(kp.public.encoded)
      return AdbKey(kp)
    }
  }

  fun sign(token: ByteArray): ByteArray {
    if (token.size != 20) throw AdbException("The kiosk phone sent an unexpected login request.")
    val c = Cipher.getInstance("RSA/ECB/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, pair.private)
    c.update(SIGNATURE_PADDING)
    return c.doFinal(token)
  }

  // The public key in adb's own format (Android's RSAPublicKey struct, base64) plus a name,
  // which the kiosk phone shows in its "Allow USB debugging?" box.
  fun publicKeyForAdb(): ByteArray {
    val pub = pair.public as RSAPublicKey
    val r32 = BigInteger.ZERO.setBit(32)
    var n = pub.modulus
    var rr = BigInteger.ZERO.setBit(KEY_WORDS * 32).modPow(BigInteger.valueOf(2), n)
    val n0inv = n.remainder(r32).modInverse(r32)
    val nWords = IntArray(KEY_WORDS)
    val rrWords = IntArray(KEY_WORDS)
    for (i in 0 until KEY_WORDS) {
      var parts = rr.divideAndRemainder(r32)
      rr = parts[0]
      rrWords[i] = parts[1].toInt()
      parts = n.divideAndRemainder(r32)
      n = parts[0]
      nWords[i] = parts[1].toInt()
    }
    val buf = ByteBuffer.allocate(4 + 4 + KEY_WORDS * 4 * 2 + 4).order(ByteOrder.LITTLE_ENDIAN)
    buf.putInt(KEY_WORDS)
    buf.putInt(n0inv.negate().toInt())
    nWords.forEach { buf.putInt(it) }
    rrWords.forEach { buf.putInt(it) }
    buf.putInt(pub.publicExponent.toInt())
    val b64 = Base64.encodeToString(buf.array(), Base64.NO_WRAP)
    return "$b64 hellobheta-super\u0000".toByteArray(Charsets.UTF_8)
  }
}
