package expo.modules.videodecoder

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Other people's video in a call: decode VP8/VP9 in software, not with the
// phone's built-in (hardware) decoder.
// Why: on some phones (seen on a MediaTek OnePlus/Oppo, 2026-11-17) the hardware
// VP8 decoder keeps decoding after a quality switch, but no pictures reach the
// screen any more, so the other people's video goes black for the rest of the call.
// Software decoding works the same on every phone (a little more battery).
// LiveKit's decoder settings are changed by name (reflection), so this module
// needs no build links to LiveKit. Runs when the app starts, before any call.
class VideoDecoderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VideoDecoder")
    OnCreate { useSoftwareDecoding() }
    // For checking: "ok", or why it couldn't be changed.
    Function("status") { useSoftwareDecoding() }
  }

  private fun useSoftwareDecoding(): String {
    return try {
      val optionsClass = Class.forName("com.oney.WebRTCModule.WebRTCModuleOptions")
      val options = optionsClass.getMethod("getInstance").invoke(null)
      val factory = optionsClass.getField("videoDecoderFactory").get(options)
        ?: return "no decoder factory"
      factory.javaClass
        .getMethod("setForceSWCodecList", List::class.java)
        .invoke(factory, listOf("VP8", "VP9"))
      "ok"
    } catch (e: Throwable) {
      "failed: ${e.javaClass.simpleName}: ${e.message}"
    }
  }
}
