import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, space } from './theme';

// Styled like a safety sign: a symbol panel plus a plain-words command.
// Each state has its own symbol and wording, so it does not depend on colour.
export default function InstructionCard({ instruction, exits, sector, receivedAt, offline }) {
  const exitName = (id) => exits.find((e) => e.id === id)?.name || `Exit ${id}`;
  let symbol = '✓';
  let headline = 'No instructions';
  let detail = `Enjoy the event. You are in sector ${sector}. If organisers need you to move, instructions will appear here.`;
  let tone = styles.normal;

  if (instruction?.action === 'go') {
    symbol = '➜';
    headline = 'LEAVE NOW';
    detail = `Walk calmly to ${exitName(instruction.exit)}. Do not run. Help others if you can.`;
    tone = styles.go;
  } else if (instruction?.action === 'wait' && instruction.exit) {
    symbol = '✋';
    headline = 'STAY IN YOUR SECTOR';
    detail = `Your sector (${sector}) leaves in wave ${instruction.wave}, in about ${instruction.minutes} minutes, through ${exitName(instruction.exit)}. Wait for the "Leave now" instruction.`;
    tone = styles.wait;
  } else if (instruction?.action === 'wait') {
    symbol = '✋';
    headline = 'STAY WHERE YOU ARE';
    detail = instruction.reason || 'Wait for staff instructions.';
    tone = styles.wait;
  }

  const time = receivedAt ? new Date(receivedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null;
  return (
    <View style={[styles.card, tone]} accessibilityRole="alert" accessibilityLiveRegion="assertive"
      accessibilityLabel={`${headline}. ${detail}`}>
      <View style={styles.symbolBox}><Text style={styles.symbol} accessibilityElementsHidden importantForAccessibility="no">{symbol}</Text></View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.headline, tone === styles.wait && styles.darkText]}>{headline}</Text>
        <Text style={[styles.detail, tone === styles.wait && styles.darkText]}>{detail}</Text>
        {time ? (
          <Text style={[styles.meta, tone === styles.wait && styles.darkText]}>
            {offline ? `Offline. Last instruction received at ${time}.` : `Updated ${time}`}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', borderRadius: radius, overflow: 'hidden', marginBottom: space.lg, borderWidth: 2, borderColor: colors.ink },
  normal: { backgroundColor: colors.panel, borderColor: colors.line },
  go: { backgroundColor: colors.go },
  wait: { backgroundColor: colors.wait },
  symbolBox: { width: 84, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.25)' },
  symbol: { fontSize: 44, color: '#fff' },
  headline: { color: '#fff', fontSize: 26, fontWeight: '900', letterSpacing: 0.5, padding: space.md, paddingBottom: space.xs },
  detail: { color: '#fff', fontSize: 17, lineHeight: 24, paddingHorizontal: space.md, paddingBottom: space.md },
  meta: { color: '#fff', fontSize: 13, paddingHorizontal: space.md, paddingBottom: space.md, fontWeight: '600' },
  darkText: { color: '#1a1400' },
});
