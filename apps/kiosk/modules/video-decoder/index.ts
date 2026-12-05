// Phones only (Android): see android/.../VideoDecoderModule.kt.
import { requireOptionalNativeModule } from 'expo';

const mod = requireOptionalNativeModule<{ status(): string }>('VideoDecoder');

// "ok" when other people's video is decoded in software (or why not).
export function videoDecoderStatus(): string {
  return mod ? mod.status() : 'not available';
}
