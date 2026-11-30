// Phones only: switch on LiveKit's calling engine once, when the app starts.
import { registerGlobals, setupIOSAudioManagement } from '@livekit/react-native';
import type { AppleAudioConfiguration } from '@livekit/react-native';
import * as Ring from '../../modules/call-ring';

registerGlobals();

// iPhone (builds from 2026-11-30): LiveKit's automatic sound manager puts back
// "video chat + loudspeaker" every time its sound engine restarts. Choosing the
// earpiece or Bluetooth on Apple's call screen restarts it, so the sound jumped
// straight back to the loudspeaker. Use the normal phone-call setting instead
// (same as modules/call-ring/ios/CallAudio.swift); the loudspeaker is switched on
// separately at the start of a call and can then be changed anywhere.
if (Ring.canChooseAudioRoute()) {
  const call: AppleAudioConfiguration = {
    audioCategory: 'playAndRecord',
    audioCategoryOptions: ['allowAirPlay', 'allowBluetooth', 'allowBluetoothA2DP'],
    audioMode: 'voiceChat',
  };
  setupIOSAudioManagement(false, { recording: call, recordingWithoutVoiceProcessing: call, playout: call });
}

export const CALLS_SUPPORTED = true;
