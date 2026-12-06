/**
 * App-start alarm wiring. It runs once, from the hidden index route that every
 * launch lands on before it redirects to the Feed (app/(tabs)/index.tsx):
 *
 *  - (Re)creates the alarm notification channel with the saved sound, then has
 *    the native module patch it to the alarm audio stream, so the alarm sounds
 *    even in vibrate / ringer-off mode.
 *  - Asks for notification permission and gets the FCM token.
 *  - Stores the token and registers it with the server, retrying every 30 s.
 *  - Shows alarms that arrive while the app is open, and plays the sound.
 *  - Registers the stop handler that the root layout's DISMISS action calls.
 *
 * Moved unchanged from the old HomeScreen, which held it next to a game-list
 * UI that was never shown.
 */
import { useEffect, useRef } from 'react';
import { NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';
import notifee, { AndroidImportance, AndroidCategory, AndroidVisibility } from '@notifee/react-native';
import { registerStopHandler } from '../alarmSoundHandler';
import { ALARM_SOUND_KEY, FCM_TOKEN_KEY } from '../constants/storage-keys';
import { apiPostJson } from '../services/api';

const ALARM_CHANNEL = 'classic_alarm';

/**
 * Set up Notifee channels and get the FCM push token.
 * Creates/recreates the alarm channel on every call so Android picks up
 * any channel config changes (Android caches channel settings otherwise).
 */
async function setupNotifee(): Promise<string | undefined> {
  try {
    if (Platform.OS === 'android') {
      const savedSound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
      // Notifee creates the base channel, then the native module overwrites it
      // with AudioAttributes.USAGE_ALARM so the sound plays even in vibrate mode.
      await notifee.deleteChannel(ALARM_CHANNEL).catch(() => {});
      await notifee.createChannel({
        id:         ALARM_CHANNEL,
        name:       'Classic Alarm',
        sound:      savedSound,
        importance: AndroidImportance.HIGH,
        bypassDnd:  true,
        visibility: AndroidVisibility.PUBLIC,
        vibration:  true,
        vibrationPattern: [100, 300, 200, 400],
      });
      // Patch channel to use STREAM_ALARM — bypasses vibrate/ringer-off mode
      await NativeModules.AlarmChannel?.patchChannel(ALARM_CHANNEL, savedSound);
    }

    const permission = await notifee.requestPermission();
    if (permission.authorizationStatus < 1) {
      console.warn('[Notifee] Notification permission denied');
      return undefined;
    }

    const token = await messaging().getToken();
    return token;
  } catch (error: any) {
    console.error('[Notifee] Setup error:', error?.message ?? error);
    return undefined;
  }
}

/** Register the token with the server. Returns false on any failure. */
async function sendTokenToServer(token: string): Promise<boolean> {
  try {
    const resp = await apiPostJson('/register-token', { push_token: token, sound_channel: ALARM_CHANNEL });
    return resp.ok;
  } catch {
    return false;
  }
}

// ── Alarm audio helpers (native MediaPlayer via AlarmChannelModule) ──
const playAlarmSound = async () => {
  const sound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
  NativeModules.AlarmChannel?.startAlarmSound(sound);
};

const stopAlarmSound = () => {
  NativeModules.AlarmChannel?.stopAlarmSound();
};

export function useAlarmStartup(): void {
  const retryIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    // Set up Notifee channels + get FCM token, then register with server
    setupNotifee().then(async (token: string | undefined) => {
      if (!token) return;
      // Persist token so _layout.tsx can read it as `old_token` when FCM rotates.
      AsyncStorage.setItem(FCM_TOKEN_KEY, token).catch(() => {});
      const success = await sendTokenToServer(token);
      if (!success) {
        retryIntervalRef.current = setInterval(async () => {
          const ok = await sendTokenToServer(token);
          if (ok) {
            clearInterval(retryIntervalRef.current!);
            retryIntervalRef.current = null;
          }
        }, 30_000);
      }
    });

    // Foreground: FCM data message arrives while app is open → display via Notifee
    const unsubMessage = messaging().onMessage(async remoteMessage => {
      const data = remoteMessage.data ?? {};
      if (data.alert_type === 'alarm') {
        const savedSound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
        await notifee.displayNotification({
          title: String(data.title ?? 'NBA Alarm'),
          body:  String(data.body  ?? ''),
          data:  { alert_type: 'alarm' },
          android: {
            channelId:        String(data.channel_id ?? ALARM_CHANNEL),
            sound:            savedSound,
            importance:       AndroidImportance.HIGH,
            category:         AndroidCategory.ALARM,
            visibility:       AndroidVisibility.PUBLIC,
            pressAction:      { id: 'default' },
            actions:          [{ title: 'DISMISS', pressAction: { id: 'dismiss' } }],
          },
        });
        playAlarmSound();
      } else {
        // Silent mode — regular notification, no sound
        await notifee.createChannel({ id: 'silent', name: 'Silent Updates', importance: AndroidImportance.DEFAULT });
        await notifee.displayNotification({
          title: String(data.title ?? 'NBA Update'),
          body:  String(data.body  ?? ''),
          data:  { alert_type: 'silent' },
          android: {
            channelId:   'silent',
            importance:  AndroidImportance.DEFAULT,
            pressAction: { id: 'default' },
          },
        });
      }
    });

    // Register stop handler so _layout.tsx can stop the alarm sound on DISMISS
    registerStopHandler(stopAlarmSound);

    return () => {
      unsubMessage();
      if (retryIntervalRef.current) clearInterval(retryIntervalRef.current);
    };
  }, []);
}
