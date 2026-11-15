// Phones only: switch on LiveKit's calling engine once, when the app starts.
import { registerGlobals } from '@livekit/react-native';

registerGlobals();

export const CALLS_SUPPORTED = true;
