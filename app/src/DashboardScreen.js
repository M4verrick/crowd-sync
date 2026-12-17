import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { api, useLive } from './api';
import SimulationPanel from './SimulationPanel';
import { colors, space } from './theme';
import { Button, Card, ConfirmDialog, Field, Loading, Notice, styles as ui } from './ui';
import VenueMap from './VenueMap';

// Organiser dashboard: live occupancy, dispersal controls, exits and messages.
// Every action that reaches attendees opens a confirmation dialog first.
export default function DashboardScreen({ session, onSignOut }) {
  const { token } = session;
  const wide = useWindowDimensions().width >= 960;
  const [eventId, setEventId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [occ, setOcc] = useState(null);
  const [active, setActive] = useState(null); // {plan, current_wave} while a dispersal runs
  const [tab, setTab] = useState('live');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null); // {title, body, label, run}
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e) => (e.status === 401 ? onSignOut() : setError(e.message)), [onSignOut]);

  // First load (and "Try again"): find the organiser's event, then its layout and occupancy.
  const load = useCallback(async () => {
    try {
      const list = await api('/events', { token });
      const id = list[0]?.id ?? 0;
      setEventId(id);
      if (id) {
        const [v, o] = await Promise.all([api(`/events/${id}`, { token }), api(`/events/${id}/occupancy`, { token })]);
        setVenue(v);
        setActive(v.plan ? { plan: v.plan, current_wave: v.current_wave } : null);
        setOcc(o);
      }
      setError('');
    } catch (e) {
      fail(e);
    }
  }, [token, fail]);
  useEffect(() => { load(); }, [load]);

  const loadVenue = useCallback(() => api(`/events/${eventId}`, { token }).then((v) => {
    setVenue(v);
    setActive(v.plan ? { plan: v.plan, current_wave: v.current_wave } : null);
  }).catch(fail), [eventId, token, fail]);
  const loadOcc = useCallback(() => api(`/events/${eventId}/occupancy`, { token }).then(setOcc).catch(fail), [eventId, token, fail]);

  const pending = useRef(null);
  const connected = useLive(eventId, token, (msg) => {
    if (msg.type === 'occupancy_changed' && !pending.current) {
      pending.current = setTimeout(() => { pending.current = null; loadOcc(); }, 1000); // at most once a second
    }
    if (msg.type === 'dispersal') setActive(msg.plan ? { plan: msg.plan, current_wave: msg.current_wave } : null);
  });

  useEffect(() => { if (connected && venue) { loadVenue(); loadOcc(); } }, [connected]); // refresh after a reconnect

  const ask = (title, body, label, run) => setConfirm({ title, body, label, run });
  const runConfirmed = async () => {
    setBusy(true);
    try {
      await confirm.run();
      setError('');
    } catch (e) {
      fail(e);
    }
    setBusy(false);
    setConfirm(null);
  };

  if (eventId === 0) return <Notice>You have no events yet.</Notice>;
  if (!venue || !occ) {
    if (!error) return <Loading label="Loading dashboard" />;
    return (
      <View style={styles.page}>
        <Notice tone="error">{error}</Notice>
        <View style={{ maxWidth: 220 }}><Button label="Try again" onPress={load} /></View>
      </View>
    );
  }

  const counts = Object.fromEntries(occ.sectors.map((s) => [s.id, s.estimate]));
  const total = occ.sectors.reduce((n, s) => n + s.estimate, 0);

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} accessibilityRole="header">{venue.name}</Text>
          <Text style={ui.muted}>
            {venue.venue_name} · organiser view · {connected ? 'live updates on' : 'reconnecting…'}
          </Text>
        </View>
        <Button label="Log out" kind="quiet" onPress={onSignOut} />
      </View>

      <View style={styles.tabs} accessibilityRole="tablist">
        {[['live', 'Live event'], ['sim', 'Simulation (simulated data)']].map(([key, text]) => (
          <Pressable key={key} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}
            style={[styles.tab, tab === key && styles.tabOn]}>
            <Text style={[styles.tabText, tab === key && styles.tabTextOn]}>{text}</Text>
          </Pressable>
        ))}
      </View>

      {error ? <Notice tone="error">{error}</Notice> : null}

      {tab === 'sim' ? (
        <SimulationPanel venue={venue} token={token} wide={wide} />
      ) : (
        <View style={wide ? styles.columns : null}>
          <View style={wide ? { flex: 1.25 } : null}>
            <Card title={`Occupancy · about ${total} people`}>
              <VenueMap venue={venue} counts={counts} label={`Venue map with estimated people per sector. ${occ.sectors.map((s) => `${s.id}: ${s.estimate} of ${s.capacity}`).join(', ')}.`} />
              <Text style={[ui.muted, { marginTop: space.sm }]}>
                {`Estimated people / capacity; brighter means fuller. ${occ.sectors.reduce((n, s) => n + s.located, 0)} located by the app, the rest counted from redeemed tickets.`}
                {occ.outside_sectors ? ` ${occ.outside_sectors} located in walkways, outside any sector.` : ''}
              </Text>
              <OccupancyTable rows={occ.sectors} />
            </Card>
          </View>
          <View style={wide ? { flex: 1 } : null}>
            <DispersalCard eventId={eventId} token={token} active={active} venue={venue} total={total} ask={ask} onError={fail}
              onResult={(r) => setActive(r.plan ? r : null)} />
            <ExitsCard venue={venue} active={active} ask={ask} token={token} onChanged={loadVenue} />
            <MessageCard venue={venue} token={token} ask={ask} />
          </View>
        </View>
      )}

      {confirm && (
        <ConfirmDialog open title={confirm.title} body={confirm.body} confirmLabel={confirm.label}
          busy={busy} onConfirm={runConfirmed} onCancel={() => setConfirm(null)} />
      )}
    </ScrollView>
  );
}

function level(pct) {
  if (pct >= 90) return 'FULL';
  if (pct >= 75) return 'HIGH';
  return 'OK';
}

function OccupancyTable({ rows }) {
  const fullest = [...rows].sort((a, b) => b.estimate / (b.capacity || 1) - a.estimate / (a.capacity || 1));
  return (
    <View style={{ marginTop: space.md }} accessibilityRole="table" accessibilityLabel="Sectors, fullest first">
      {fullest.map((r) => {
        const pct = r.capacity ? Math.round((r.estimate / r.capacity) * 100) : 0;
        const tone = pct >= 90 ? colors.danger : pct >= 75 ? colors.wait : colors.calm;
        return (
          <View key={r.id} style={[styles.tr, { alignItems: 'center' }]}>
            <Text style={[styles.td, styles.sector]}>{r.id}</Text>
            <View style={styles.track}><View style={[styles.fill, { width: `${Math.min(pct, 100)}%`, backgroundColor: tone }]} /></View>
            <Text style={[styles.td, styles.count]}>{`${r.estimate} / ${r.capacity}`}</Text>
            <Text style={[styles.td, styles.level, pct >= 75 && { color: tone, fontWeight: '700' }]}>{`${level(pct)} ${pct}%`}</Text>
          </View>
        );
      })}
    </View>
  );
}

export function PlanView({ plan, venue, currentWave }) {
  const exitName = (id) => venue.exits.find((e) => e.id === id)?.name || id;
  return (
    <View>
      {plan.notes.map((n) => <Notice key={n} tone="warn">{n}</Notice>)}
      {plan.unplaced.map((u) => <Notice key={u.sector} tone="error">{`Sector ${u.sector}: ${u.reason}. It will be told to wait for staff.`}</Notice>)}
      {plan.waves.map((w) => {
        const state = currentWave == null ? '' : w.wave <= currentWave ? ' · RELEASED' : ' · waiting';
        return (
          <View key={w.wave} style={styles.wave}>
            <Text style={styles.waveTitle}>{`Wave ${w.wave} · ${w.start_minute === 0 ? 'starts first' : `+${w.start_minute} min`}${state}`}</Text>
            {w.assignments.map((a) => (
              <Text key={a.sector} style={ui.body}>{`${a.sector} → ${exitName(a.exit)} · ${a.people} people`}</Text>
            ))}
            <Text style={ui.muted}>
              {Object.entries(w.exit_load).map(([x, n]) => {
                const e = venue.exits.find((v) => v.id === x);
                return `${x}: ${n}/${e.flow_per_min * plan.wave_minutes}`;
              }).join(' · ')}
            </Text>
          </View>
        );
      })}
      <Text style={ui.muted}>{`${plan.waves.length} wave(s) of ${plan.wave_minutes} min. Exit numbers are people / what the exit can pass in one wave.`}</Text>
    </View>
  );
}

function DispersalCard({ eventId, token, active, venue, total, ask, onError, onResult }) {
  const [minutes, setMinutes] = useState('5');
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const base = `/events/${eventId}`;
  const send = async (path, body) => onResult(await api(`${base}${path}`, { method: 'POST', token, body: { confirm: true, ...body } }));
  const wave = Number(minutes);
  const validMinutes = Number.isInteger(wave) && wave >= 1 && wave <= 60;

  const loadPreview = async () => {
    setLoading(true);
    try { setPreview(await api(`${base}/plan?wave_minutes=${wave}`, { token })); } catch (e) { onError(e); }
    setLoading(false);
  };

  if (active) {
    const { plan, current_wave: current } = active;
    const last = current >= plan.waves.length;
    return (
      <Card title={`Dispersal running · wave ${current} of ${plan.waves.length}`} style={{ borderColor: colors.hivis }}>
        <PlanView plan={plan} venue={venue} currentWave={current} />
        <View style={[ui.row, { marginTop: space.md, flexWrap: 'wrap' }]}>
          {!last && (
            <View style={{ flex: 1, minWidth: 180 }}>
              <Button label={`Release wave ${current + 1}…`} kind="danger" onPress={() => ask(
                `Release wave ${current + 1}?`,
                `Sectors in wave ${current + 1} (${plan.waves[current].assignments.map((a) => a.sector).join(', ')}) will be told to leave now.`,
                'Release wave', () => send('/dispersal/next-wave'))} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 180 }}>
            <Button label="Stop and send all clear…" kind="quiet" onPress={() => ask(
              'Stop the dispersal?', 'Every attendee will see "No instructions" again. Use this only when it is safe.',
              'Stop dispersal', () => send('/dispersal/stop'))} />
          </View>
        </View>
      </Card>
    );
  }

  return (
    <Card title="Dispersal">
      <Text style={[ui.body, { marginBottom: space.md }]}>
        Plan which sectors leave first so that no exit gets more people than it can pass in one wave. Preview first; nothing is sent until you confirm.
      </Text>
      <Field label="Wave length (minutes)" value={minutes} onChangeText={setMinutes} keyboardType="number-pad" />
      {!validMinutes && <Notice tone="error">Wave length must be a whole number from 1 to 60.</Notice>}
      <View style={[ui.row, { flexWrap: 'wrap' }]}>
        <View style={{ flex: 1, minWidth: 160 }}><Button label="Preview plan" kind="quiet" onPress={loadPreview} busy={loading} disabled={!validMinutes} /></View>
        <View style={{ flex: 1, minWidth: 160 }}>
          <Button label="Start dispersal…" kind="danger" disabled={!validMinutes} onPress={() => ask(
            'Send evacuation instructions?',
            `About ${total} people in ${venue.sectors.length} sectors will get instructions now. Wave 1 sectors are told to leave through their exit; the rest are told to stay until their wave. The plan uses current occupancy, so it may differ slightly from the preview.`,
            'Send instructions', () => send('/dispersal', { wave_minutes: wave }))} />
        </View>
      </View>
      {preview && <View style={{ marginTop: space.lg }}><Text style={styles.sub}>Preview (not sent)</Text><PlanView plan={preview} venue={venue} /></View>}
    </Card>
  );
}

function ExitsCard({ venue, active, ask, token, onChanged }) {
  return (
    <Card title="Exits">
      {venue.exits.map((e) => (
        <View key={e.id} style={[styles.tr, { alignItems: 'center' }]}>
          <View style={{ flex: 1 }}>
            <Text style={ui.body}>{`${e.name} · ${e.flow_per_min}/min`}</Text>
            <Text style={[ui.muted, { fontWeight: '700', color: e.open ? colors.ink : colors.danger }]}>{e.open ? '● OPEN' : '✕ CLOSED'}</Text>
          </View>
          <Button label={e.open ? 'Close…' : 'Open…'} kind="quiet" onPress={() => ask(
            `${e.open ? 'Close' : 'Open'} ${e.name}?`,
            active ? 'A dispersal is running: the plan will be recalculated and new instructions sent to every sector straight away.'
              : 'No dispersal is running, so no one is messaged. Future plans will use this setting.',
            e.open ? 'Close exit' : 'Open exit',
            async () => { await api(`/events/${venue.id}/exits/${e.id}`, { method: 'PUT', token, body: { open: !e.open, confirm: true } }); await onChanged(); })} />
        </View>
      ))}
    </Card>
  );
}

function MessageCard({ venue, token, ask }) {
  const [body, setBody] = useState('');
  const [sector, setSector] = useState(null);
  const [sent, setSent] = useState('');
  return (
    <Card title="Message attendees">
      <Text style={ui.label}>Send to</Text>
      <View style={[ui.row, { flexWrap: 'wrap', marginBottom: space.md, gap: space.sm }]}>
        {[null, ...venue.sectors.map((s) => s.id)].map((id) => (
          <Pressable key={id ?? 'all'} onPress={() => setSector(id)} accessibilityRole="radio" accessibilityState={{ checked: sector === id }}
            style={[styles.chip, sector === id && styles.chipOn]}>
            <Text style={[styles.chipText, sector === id && { color: colors.ink }]}>{sector === id ? '✓ ' : ''}{id ?? 'Everyone'}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={ui.label}>Message</Text>
      <TextInput value={body} onChangeText={setBody} multiline maxLength={500} accessibilityLabel="Message"
        placeholder="e.g. Gate C is busy, please use Gate D." placeholderTextColor={colors.muted} style={[ui.input, { minHeight: 90, paddingTop: space.md, textAlignVertical: 'top' }]} />
      {sent ? <Text style={[ui.muted, { marginTop: space.sm }]}>{sent}</Text> : null}
      <View style={{ marginTop: space.md }}>
        <Button label="Send message…" disabled={!body.trim()} onPress={() => ask(
          `Send to ${sector ? `sector ${sector}` : 'everyone'}?`, `"${body.trim()}"`, 'Send message',
          async () => {
            await api(`/events/${venue.id}/messages`, { method: 'POST', token, body: { body, sector, confirm: true } });
            setSent(`Sent to ${sector ? `sector ${sector}` : 'everyone'} at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
            setBody('');
          })} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.lg, width: '100%', maxWidth: 1280, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.lg },
  title: { color: colors.ink, fontSize: 24, fontWeight: '800' },
  columns: { flexDirection: 'row', gap: space.lg, alignItems: 'flex-start' },
  tabs: { flexDirection: 'row', gap: space.sm, marginBottom: space.lg, flexWrap: 'wrap' },
  tab: { minHeight: 44, paddingHorizontal: space.lg, justifyContent: 'center', borderRadius: 22, borderWidth: 1, borderColor: colors.line },
  tabOn: { borderColor: colors.hivis, backgroundColor: colors.panel },
  tabText: { color: colors.muted, fontWeight: '600', fontSize: 15 },
  tabTextOn: { color: colors.ink },
  tr: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: space.sm, gap: space.sm },
  sector: { width: 34, fontWeight: '800' },
  track: { flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.raised, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
  count: { width: 76, textAlign: 'right', fontVariant: ['tabular-nums'] },
  level: { width: 88, textAlign: 'right', fontVariant: ['tabular-nums'], color: colors.muted },
  td: { color: colors.ink, fontSize: 14 },
  wave: { borderLeftWidth: 3, borderLeftColor: colors.hivis, paddingLeft: space.md, marginBottom: space.md },
  waveTitle: { color: colors.ink, fontWeight: '800', fontSize: 15, marginBottom: space.xs },
  sub: { color: colors.muted, fontWeight: '700', textTransform: 'uppercase', fontSize: 12, marginBottom: space.sm },
  chip: { minHeight: 40, paddingHorizontal: space.md, justifyContent: 'center', borderRadius: 20, borderWidth: 1, borderColor: colors.line },
  chipOn: { borderColor: colors.hivis, backgroundColor: colors.raised },
  chipText: { color: colors.muted, fontWeight: '600' },
});
