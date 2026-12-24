// Two tools get the same signals:
// - TelemetryDeck: simple counts.
// - PostHog: who came, from where (first and current source), and what each visitor did.
// Sends a pageview on load and exposes window.tdSignal for custom signals
// (used by the Copy Skill buttons).
// Every signal carries `channel`: where this visit came from (see visitChannel).
const APP_ID = 'D058535D-9CE8-4B56-909C-92C02B4841AE'; // TelemetryDeck App ID
const TELEMETRYDECK_SDK = 'https://cdn.jsdelivr.net/npm/@telemetrydeck/sdk/+esm';

// PostHog project key, public by design. Empty turns PostHog off.
const POSTHOG_KEY = 'phc_yfDZLRByEPXCKyBXCbAeUgkQSYMP6cVesuoUdJNVkJk3';
const POSTHOG_HOST = 'https://us.i.posthog.com'; // EU project: https://eu.i.posthog.com
const POSTHOG_SDK = 'https://cdn.jsdelivr.net/npm/posthog-js@1.467.12/dist/module.js';

// Share links (/mock-it/) redirect here, which hides the site the visitor came from.
// Those pages save it first; put it back so both tools see the real source.
try {
  const cameFrom = sessionStorage.getItem('came-from');
  if (cameFrom) {
    sessionStorage.removeItem('came-from');
    Object.defineProperty(document, 'referrer', { value: cameFrom, configurable: true });
  }
} catch {}

// Where the visit came from, in order of trust:
// 1. a tag on the shared link (?utm_source=linkedin or ?ref=linkedin),
// 2. the referring site, reduced to a short name,
// 3. "direct" (typed, bookmarked, or the app hid the referrer).
// Kept for the whole visit so a signup after a click still credits the source.
const KNOWN = [
  [/(^|\.)(linkedin\.com|lnkd\.in)$|^com\.linkedin\./, 'linkedin'],
  [/(^|\.)substack\.com$/, 'substack'],
  [/(^|\.)(x\.com|twitter\.com|t\.co)$/, 'x'],
  [/(^|\.)google\./, 'google'],
  [/(^|\.)github\.com$/, 'github'],
];

function visitChannel() {
  try {
    const saved = sessionStorage.getItem('td-channel');
    if (saved) return saved;
  } catch {}

  const params = new URLSearchParams(location.search);
  let channel = (params.get('utm_source') || params.get('ref') || '').trim().toLowerCase();

  if (!channel && document.referrer) {
    try {
      const host = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (host && host !== location.hostname) {
        channel = KNOWN.find(([re]) => re.test(host))?.[1] || host;
      }
    } catch {}
  }

  channel = (channel || 'direct').slice(0, 60);
  try { sessionStorage.setItem('td-channel', channel); } catch {}
  return channel;
}

// Opt-out, linked from the privacy page. Kanza uses it too, once per browser:
//   aidesignworkflows.com/?count-me=no   stop counting this browser
//   aidesignworkflows.com/?count-me=yes  count it again
// Then the tag leaves the address bar, so a copied link can't opt others out.
function applyCountMe() {
  const params = new URLSearchParams(location.search);
  const choice = params.get('count-me');
  if (choice !== 'no' && choice !== 'yes') return;

  params.delete('count-me');
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);

  try {
    if (choice === 'no') localStorage.setItem('td-off', '1');
    else localStorage.removeItem('td-off');
  } catch {
    window.showToast?.('Not saved', 'This browser is blocking storage, so the setting won’t stick.');
    return;
  }
  if (choice === 'no') window.showToast?.('Not counting you', 'Visits and clicks in this browser are no longer counted.');
  else window.showToast?.('Counting you again', 'Visits and clicks in this browser are counted from now on.');
}

function isOptedOut() {
  try { return localStorage.getItem('td-off') === '1'; } catch { return false; }
}

applyCountMe();

// Only the live site counts, never localhost or other previews.
const isLive = /^(www\.)?aidesignworkflows\.com$/.test(location.hostname);
const channel = visitChannel();
const counting = isLive && !isOptedOut();

function telemetryDeckUser() {
  let user = null;
  try {
    user = localStorage.getItem('td-user');
    if (!user) {
      user = crypto.randomUUID();
      localStorage.setItem('td-user', user);
    }
  } catch {
    user = crypto.randomUUID();
  }
  return user;
}

// Each tool loads on its own, so if one is blocked the other and the page still work.
const telemetryDeckReady = APP_ID && counting ? import(TELEMETRYDECK_SDK).then(({ default: TelemetryDeck }) => {
  const td = new TelemetryDeck({ appID: APP_ID, clientUser: telemetryDeckUser() });
  td.signal('pageview', { path: location.pathname, channel }).catch(() => {});
  return td;
}).catch(() => null) : null;

const posthogReady = POSTHOG_KEY && counting ? import(POSTHOG_SDK).then(({ default: posthog }) => {
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST,
    defaults: '2026-08-30',
    person_profiles: 'always', // keeps each visitor's first source, even without a login
    persistence: 'localStorage', // no cookies
    disable_session_recording: true, // the privacy page promises no recordings
    before_send: (event) => {
      if (event) {
        event.properties.channel = channel;
        event.$set_once = { ...event.$set_once, first_channel: channel };
      }
      return event;
    },
  });
  return posthog;
}).catch(() => null) : null;

// The different skills this browser has copied, so PostHog can list visitors who took several.
function rememberCopied(skill) {
  let copied = [];
  try { copied = JSON.parse(localStorage.getItem('skills-copied')) || []; } catch {}
  if (!copied.includes(skill)) copied.push(skill);
  try { localStorage.setItem('skills-copied', JSON.stringify(copied)); } catch {}
  return { skills_copied: copied, skills_copied_count: copied.length };
}

window.tdSignal = (type, payload) => {
  telemetryDeckReady?.then((td) => td?.signal(type, { ...payload, channel })).catch(() => {});
  if (posthogReady) {
    const props = { ...payload };
    if (type === 'copySkill') props.$set = rememberCopied(payload.skill);
    posthogReady.then((posthog) => posthog?.capture(type, props));
  }
};
