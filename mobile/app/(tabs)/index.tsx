import { useNavigation, useNavigationContainerRef, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { useAlarmStartup } from '../../hooks/use-alarm-startup';

// Every launch lands on this hidden route. It sets up alarms and push
// registration, including the handler that rings alarms arriving while the app
// is open (useAlarmStartup), then sends the user on to the Feed. It renders
// nothing; the hook's listeners live exactly as long as this route did when it
// was the old HomeScreen.
export default function IndexRoute() {
  const router = useRouter();
  const navigation = useNavigation();
  const navRef = useNavigationContainerRef();

  // Android can rebuild the screen while the app's code keeps running: after
  // Back on the Feed, a font size or language change, or when it frees memory.
  // The whole tree then mounts in one go and this effect can run before the
  // navigator is ready, and navigating at that moment throws (the "CRASH"
  // screen). So wait for the navigator, and only move on while this hidden
  // route is the one showing, so a rebuild never pulls the user off a screen.
  useEffect(() => {
    let done = false;
    const goToFeed = () => {
      if (done || !navRef.isReady()) return;
      done = true;
      if (navigation.isFocused()) router.replace('/feed');
    };
    goToFeed();
    if (done) return;
    const offReady = navRef.addListener('ready', goToFeed);
    const offState = navRef.addListener('state', goToFeed);
    return () => { offReady(); offState(); };
  }, [navRef, navigation, router]);

  useAlarmStartup();
  return null;
}
