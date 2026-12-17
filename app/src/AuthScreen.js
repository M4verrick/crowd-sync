import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api } from './api';
import { colors, space } from './theme';
import { Button, Field, Notice, styles as ui } from './ui';

export default function AuthScreen({ onSignedIn }) {
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    if (mode === 'signup' && password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      const session = await api(mode === 'login' ? '/auth/login' : '/auth/signup', {
        method: 'POST',
        body: { email: email.trim(), password },
      });
      await onSignedIn(session);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        <View style={styles.inner}>
          <Text style={styles.brand} accessibilityRole="header">Crowd Sync</Text>
          <Text style={styles.tagline}>Sector-by-sector guidance for safer exits at large events.</Text>

          <View style={styles.tabs} accessibilityRole="tablist">
            {[['login', 'Log in'], ['signup', 'Sign up']].map(([key, text]) => (
              <Pressable key={key} onPress={() => { setMode(key); setError(''); }} accessibilityRole="tab"
                accessibilityState={{ selected: mode === key }} style={[styles.tab, mode === key && styles.tabOn]}>
                <Text style={[styles.tabText, mode === key && styles.tabTextOn]}>{text}</Text>
              </Pressable>
            ))}
          </View>

          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email"
            keyboardType="email-address" placeholder="you@example.test" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} placeholder="At least 8 characters"
            onSubmitEditing={mode === 'login' ? submit : undefined} />
          {mode === 'signup' && (
            <Field label="Confirm password" value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" />
          )}
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Button label={mode === 'login' ? 'Log in' : 'Create account'} onPress={submit} busy={busy} disabled={!email || !password} />

          <Text style={[ui.muted, { marginTop: space.xl }]}>
            Attendees sign up here. The demo organiser account is organiser@example.test (password set in the project's .env file).
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', padding: space.xl },
  inner: { width: '100%', maxWidth: 420, alignSelf: 'center' },
  brand: { color: colors.ink, fontSize: 36, fontWeight: '900', letterSpacing: -0.5 },
  tagline: { color: colors.muted, fontSize: 16, lineHeight: 22, marginTop: space.xs, marginBottom: space.xl },
  tabs: { flexDirection: 'row', backgroundColor: colors.raised, borderRadius: 10, padding: 4, marginBottom: space.lg },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  tabOn: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.hivis },
  tabText: { color: colors.muted, fontSize: 15, fontWeight: '600' },
  tabTextOn: { color: colors.ink },
});
