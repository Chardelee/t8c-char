// netlify/functions/stripe-kit-retry.js
// Retries failed Stripe→Kit syncs recorded by stripe-kit-webhook.
//  - Runs hourly (schedule in netlify.toml)
//  - Or on demand: POST with header  Authorization: Bearer <STRIPE_KIT_RETRY_TOKEN>
//    body {"event_id":"evt_..."} to retry one, or {} to retry all.
// Safe to re-run: every sync reconciles current Stripe state, so it is idempotent.

var sync = require('../lib/membership-sync');
var hook = require('./stripe-kit-webhook');

var MAX_ATTEMPTS = 10;

function json(status, obj) { return { statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) }; }

async function run(event, deps) {
  deps = deps || {};
  var env = deps.env || process.env;
  var fetchFn = deps.fetch || fetch;
  var cfg = sync.loadConfig(env);
  var scheduled = !event.httpMethod;
  if (!scheduled) {
    var tok = env.STRIPE_KIT_RETRY_TOKEN;
    var auth = (event.headers || {}).authorization || (event.headers || {}).Authorization || '';
    if (!tok || auth !== 'Bearer ' + tok) return json(401, { error: 'Unauthorized' });
    if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  }
  if (sync.missingConfig(cfg).length) return json(503, { error: 'Not configured' });

  var store = deps.store;
  if (store === undefined) {
    var blobs = require('@netlify/blobs');
    blobs.connectLambda(event);
    store = blobs.getStore('stripe-kit-sync');
  }
  var only = null;
  try { only = JSON.parse(event.body || '{}').event_id || null; } catch (e) {}

  var listing = await store.list({ prefix: 'fail/' });
  var out = [];
  for (var i = 0; i < listing.blobs.length; i++) {
    var key = listing.blobs[i].key, id = key.replace('fail/', '');
    if (only && only !== id) continue;
    var rec = await store.get(key, { type: 'json' });
    if (!rec || (rec.attempts >= MAX_ATTEMPTS && !only)) { out.push({ id: id, status: 'gave-up' }); continue; }
    try {
      var fake = { id: id, type: rec.type, data: { object: rec.type.indexOf('invoice.') === 0 ? { customer: rec.customer, subscription: 'x' } : { customer: rec.customer } } };
      var res = await hook._processEvent(fake, cfg, fetchFn, function () {});
      await store.setJSON('done/' + id, { at: new Date().toISOString(), type: rec.type, retried: true });
      await store.delete(key);
      out.push({ id: id, status: 'ok', result: res.action });
    } catch (e) {
      rec.attempts = (rec.attempts || 0) + 1; rec.error = e.message; rec.lastAt = new Date().toISOString();
      await store.setJSON(key, rec);
      out.push({ id: id, status: 'failed', error: e.message });
    }
  }
  return json(200, { retried: out });
}

exports.handler = function (event) { return run(event); };
exports._run = run;
