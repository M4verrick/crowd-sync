import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, space } from './theme';

export function PrototypeBanner() {
  return (
    <View style={styles.prototype} accessibilityRole="note">
      <Text style={styles.prototypeText}>
        PROTOTYPE, not a certified safety system. In a real emergency, follow venue staff and announcements.
      </Text>
    </View>
  );
}

export function Button({ label, onPress, kind = 'primary', disabled, busy, accessibilityHint }) {
  const look = { primary: styles.primary, quiet: styles.quiet, danger: styles.dangerBtn }[kind];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
      style={({ pressed }) => [styles.button, look, (disabled || busy) && styles.disabled, pressed && styles.pressed]}
    >
      {busy ? <ActivityIndicator color={colors.ink} /> : <Text style={[styles.buttonText, kind === 'primary' && styles.primaryText, kind === 'quiet' && styles.quietText]}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={styles.label} nativeID={label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.muted} style={styles.input} {...props} />
    </View>
  );
}

export function Card({ title, children, style }) {
  return (
    <View style={[styles.card, style]}>
      {title ? <Text style={styles.cardTitle} accessibilityRole="header">{title}</Text> : null}
      {children}
    </View>
  );
}

export function Notice({ tone = 'info', children }) {
  const symbol = { info: 'i', error: '!', warn: '!' }[tone];
  return (
    <View style={[styles.notice, tone === 'error' && styles.noticeError, tone === 'warn' && styles.noticeWarn]} accessibilityRole={tone === 'info' ? 'text' : 'alert'}>
      <Text style={styles.noticeSymbol}>{symbol}</Text>
      <Text style={styles.noticeText}>{children}</Text>
    </View>
  );
}

export function Loading({ label = 'Loading' }) {
  return (
    <View style={styles.loading} accessibilityLabel={label}>
      <ActivityIndicator color={colors.hivis} />
      <Text style={styles.muted}>{label}…</Text>
    </View>
  );
}

// Every action that sends instructions to attendees goes through this dialog.
export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onCancel, busy }) {
  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={onCancel}>
      <View style={styles.scrim}>
        <View style={styles.dialog} accessibilityViewIsModal accessibilityRole="alert">
          <Text style={styles.dialogTitle}>{title}</Text>
          <Text style={styles.dialogBody}>{body}</Text>
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Button label="Cancel" kind="quiet" onPress={onCancel} /></View>
            <View style={{ flex: 1 }}><Button label={confirmLabel} kind="danger" onPress={onConfirm} busy={busy} /></View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export const styles = StyleSheet.create({
  prototype: { backgroundColor: colors.wait, paddingVertical: 6, paddingHorizontal: space.lg },
  prototypeText: { color: '#1a1400', fontSize: 13, fontWeight: '700', textAlign: 'center' },
  button: { minHeight: 48, borderRadius: radius, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  primary: { backgroundColor: colors.hivis },
  quiet: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.line },
  dangerBtn: { backgroundColor: '#c62828' },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.8 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  primaryText: { color: '#160800' }, // dark on hi-vis orange passes AA contrast; white does not
  quietText: { color: colors.ink },
  label: { color: colors.muted, fontSize: 13, fontWeight: '600', marginBottom: space.xs, textTransform: 'uppercase', letterSpacing: 0.6 },
  input: {
    minHeight: 48, backgroundColor: colors.raised, borderRadius: radius, borderWidth: 1, borderColor: colors.line,
    color: colors.ink, fontSize: 16, paddingHorizontal: space.md,
  },
  card: { backgroundColor: colors.panel, borderRadius: radius, padding: space.lg, borderWidth: 1, borderColor: colors.line, marginBottom: space.lg },
  cardTitle: { color: colors.ink, fontSize: 18, fontWeight: '700', marginBottom: space.md },
  notice: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', padding: space.md, borderRadius: radius, backgroundColor: colors.raised, marginBottom: space.md },
  noticeError: { backgroundColor: '#3a1717', borderWidth: 1, borderColor: colors.danger },
  noticeWarn: { backgroundColor: '#3a3010', borderWidth: 1, borderColor: colors.wait },
  noticeSymbol: { color: colors.ink, fontWeight: '900', width: 18, textAlign: 'center', borderWidth: 1.5, borderColor: colors.ink, borderRadius: 9, fontSize: 12, lineHeight: 15 },
  noticeText: { color: colors.ink, fontSize: 15, flex: 1, lineHeight: 21 },
  loading: { padding: space.xl, alignItems: 'center', gap: space.sm },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  body: { color: colors.ink, fontSize: 15, lineHeight: 22 },
  row: { flexDirection: 'row', gap: space.md, alignItems: 'center' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: space.xl },
  dialog: { backgroundColor: colors.panel, borderRadius: radius, padding: space.xl, maxWidth: 460, width: '100%', alignSelf: 'center', borderWidth: 2, borderColor: colors.hivis },
  dialogTitle: { color: colors.ink, fontSize: 20, fontWeight: '800', marginBottom: space.sm },
  dialogBody: { color: colors.ink, fontSize: 15, lineHeight: 22, marginBottom: space.xl },
});
