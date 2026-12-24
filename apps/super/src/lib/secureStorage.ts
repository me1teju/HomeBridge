import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// Where the login (session) is saved on the phone (security audit 2026-12-06): the phone's
// encrypted storage (Android Keystore), not plain app storage, so a staff login can't be
// copied off a rooted or stolen phone as easily.
// In the browser (testing only) there is no encrypted storage, so AsyncStorage is used.
// Same file in apps/admin and apps/super.

// Encrypted storage allows only letters, numbers, ".", "-" and "_" in names.
const safeKey = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_');

export const secureStorage =
  Platform.OS === 'web'
    ? AsyncStorage
    : {
        async getItem(key: string): Promise<string | null> {
          return SecureStore.getItemAsync(safeKey(key));
        },
        async setItem(key: string, value: string): Promise<void> {
          await SecureStore.setItemAsync(safeKey(key), value);
        },
        async removeItem(key: string): Promise<void> {
          await SecureStore.deleteItemAsync(safeKey(key));
        },
      };
