/**
 * alarmSoundHandler.ts
 *
 * Shared module so _layout.tsx can trigger stopAlarmSound()
 * defined in hooks/use-alarm-startup.ts without prop-drilling or context.
 *
 * useAlarmStartup registers the handler once on mount.
 * _layout.tsx calls triggerStop() when DISMISS is pressed.
 */

let _stopHandler: (() => void | Promise<void>) | null = null;

export const registerStopHandler = (fn: () => void | Promise<void>): void => {
  _stopHandler = fn;
};

export const triggerStop = (): void => {
  _stopHandler?.();
};
