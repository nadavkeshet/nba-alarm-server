// The app's confirm dialog, for every action that removes something the user
// set up. It started in the Active screen; Alert Settings and the Trophy Room
// use the same one, so every delete asks the same way. Back and a tap outside
// the box both cancel.
//
// Without onConfirm it is a notice with a single OK button (used to say that
// a delete or a change didn't go through).

import * as Haptics from 'expo-haptics';
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm?: () => void;
}

export function ConfirmDialog({ request, onDismiss }: {
  request: ConfirmRequest | null;
  onDismiss: () => void;
}) {
  const { colors: C } = useTheme();
  const { t } = useLanguage();
  const isNotice = request != null && request.onConfirm == null;
  return (
    <Modal visible={request != null} transparent animationType="fade" onRequestClose={onDismiss} statusBarTranslucent>
      <Pressable
        style={styles.overlay}
        onPress={onDismiss}
        accessibilityRole="button"
        accessibilityLabel={isNotice ? t('ux.ok') : t('active.keep')}
      >
        {/* The box swallows taps so only the dim area around it cancels. */}
        <Pressable style={[styles.box, { backgroundColor: C.card, borderColor: C.border }]} onPress={() => {}}>
          <Text style={[styles.title, { color: C.textPrimary }]}>{request?.title}</Text>
          <Text style={[styles.message, { color: C.textMuted }]}>{request?.message}</Text>
          {isNotice ? (
            <TouchableOpacity style={styles.okBtn} onPress={onDismiss} accessibilityRole="button">
              <Text style={[styles.okText, { color: C.orange }]}>{t('ux.ok')}</Text>
            </TouchableOpacity>
          ) : (
          <View style={styles.buttons}>
            <TouchableOpacity
              style={[styles.cancelBtn, { backgroundColor: C.cardAlt, borderColor: C.border }]}
              onPress={onDismiss}
              accessibilityRole="button"
            >
              <Text style={[styles.cancelText, { color: C.textMuted }]}>{t('active.keep')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.deleteBtn}
              accessibilityRole="button"
              onPress={() => {
                const confirm = request?.onConfirm;
                onDismiss();
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
                confirm?.();
              }}
            >
              <Text style={styles.deleteText}>{request?.confirmLabel ?? t('active.delete')}</Text>
            </TouchableOpacity>
          </View>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center', justifyContent: 'center', padding: 32,
  },
  box: {
    width: '100%', borderRadius: 20, borderWidth: 1,
    padding: 28, alignItems: 'center',
  },
  title: { fontSize: 20, fontWeight: '900', marginBottom: 10, textAlign: 'center' },
  message: { fontSize: 14, textAlign: 'center', lineHeight: 20, marginBottom: 28 },
  buttons: { flexDirection: 'row', gap: 12, width: '100%' },
  cancelBtn: {
    flex: 1, minHeight: 48, justifyContent: 'center', borderRadius: 12,
    borderWidth: 1, alignItems: 'center',
  },
  cancelText: { fontWeight: '700', fontSize: 15 },
  deleteBtn: {
    flex: 1, minHeight: 48, justifyContent: 'center', borderRadius: 12,
    backgroundColor: 'rgba(201,8,42,0.2)',
    borderWidth: 1, borderColor: 'rgba(201,8,42,0.5)',
    alignItems: 'center',
  },
  deleteText: { color: '#ff4d6d', fontWeight: '800', fontSize: 15 },
  okBtn: {
    width: '100%', minHeight: 48, justifyContent: 'center', borderRadius: 12,
    backgroundColor: 'rgba(255,107,0,0.15)',
    borderWidth: 1, borderColor: 'rgba(255,107,0,0.4)',
    alignItems: 'center',
  },
  okText: { fontWeight: '800', fontSize: 15 },
});
