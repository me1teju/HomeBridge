// App entry. Push messages that arrive while the app is CLOSED are handled
// here, before any screen loads, so the phone can ring. Then the normal app starts.
import { Platform } from 'react-native';

if (Platform.OS !== 'web') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getMessaging, setBackgroundMessageHandler } = require('@react-native-firebase/messaging');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { handlePush } = require('./src/lib/incoming');
  setBackgroundMessageHandler(getMessaging(), handlePush);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
require('expo-router/entry');
