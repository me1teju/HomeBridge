// App entry. Push messages that arrive while the app is CLOSED are handled
// here, before any screen loads, so the phone can ring. Then the normal app starts.
import { Platform } from 'react-native';

if (Platform.OS !== 'web') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getMessaging, onMessage, setBackgroundMessageHandler } = require('@react-native-firebase/messaging');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { handlePush } = require('./src/lib/incoming');
  setBackgroundMessageHandler(getMessaging(), handlePush);
  // While our full-screen ringing screen is showing, Android counts the app as
  // "open", so Firebase hands messages to onMessage instead of the background
  // handler. If the app's screens never started (closed app, after a restart),
  // nobody was listening there: the "stop ringing" message was lost and the
  // ringing screen stayed up to 60 s after the student hung up (pitch test P17,
  // Xiaomi, 2026-12-09). Listen here too, for "stop ringing" only (the app's own
  // listener in lib/incoming handles everything else once it starts).
  onMessage(getMessaging(), async (msg: { data?: Record<string, unknown> }) => {
    if (msg?.data?.type === 'call_update') await handlePush(msg as Parameters<typeof handlePush>[0]);
  });
  // Decline on the ringing notification/screen: tell the server, even with no
  // screen open (started by modules/call-ring).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { AppRegistry } = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { sendDecline } = require('./src/lib/incoming');
  AppRegistry.registerHeadlessTask('HomeBridgeDecline', () => async (data: { callId?: string }) => {
    if (data?.callId) await sendDecline(data.callId);
  });
  // Other people's video: software decoding (the hardware decoder on some phones
  // goes black mid-call). See modules/video-decoder.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  console.log('Video decoder:', require('./modules/video-decoder').videoDecoderStatus());
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
require('expo-router/entry');
