// netlify/functions/stripe-kit-webhook.js
// Stripe → Kit membership sync for Inner Circle Client subscriptions.
// Endpoint: /.netlify/functions/stripe-kit-webhook
//
// Safe by design:
//  - verifies the Stripe signature on the RAW body (rejects forged/stale calls)
//  - never trusts the event payload's status; re-reads Stripe and reconciles
//  - dedupes by event id; failures return 500 so Stripe retries, and are logged
//    to Netlify Blobs for the scheduled retry function
//  - only touches the 7 Inner Circle status tags; never other tags/fields/consent

var crypto = require('crypto');
var sync = require('../lib/membership-sync');

var TOLERANCE_SECONDS = 300;

var HANDLED = {
  'customer.subscription.created': 1,
  'customer.subscription.updated': 1,
  'customer.subscription.deleted': 1,
  'customer.subscription.trial_will_end': 1,
  'invoice.paid': 1,
  'invoice.payment_failed': 1
};

function verifySignature(rawBody, header, secret, nowSec) {
  if (!header || !secret) return false;
  var parts = String(header).split(',').map(function (p) { return p.trim().split('='); });
  var t = null, sigs = [];
  parts.forEach(function (kv) { if (kv[0] === 't') t = kv[1]; if (kv[0] === 'v1') sigs.push(kv[1]); });
  if (!t || !sigs.length) return false;
  if (Math.abs(nowSec - Number(t)) > TOLERANCE_SECONDS) return false;
  var expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody, 'utf8').digest('hex');
  return sigs.some(function (s) {
    try { return s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)); }
    catch (e) { return false; }
  });
}

// Which Stripe customer does this event concern? (null = not ours / not a subscription invoice)
function customerOf(evt) {
  var o = evt.data && evt.data.object;
  if (!o) return null;
  if (evt.type.indexOf('customer.subscription.') === 0) return o.customer || null;
  if (evt.type.indexOf('invoice.') === 0) {
    var subRef = o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription);
    if (!subRef) return null; // one-time invoice (gift cards etc.)
    return o.customer || null;
  }
  return null;
}

async function emailsFor(customerId, cfg, fetchFn) {
  var c = await sync.stripeGet('/customers/' + encodeURIComponent(customerId), cfg, fetchFn);
  if (!c || c.deleted || !c.email) return null;
  var email = String(c.email).trim().toLowerCase();
  // include every customer record sharing this email (Payment Links can create duplicates)
  var same = await sync.stripeGet('/customers?limit=10&email=' + encodeURIComponent(c.email), cfg, fetchFn);
  var ids = [customerId];
  ((same && same.data) || []).forEach(function (x) { if (ids.indexOf(x.id) === -1) ids.push(x.id); });
  return { email: email, customerIds: ids, name: c.name ? String(c.name).split(' ')[0] : '' };
}

async function processEvent(evt, cfg, fetchFn, log) {
  var customerId = customerOf(evt);
  if (!customerId) return { action: 'skip', reason: 'not-a-subscription-event' };
  var who = await emailsFor(customerId, cfg, fetchFn);
  if (!who) return { action: 'skip', reason: 'no-customer-email' };
  var result = await sync.syncEmail(who.email, who.customerIds, who.name, cfg, fetchFn, log);
  if (evt.type === 'customer.subscription.trial_will_end') result.note = 'trial_will_end: reconciled only (no dedicated tag)';
  return result;
}

function json(status, obj) { return { statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) }; }
function mask(e) { var s = String(e || ''); var i = s.indexOf('@'); return i > 1 ? s[0] + '***' + s.slice(i) : '***'; }

function openStore(event, deps) {
  if (deps && deps.store !== undefined) return deps.store;
  try {
    var blobs = require('@netlify/blobs');
    blobs.connectLambda(event);
    return blobs.getStore('stripe-kit-sync');
  } catch (e) { console.error('blobs unavailable:', e.message); return null; }
}

// deps injectable for tests: { fetch, env, store, now }
async function handler(event, context, deps) {
  deps = deps || {};
  var env = deps.env || process.env;
  var fetchFn = deps.fetch || fetch;
  var cfg = sync.loadConfig(env);
  var log = function (m) { console.log('[stripe-kit] ' + m); };

  if (event.httpMethod === 'GET') {
    // health check: reveals only which settings are present, never values
    var missing = sync.missingConfig(cfg);
    return json(200, { ok: true, endpoint: 'stripe-kit-webhook', ready: missing.length === 0, missing: missing, dryRun: cfg.dryRun });
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  var missingCfg = sync.missingConfig(cfg);
  if (missingCfg.length) { console.error('stripe-kit: missing config: ' + missingCfg.join(', ')); return json(503, { error: 'Not configured' }); }

  var raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  var sigHeader = (event.headers || {})['stripe-signature'] || (event.headers || {})['Stripe-Signature'];
  var nowSec = Math.floor(((deps.now || Date.now)()) / 1000);
  if (!verifySignature(raw, sigHeader, cfg.webhookSecret, nowSec)) {
    console.error('stripe-kit: invalid signature');
    return json(400, { error: 'Invalid signature' });
  }

  var evt;
  try { evt = JSON.parse(raw); } catch (e) { return json(400, { error: 'Bad JSON' }); }
  if (!HANDLED[evt.type]) return json(200, { received: true, ignored: evt.type });

  var store = openStore(event, deps);
  if (store) {
    try {
      if (await store.get('done/' + evt.id)) return json(200, { received: true, duplicate: true });
    } catch (e) { console.error('dedupe read failed (continuing):', e.message); }
  }

  try {
    var result = await processEvent(evt, cfg, fetchFn, log);
    log(evt.type + ' ' + evt.id + ' → ' + JSON.stringify(Object.assign({}, result, { email: mask(result.email) })));
    if (store) {
      try {
        await store.setJSON('done/' + evt.id, { at: new Date().toISOString(), type: evt.type });
        await store.delete('fail/' + evt.id);
      } catch (e) { console.error('dedupe write failed (non-fatal):', e.message); }
    }
    return json(200, { received: true, result: result.action });
  } catch (err) {
    console.error('stripe-kit: sync FAILED for ' + evt.id + ' (' + evt.type + '): ' + err.message);
    if (store) {
      try {
        var prev = (await store.get('fail/' + evt.id, { type: 'json' })) || { attempts: 0 };
        await store.setJSON('fail/' + evt.id, { eventId: evt.id, type: evt.type, customer: customerOf(evt), error: err.message, attempts: prev.attempts + 1, lastAt: new Date().toISOString() });
      } catch (e) { console.error('failure log write failed:', e.message); }
    }
    return json(500, { error: 'Sync failed, will retry' }); // Stripe retries automatically
  }
}

exports.handler = function (event, context) { return handler(event, context); };
exports._handler = handler;
exports._processEvent = processEvent;
exports._verifySignature = verifySignature;
exports._customerOf = customerOf;
