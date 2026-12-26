import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// Where the login (session) is saved on the phone: the phone's encrypted storage (Android
// Keystore, iPhone keychain). In the browser (testing only) there is none, so AsyncStorage.

// AFTER_FIRST_UNLOCK: the login must be readable while the phone is locked (answering or
// declining from the lock screen, ringing with the app closed). THIS_DEVICE_ONLY: it is
// not copied to another phone from a backup.
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const secureStorage =
  Platform.OS === 'web'
    ? AsyncStorage
    : {
        getItem: (key: string) => SecureStore.getItemAsync(key, options),
        setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
        removeItem: (key: string) => SecureStore.deleteItemAsync(key, options),
      };
