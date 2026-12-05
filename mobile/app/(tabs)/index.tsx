import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { useAlarmStartup } from '../../hooks/use-alarm-startup';

// Every launch lands on this hidden route. It sets up alarms and push
// registration, including the handler that rings alarms arriving while the app
// is open (useAlarmStartup), then sends the user on to the Feed. It renders
// nothing; the hook's listeners live exactly as long as this route did when it
// was the old HomeScreen.
export default function IndexRoute() {
  const router = useRouter();
  useEffect(() => { router.replace('/feed'); }, []);
  useAlarmStartup();
  return null;
}
