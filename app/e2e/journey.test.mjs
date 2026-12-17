// End-to-end journey against the running stack (docker compose up). Uses installed Google Chrome.
//   cd app && npm run test:e2e
// It resets the demo event's tickets, positions and messages first, so it can be re-run.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WEB = process.env.WEB_URL || 'http://127.0.0.1:8096';
const SHOTS = process.env.SHOTS_DIR || fileURLToPath(new URL('../test-results/', import.meta.url));
const env = Object.fromEntries(readFileSync(`${ROOT}.env`, 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#'))
  .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const compose = (args) => execSync(`docker compose ${args}`, { cwd: ROOT, stdio: 'pipe' }).toString();
const sql = (q) => compose(`exec -T db psql -U crowdsync -d crowdsync -v ON_ERROR_STOP=1 -c "${q}"`);
const run = Date.now();

let browser;
before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  sql(`UPDATE tickets SET redeemed_by = NULL, redeemed_at = NULL, location_consent = FALSE;
       DELETE FROM locations; DELETE FROM messages; UPDATE exits SET is_open = TRUE;
       UPDATE events SET plan = NULL, current_wave = 0;`);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
after(async () => { await browser?.close(); });

async function apiCall(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${WEB}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test('20 simultaneous redemptions of one ticket over HTTP: exactly one succeeds', async () => {
  const tokens = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    apiCall('/auth/signup', { method: 'POST', body: { email: `race${i}-${run}@example.test`, password: 'race-pass-123' } })
      .then((r) => r.body.token)));
  const eventId = (await apiCall('/events', { token: tokens[0] })).body[0].id;
  const results = await Promise.all(tokens.map((token) =>
    apiCall(`/events/${eventId}/redeem`, { method: 'POST', token, body: { code: 'DEMO-S2-001', location_consent: false } })));
  const codes = results.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, ...Array(19).fill(409)]);
});

test('attendee and organiser journey in the web app', async () => {
  const attendee = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const org = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
  try {
    await journey(attendee, org);
  } catch (e) {
    await attendee.screenshot({ path: `${SHOTS}failed-attendee.png`, fullPage: true });
    await org.screenshot({ path: `${SHOTS}failed-organiser.png`, fullPage: true });
    throw e;
  }
});

async function journey(attendee, org) {

  // Attendee signs up and redeems a ticket, agreeing to share location.
  await attendee.goto(WEB);
  await attendee.getByText('PROTOTYPE, not a certified safety system', { exact: false }).waitFor();
  await attendee.screenshot({ path: `${SHOTS}01-auth.png` });
  await attendee.getByRole('tab', { name: 'Sign up' }).click();
  await attendee.getByLabel('Email').fill(`nia-${run}@example.test`);
  await attendee.getByLabel('Password', { exact: true }).fill('nia-pass-1234');
  await attendee.getByLabel('Confirm password').fill('nia-pass-1234');
  await attendee.getByRole('button', { name: 'Create account' }).click();
  await attendee.getByLabel('Ticket code').fill('DEMO-N1-001');
  await attendee.screenshot({ path: `${SHOTS}02-redeem.png` });
  await attendee.getByRole('button', { name: 'Redeem ticket' }).click();
  await attendee.getByText('No instructions').waitFor();
  await attendee.getByText('Sector N1 · seat N1-1').waitFor();

  // Demo position: tap inside N1, then inside S1 (wrong sector) to get the alert.
  await attendee.getByLabel('Demo: tap the map to set where I am (simulated position)').click();
  const map = attendee.getByRole('button', { name: /Venue map/ });
  const tap = async (x, y) => {
    const box = await map.boundingBox(); // re-measure: the alert banner moves the map down
    await attendee.mouse.click(box.x + (x / 160) * box.width, box.y + (y / 110) * box.height);
  };
  await tap(46, 13);
  await attendee.getByText('YOU', { exact: true }).waitFor();
  await tap(46, 97);
  await attendee.getByText('You are outside your sector (N1)', { exact: false }).waitFor();
  await attendee.screenshot({ path: `${SHOTS}03-attendee-out-of-sector.png`, fullPage: true });
  await tap(46, 13);
  await attendee.getByText('You are outside your sector (N1)', { exact: false }).waitFor({ state: 'detached' });

  // Organiser logs in and sees the located attendee.
  await org.goto(WEB);
  await org.getByLabel('Email').fill('organiser@example.test');
  await org.getByLabel('Password', { exact: true }).fill(env.DEMO_ORGANISER_PASSWORD);
  await org.getByRole('button', { name: 'Log in' }).click();
  await org.getByText('Occupancy · about', { exact: false }).waitFor();
  await org.getByText('live updates on').waitFor();
  await org.getByRole('button', { name: 'Preview plan' }).click();
  await org.getByText('Preview (not sent)').waitFor();
  await org.screenshot({ path: `${SHOTS}04-dashboard-preview.png`, fullPage: true });

  // Start dispersal: a confirmation dialog appears first, nothing is sent before it.
  await org.getByRole('button', { name: 'Start dispersal…' }).click();
  await org.getByText('Send evacuation instructions?').waitFor();
  await org.waitForTimeout(300);
  await org.screenshot({ path: `${SHOTS}05-dashboard-confirm.png` });
  assert.equal((await attendee.getByText('No instructions').count()), 1);
  await org.getByRole('button', { name: 'Send instructions' }).click();
  await org.getByText('Dispersal running · wave 1', { exact: false }).waitFor();

  await attendee.getByText('LEAVE NOW').waitFor();
  await attendee.getByText('Walk calmly to Gate A (north-west)', { exact: false }).waitFor();
  await attendee.screenshot({ path: `${SHOTS}06-attendee-leave-now.png`, fullPage: true });

  // Gate A closes: re-plan, attendee is redirected without reloading.
  await org.getByRole('button', { name: 'Close…' }).first().click();
  await org.getByRole('button', { name: 'Close exit' }).click();
  await attendee.getByText('Walk calmly to Main Gate (north)', { exact: false }).waitFor();
  await org.getByText('Re-planned after exit A was closed.').waitFor();

  // Custom message to everyone.
  await org.getByRole('textbox', { name: 'Message' }).fill('Walk, do not run. Staff are at every gate.');
  await org.getByRole('button', { name: 'Send message…' }).click();
  await org.getByRole('button', { name: 'Send message', exact: true }).click();
  await attendee.getByText('Walk, do not run. Staff are at every gate.').waitFor();
  await org.screenshot({ path: `${SHOTS}07-dashboard-running.png`, fullPage: true });

  // The API goes away: the attendee keeps seeing the last instruction, even after reopening the app.
  compose('stop api');
  try {
    await attendee.getByText('You are offline', { exact: false }).waitFor({ timeout: 15000 });
    await attendee.reload();
    await attendee.getByText('LEAVE NOW').waitFor();
    await attendee.getByText('Walk calmly to Main Gate (north)', { exact: false }).waitFor();
    await attendee.getByText('Last instruction received at', { exact: false }).waitFor();
    await attendee.screenshot({ path: `${SHOTS}08-attendee-offline.png`, fullPage: true });
  } finally {
    compose('start api');
  }
  for (let i = 0; i < 60 && (await fetch(`${WEB}/api/health`).catch(() => ({ ok: false }))).ok !== true; i++) {
    await new Promise((r) => setTimeout(r, 500));
  }

  // Simulation tab is labelled as simulated and reports measured numbers.
  await org.reload();
  await org.getByRole('tab', { name: 'Simulation (simulated data)' }).click();
  await org.getByText('Measured in this run').waitFor({ timeout: 30000 });
  await org.getByText('SIMULATION. These dots are simulated attendees', { exact: false }).waitFor();
  await org.waitForTimeout(1500);
  await org.screenshot({ path: `${SHOTS}09-simulation.png`, fullPage: true });

  await org.getByRole('tab', { name: 'Live event' }).click();
  await org.getByRole('button', { name: 'Stop and send all clear…' }).click();
  await org.getByRole('button', { name: 'Stop dispersal' }).click();
  await attendee.getByText('No instructions').waitFor({ timeout: 20000 });
}
