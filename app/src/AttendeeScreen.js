import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, Vibration, View } from 'react-native';
import { api, toGps, useLive } from './api';
import InstructionCard from './InstructionCard';
import { colors, space } from './theme';
import { Button, Card, Field, Loading, Notice, styles as ui } from './ui';
import VenueMap from './VenueMap';

// The one attendee screen: redeem a ticket, then see your sector, your instruction and messages.
export default function AttendeeScreen({ session, onSignOut }) {
  const { token } = session;
  const [events, setEvents] = useState(null);
  const [eventId, setEventId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [status, setStatus] = useState(null); // {ticket, instruction, messages, location_consent, savedAt}
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);

  const fail = useCallback((e) => {
    if (e.status === 401) return onSignOut();
    if (e.offline) setOffline(true);
    setError(e.message);
  }, [onSignOut]);

  useEffect(() => {
    // Remember the last event so the app can show its cached instruction while offline.
    AsyncStorage.getItem('lastEvent').then((id) => id && setEventId((cur) => cur ?? Number(id)));
    api('/events', { token })
      .then((list) => { setEvents(list); if (list.length === 1) setEventId(list[0].id); })
      .catch(fail);
  }, [token, fail]);
  useEffect(() => { if (eventId) AsyncStorage.setItem('lastEvent', String(eventId)); }, [eventId]);

  // Keep the last known status on the device so the last instruction survives going offline.
  const saveStatus = useCallback((next) => {
    setStatus(next);
    AsyncStorage.setItem(`status:${next.event?.id ?? eventId}`, JSON.stringify(next));
  }, [eventId]);

  const refresh = useCallback(async () => {
    try {
      const s = await api(`/events/${eventId}/me`, { token });
      saveStatus({ ...s, savedAt: Date.now() });
      setOffline(false);
      setError('');
    } catch (e) {
      fail(e);
    }
  }, [eventId, token, saveStatus, fail]);

  useEffect(() => {
    if (!eventId) return;
    AsyncStorage.getItem(`status:${eventId}`).then((cached) => cached && setStatus((s) => s || JSON.parse(cached)));
    AsyncStorage.getItem(`venue:${eventId}`).then((cached) => cached && setVenue((v) => v || JSON.parse(cached)));
    api(`/events/${eventId}`, { token })
      .then((v) => { setVenue(v); AsyncStorage.setItem(`venue:${eventId}`, JSON.stringify(v)); })
      .catch(fail);
    refresh();
  }, [eventId, token, refresh, fail]);

  const statusRef = useRef(status);
  statusRef.current = status;
  const connected = useLive(status?.ticket ? eventId : null, token, (msg) => {
    const s = statusRef.current;
    if (msg.type === 'instruction') saveStatus({ ...s, instruction: msg.instruction, savedAt: Date.now() });
    if (msg.type === 'message') saveStatus({ ...s, messages: [msg.message, ...(s.messages || [])], savedAt: Date.now() });
  });
  const wasConnected = useRef(false);
  useEffect(() => {
    if (connected) { wasConnected.current = true; setOffline(false); refresh(); }
    else if (wasConnected.current) setOffline(true);
  }, [connected, refresh]);

  if (!events && !error && !eventId) return <Loading label="Loading your events" />;

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} accessibilityRole="header">{status?.event?.name || 'Your events'}</Text>
          <Text style={ui.muted}>{venue?.venue_name || session.user.email}</Text>
        </View>
        <Button label="Log out" kind="quiet" onPress={onSignOut} />
      </View>

      {offline && <Notice tone="warn">You are offline. Showing the last instruction this phone received. Reconnecting…</Notice>}
      {error && !offline ? <Notice tone="error">{error}</Notice> : null}

      {!eventId && events && (
        <Card title="Choose your event">
          {events.length === 0 && <Text style={ui.muted}>There are no upcoming events.</Text>}
          {events.map((e) => (
            <Pressable key={e.id} onPress={() => setEventId(e.id)} style={styles.eventRow} accessibilityRole="button">
              <Text style={ui.body}>{e.name}</Text>
              <Text style={ui.muted}>{e.venue_name}</Text>
            </Pressable>
          ))}
        </Card>
      )}

      {eventId && !status && !error ? <Loading label="Loading your ticket" /> : null}
      {status && !status.ticket && <RedeemCard eventId={eventId} token={token} onRedeemed={(s) => saveStatus({ ...s, savedAt: Date.now() })} />}
      {status?.ticket && venue && (
        <TicketView venue={venue} status={status} token={token} offline={offline} onChange={saveStatus} onError={fail} />
      )}
    </ScrollView>
  );
}

function RedeemCard({ eventId, token, onRedeemed }) {
  const [code, setCode] = useState('');
  const [consent, setConsent] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const redeem = async () => {
    setBusy(true);
    setError('');
    try {
      onRedeemed(await api(`/events/${eventId}/redeem`, { method: 'POST', token, body: { code: code.trim(), location_consent: consent } }));
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Card title="Check in with your ticket">
      <Text style={[ui.body, { marginBottom: space.md }]}>
        Enter the code on your ticket. It links the ticket to your account and tells you which sector you are in. Each ticket can be used once.
      </Text>
      <Field label="Ticket code" value={code} onChangeText={setCode} autoCapitalize="characters" placeholder="e.g. DEMO-N1-001" />
      <View style={styles.consent}>
        <Switch value={consent} onValueChange={setConsent} accessibilityLabel="Share my location during the event"
          trackColor={{ true: colors.hivis }} thumbColor={colors.ink} activeThumbColor={colors.ink} />
        <Text style={[ui.body, { flex: 1 }]}>
          Share my location during the event. Only your position inside the venue is kept, for 10 minutes at most, and it is deleted when the event ends. You can turn this off at any time.
        </Text>
      </View>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Button label="Redeem ticket" onPress={redeem} busy={busy} disabled={!code.trim()} />
    </Card>
  );
}

function TicketView({ venue, status, token, offline, onChange, onError }) {
  const [sharing, setSharing] = useState(false);
  const [demoTap, setDemoTap] = useState(false);
  const [here, setHere] = useState(null); // last server answer about my position
  const lastAlert = useRef(null);
  const sector = status.ticket.sector;
  const live = status.event.live;

  const send = useCallback(async (coords) => {
    try {
      const r = await api(`/events/${venue.id}/location`, { method: 'POST', token, body: coords });
      setHere(r);
      if (r.alert && r.alert !== lastAlert.current) Vibration.vibrate(400);
      lastAlert.current = r.alert;
    } catch (e) {
      onError(e);
    }
  }, [venue.id, token, onError]);

  // Real GPS, only while sharing is on, the person consented and the event is live.
  useEffect(() => {
    if (!sharing || demoTap || !status.location_consent || !live) return undefined;
    let sub;
    let cancelled = false;
    (async () => {
      const { status: perm } = await Location.requestForegroundPermissionsAsync();
      if (perm !== 'granted' || cancelled) {
        setSharing(false);
        onError(new Error('Location permission was not given, so your position is not shared.'));
        return;
      }
      sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 10000, distanceInterval: 5 },
        (p) => send({ lat: p.coords.latitude, lng: p.coords.longitude }));
      if (cancelled) sub.remove();
    })();
    return () => { cancelled = true; sub?.remove(); };
  }, [sharing, demoTap, status.location_consent, live, send, onError]);

  const setConsent = async (value) => {
    try {
      await api(`/events/${venue.id}/consent`, { method: 'PUT', token, body: { location_consent: value } });
      onChange({ ...status, location_consent: value });
      if (!value) { setSharing(false); setDemoTap(false); setHere(null); }
    } catch (e) {
      onError(e);
    }
  };

  const myExit = status.instruction?.exit;
  return (
    <>
      <InstructionCard instruction={status.instruction} exits={venue.exits} sector={sector} receivedAt={status.savedAt} offline={offline} />
      {here?.alert ? <Notice tone="warn">{here.alert}</Notice> : null}

      <Card title={`Sector ${sector} · seat ${status.ticket.seat}`}>
        <VenueMap
          venue={venue}
          highlight={sector}
          me={here?.inside_venue ? { x: here.x, y: here.y } : null}
          targetExit={myExit}
          onPressVenue={demoTap ? (x, y) => send(toGps(venue.origin, x, y)) : undefined}
          label={`Venue map. Your sector ${sector} is outlined${myExit ? `, your exit ${myExit} is circled` : ''}.`}
        />
        <Text style={[ui.muted, { marginTop: space.sm }]}>
          {myExit ? `Your exit: ${venue.exits.find((e) => e.id === myExit)?.name}. ` : ''}
          {here && !here.inside_venue ? 'You are not at the venue, so no position is stored.' : ''}
        </Text>
      </Card>

      <Card title="Location">
        <Row label="I agree to share my location during this event" value={status.location_consent} onChange={setConsent} />
        {status.location_consent && !live && <Text style={ui.muted}>Location is only used while the event is on.</Text>}
        {status.location_consent && live && (
          <>
            <Row label="Share my GPS position now" value={sharing && !demoTap} onChange={(v) => { setSharing(v); if (v) setDemoTap(false); }} />
            <Row label="Demo: tap the map to set where I am (simulated position)" value={demoTap} onChange={(v) => { setDemoTap(v); if (v) setSharing(false); }} />
          </>
        )}
      </Card>

      <Card title="Messages from the organisers">
        {(status.messages || []).length === 0 && <Text style={ui.muted}>No messages yet.</Text>}
        {(status.messages || []).map((m) => (
          <View key={m.id} style={styles.message}>
            <Text style={ui.body}>{m.body}</Text>
            <Text style={ui.muted}>{new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{m.sector ? ` · sector ${m.sector}` : ' · everyone'}</Text>
          </View>
        ))}
      </Card>
    </>
  );
}

function Row({ label, value, onChange }) {
  return (
    <View style={styles.consent}>
      <Switch value={!!value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: colors.hivis }} thumbColor={colors.ink} activeThumbColor={colors.ink} />
      <Text style={[ui.body, { flex: 1 }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.lg, width: '100%', maxWidth: 640, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.lg },
  title: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  eventRow: { paddingVertical: space.md, borderTopWidth: 1, borderTopColor: colors.line, minHeight: 44 },
  consent: { flexDirection: 'row', gap: space.md, alignItems: 'center', marginBottom: space.md },
  message: { paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.line },
});
