// App entry. Push messages that arrive while the app is CLOSED are handled
// here, before any screen loads, so the phone can ring. Then the normal app starts.
import { Platform } from 'react-native';

if (Platform.OS !== 'web') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getMessaging, setBackgroundMessageHandler } = require('@react-native-firebase/messaging');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { handlePush } = require('./src/lib/incoming');
  setBackgroundMessageHandler(getMessaging(), handlePush);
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
