import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from './api';
import { colors, space } from './theme';
import { Button, Card, Loading, Notice, styles as ui } from './ui';
import VenueMap from './VenueMap';

const LABELS = { all_at_once: 'Everyone leaves at once', planner: 'Waves from the planner' };
const KEYS = Object.keys(LABELS);
const mmss = (s) => (s == null ? 'did not finish' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

// Plays back server-side simulations of this venue at full capacity: the same crowd leaving all at once
// and in planned waves, side by side on a wide screen. Clearly labelled: no real people.
export default function SimulationPanel({ venue, token, wide }) {
  const [minutes, setMinutes] = useState(5);
  const [runs, setRuns] = useState(null); // {all_at_once, planner}
  const [show, setShow] = useState('planner'); // which one a narrow screen shows
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const [a, p] = await Promise.all(KEYS.map((s) =>
        api(`/events/${venue.id}/simulation?strategy=${s}&wave_minutes=${minutes}`, { token })));
      setRuns({ all_at_once: a, planner: p });
      setFrame(0);
      setPlaying(true);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }, [venue.id, minutes, token]);
  useEffect(() => { run(); }, [run]); // on opening the tab and whenever the wave length changes

  const last = runs ? Math.max(...KEYS.map((k) => runs[k].frames.length)) - 1 : 0;
  const done = frame >= last;
  useEffect(() => {
    if (!playing || done) return undefined;
    const id = setInterval(() => setFrame((f) => Math.min(f + 1, last)), 100); // 5 s of simulation per 0.1 s
    return () => clearInterval(id);
  }, [playing, done, last]);

  const shown = wide ? KEYS : [show];
  const replay = () => { setFrame(0); setPlaying(true); };

  return (
    <View>
      <Notice tone="warn">SIMULATION. These dots are simulated attendees, not real people. Simple model: straight-line walking at 1.0–1.4 m/s, no collisions, exits let people through at their set rate per minute. Uses the venue's current exit settings, every sector full.</Notice>
      {error ? <Notice tone="error">{error}</Notice> : null}

      <View style={styles.controls}>
        <View style={styles.group} accessibilityRole="radiogroup" accessibilityLabel="Wave length">
          <Text style={[ui.label, { marginBottom: 0, marginRight: space.xs }]}>Wave length</Text>
          {[3, 5, 8].map((m) => <Choice key={m} label={`${m} min`} on={minutes === m} onPress={() => setMinutes(m)} />)}
        </View>
        {!wide && (
          <View style={styles.group} accessibilityRole="radiogroup" accessibilityLabel="Strategy">
            {KEYS.map((k) => <Choice key={k} label={LABELS[k]} on={show === k} onPress={() => setShow(k)} />)}
          </View>
        )}
        <Button label={done ? 'Play again' : playing ? 'Pause' : 'Play'} busy={busy} disabled={!runs}
          onPress={done ? replay : () => setPlaying(!playing)} />
      </View>

      {!runs && !error ? <Loading label="Simulating a full venue" /> : null}
      {runs ? (
        <View style={wide ? styles.columns : null}>
          {shown.map((k) => <Replay key={k} venue={venue} run={runs[k]} frame={frame} title={LABELS[k]} style={wide ? { flex: 1 } : null} />)}
        </View>
      ) : null}
      {runs ? <Results runs={runs} /> : null}
    </View>
  );
}

function Replay({ venue, run, frame, title, style }) {
  const f = run.frames[Math.min(frame, run.frames.length - 1)];
  const inside = f.points.length;
  const queue = Math.max(0, ...Object.values(f.queues));
  return (
    <Card title={title} style={style}>
      <View style={styles.facts}>
        <Fact label="Time" value={mmss(f.t)} />
        <Fact label="Still inside" value={inside} />
        <Fact label="Longest queue now" value={queue} warn={queue >= 60} />
      </View>
      <VenueMap venue={venue} counts={f.sector_counts} points={f.points} queues={f.queues}
        label={`Simulated crowd at ${mmss(f.t)}: ${inside} simulated people still inside.`} />
    </Card>
  );
}

function Fact({ label, value, warn }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={[styles.factValue, warn && { color: colors.wait }]}>{value}</Text>
      <Text style={ui.muted}>{label}</Text>
    </View>
  );
}

function Choice({ label, on, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: on }} style={[styles.chip, on && styles.chipOn]}>
      <Text style={[styles.chipText, on && { color: colors.ink }]}>{on ? '✓ ' : ''}{label}</Text>
    </Pressable>
  );
}

function Results({ runs }) {
  const worst = Math.max(...KEYS.map((k) => runs[k].peak_queue_max));
  return (
    <Card title="Measured in this run">
      {KEYS.map((k) => (
        <View key={k} style={styles.result}>
          <Text style={[ui.body, styles.resultName]}>{LABELS[k]}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${(100 * runs[k].peak_queue_max) / worst}%`, backgroundColor: k === 'planner' ? colors.hivis : colors.muted }]} />
          </View>
          <Text style={[ui.body, styles.resultValue]}>{`${runs[k].peak_queue_max} in the longest queue`}</Text>
          <Text style={[ui.body, styles.resultValue]}>{`all ${runs[k].people} out after ${mmss(runs[k].clear_seconds)}`}</Text>
        </View>
      ))}
      <Text style={[ui.muted, { marginTop: space.sm }]}>
        Longest queue = most simulated people waiting at any one exit at once. Results come from this simplified model only.
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', gap: space.lg, alignItems: 'flex-start' },
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.md, marginBottom: space.lg },
  group: { flexDirection: 'row', flexWrap: 'wrap', maxWidth: '100%', alignItems: 'center', gap: space.sm },
  facts: { flexDirection: 'row', gap: space.md, marginBottom: space.md },
  factValue: { color: colors.ink, fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] },
  chip: { minHeight: 44, paddingHorizontal: space.md, justifyContent: 'center', borderRadius: 22, borderWidth: 1, borderColor: colors.line },
  chipOn: { borderColor: colors.hivis, backgroundColor: colors.raised },
  chipText: { color: colors.muted, fontWeight: '600' },
  result: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.md, rowGap: space.xs, borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: space.md },
  resultName: { width: 200, fontWeight: '700' },
  resultValue: { minWidth: 190, fontVariant: ['tabular-nums'] },
  track: { flexGrow: 1, flexBasis: 160, height: 10, borderRadius: 5, backgroundColor: colors.raised, overflow: 'hidden' },
  fill: { height: 10, borderRadius: 5 },
});
