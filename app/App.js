import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { api } from './src/api';
import AttendeeScreen from './src/AttendeeScreen';
import AuthScreen from './src/AuthScreen';
import DashboardScreen from './src/DashboardScreen';
import { colors } from './src/theme';
import { Loading, PrototypeBanner } from './src/ui';

// Three screens, picked by who is logged in. No navigation library needed.
export default function App() {
  const [session, setSession] = useState(undefined); // undefined = still reading storage

  useEffect(() => {
    AsyncStorage.getItem('session').then((s) => setSession(s ? JSON.parse(s) : null));
  }, []);

  const signIn = async (s) => {
    await AsyncStorage.setItem('session', JSON.stringify(s));
    setSession(s);
  };
  const signOut = async () => {
    api('/auth/logout', { method: 'POST', token: session?.token }).catch(() => {});
    await AsyncStorage.removeItem('session');
    setSession(null);
  };

  let screen = <Loading />;
  if (session === null) screen = <AuthScreen onSignedIn={signIn} />;
  else if (session?.user.role === 'organiser') screen = <DashboardScreen session={session} onSignOut={signOut} />;
  else if (session) screen = <AttendeeScreen session={session} onSignOut={signOut} />;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.page}>
        <StatusBar style="light" />
        <PrototypeBanner />
        {screen}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: colors.night } });
