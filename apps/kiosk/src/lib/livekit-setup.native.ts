// Phones only: switch on LiveKit's calling engine once, when the app starts.
import { registerGlobals } from '@livekit/react-native';
import { videoDecoderStatus } from '../../modules/video-decoder';

registerGlobals();

// Other people's video: software decoding. On this kiosk phone (MediaTek OnePlus)
// the hardware decoder kept decoding after a quality switch, but no pictures
// reached one person's square: black or frozen video in conference calls
// (2026-12-05). Same module as the parent app; it switches itself on at start-up.
console.log('Video decoder:', videoDecoderStatus());

export const CALLS_SUPPORTED = true;
