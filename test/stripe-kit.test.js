// Run: node test/stripe-kit.test.js   (no network; Stripe and Kit are mocked)
var crypto = require('crypto');
var hook = require('../netlify/functions/stripe-kit-webhook');
var sync = require('../netlify/lib/membership-sync');
var retry = require('../netlify/functions/stripe-kit-retry');

var TAGS = { FREE: '101', TRIAL: '102', PAID: '103', ANNUAL: '104', MONTHLY: '105', PAYMENT_ISSUE: '106', LAPSED: '107', OTHER: '999' };
var SECRET = 'whsec_test';
var ENV = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: SECRET, KIT_V4_API_KEY: 'kit_test',
  IC_PRICE_ID_ANNUAL: 'price_annual', IC_PRICE_ID_MONTHLY: 'price_monthly',
  KIT_TAG_ID_FREE: '101', KIT_TAG_ID_TRIAL: '102', KIT_TAG_ID_PAID: '103', KIT_TAG_ID_ANNUAL: '104',
  KIT_TAG_ID_MONTHLY: '105', KIT_TAG_ID_PAYMENT_ISSUE: '106', KIT_TAG_ID_LAPSED: '107' };

function world() {
  var w = { customers: {}, subs: [], invoices: [], kit: {}, kitCalls: [], failKit: false, nextId: 1 };
  w.fetch = async function (url, o) {
    o = o || {}; var u = new URL(url); var p = u.pathname; var q = u.searchParams;
    function res(status, body) { return { ok: status < 400, status: status, text: async function () { return body === undefined ? '' : JSON.stringify(body); }, json: async function () { return body; } }; }
    if (u.host === 'api.stripe.com') {
      var m;
      if ((m = p.match(/^\/v1\/customers\/(.+)$/))) return res(200, w.customers[m[1]] || { deleted: true });
      if (p === '/v1/customers') return res(200, { data: Object.values(w.customers).filter(function (c) { return c.email === q.get('email'); }) });
      if (p === '/v1/subscriptions') return res(200, { data: w.subs.filter(function (s) { return s.customer === q.get('customer'); }) });
      if (p === '/v1/invoices') return res(200, { data: w.invoices.filter(function (i) { return i.subscription === q.get('subscription') && i.status === 'paid'; }) });
    }
    if (u.host === 'api.kit.com') {
      if (o.headers['X-Kit-Api-Key'] !== 'kit_test') return res(401, {});
      w.kitCalls.push((o.method || 'GET') + ' ' + p + u.search);
      if (w.failKit && (o.method === 'POST' || o.method === 'DELETE')) return res(500, {});
      var em, tm;
      if (p === '/v4/subscribers' && (!o.method || o.method === 'GET')) {
        em = q.get('email_address'); var s = w.kit[em];
        return res(200, { subscribers: s ? [{ id: s.id, email_address: em, state: s.state, tags: s.tags.map(function (t) { return { id: Number(t) }; }) }] : [] });
      }
      if (p === '/v4/subscribers' && o.method === 'POST') {
        var b = JSON.parse(o.body); if (w.kit[b.email_address]) return res(200, { subscriber: { id: w.kit[b.email_address].id, state: w.kit[b.email_address].state } });
        w.kit[b.email_address] = { id: w.nextId++, state: 'active', tags: [], first: b.first_name }; return res(201, { subscriber: { id: w.kit[b.email_address].id, state: 'active' } });
      }
      if ((tm = p.match(/^\/v4\/tags\/(\d+)\/subscribers$/))) {
        if (o.method === 'POST') { em = JSON.parse(o.body).email_address; var sub = w.kit[em]; if (!sub) return res(404, {}); var had = sub.tags.indexOf(tm[1]) !== -1; if (!had) sub.tags.push(tm[1]); return res(had ? 200 : 201, {}); }
        if (o.method === 'DELETE') { em = q.get('email_address'); var s2 = w.kit[em]; if (!s2) return res(404, {}); s2.tags = s2.tags.filter(function (t) { return t !== tm[1]; }); return res(204); }
      }
    }
    return res(404, { error: 'unmocked ' + url });
  };
  w.cust = function (id, email) { w.customers[id] = { id: id, email: email, name: 'Test User' }; };
  w.sub = function (id, cust, status, price) { var s = { id: id, customer: cust, status: status, items: { data: [{ price: { id: price } }] } }; w.subs.push(s); return s; };
  w.inv = function (sub, paid, status) { w.invoices.push({ id: 'in_' + w.invoices.length, subscription: sub, amount_paid: paid, status: status || 'paid' }); };
  w.kitSub = function (email, tags, state) { w.kit[email] = { id: w.nextId++, state: state || 'active', tags: tags || [] }; };
  w.tagsOf = function (email) { return (w.kit[email] ? w.kit[email].tags : []).slice().sort(); };
  return w;
}

function makeEvent(type, obj, id) {
  var evt = { id: id || 'evt_' + Math.random().toString(36).slice(2), type: type, data: { object: obj } };
  var raw = JSON.stringify(evt), t = Math.floor(Date.now() / 1000);
  var sig = crypto.createHmac('sha256', SECRET).update(t + '.' + raw).digest('hex');
  return { httpMethod: 'POST', headers: { 'stripe-signature': 't=' + t + ',v1=' + sig }, body: raw, _evt: evt };
}
function memStore() { var m = {}; return { m: m, get: async function (k, o) { var v = m[k]; return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); }, setJSON: async function (k, v) { m[k] = JSON.stringify(v); }, delete: async function (k) { delete m[k]; }, list: async function (o) { return { blobs: Object.keys(m).filter(function (k) { return k.indexOf(o.prefix) === 0; }).map(function (k) { return { key: k }; }) }; } }; }

var pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ FAIL: ' + name); } }
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name + (JSON.stringify(a) === JSON.stringify(b) ? '' : '  got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b))); }
async function send(w, store, type, obj, id) {
  var ev = makeEvent(type, obj, id);
  var r = await hook._handler(ev, {}, { fetch: w.fetch, env: ENV, store: store });
  return r;
}

(async function () {
  var E = 'ana@example.com';

  console.log('1. Signature verification');
  var w = world(); w.cust('cus_1', E);
  var good = makeEvent('invoice.paid', { customer: 'cus_1', subscription: 'sub_1' });
  eq((await hook._handler(good, {}, { fetch: w.fetch, env: ENV, store: memStore() })).statusCode, 200, 'valid signature accepted');
  var bad = Object.assign({}, good, { body: good.body + ' ' });
  eq((await hook._handler(bad, {}, { fetch: w.fetch, env: ENV, store: memStore() })).statusCode, 400, 'tampered body rejected');
  var nosig = Object.assign({}, good, { headers: {} });
  eq((await hook._handler(nosig, {}, { fetch: w.fetch, env: ENV, store: memStore() })).statusCode, 400, 'missing signature rejected');
  var old = makeEvent('invoice.paid', { customer: 'cus_1' }); var oldT = Math.floor(Date.now() / 1000) - 3600;
  old.headers['stripe-signature'] = 't=' + oldT + ',v1=' + crypto.createHmac('sha256', SECRET).update(oldT + '.' + old.body).digest('hex');
  eq((await hook._handler(old, {}, { fetch: w.fetch, env: ENV, store: memStore() })).statusCode, 400, 'stale (replayed) signature rejected');
  eq((await hook._handler({ httpMethod: 'POST', headers: good.headers, body: good.body }, {}, { fetch: w.fetch, env: {}, store: null })).statusCode, 503, 'unconfigured → 503, no processing');

  console.log('2. Annual trial signup');
  w = world(); w.cust('cus_1', E); w.kitSub(E, [TAGS.FREE, TAGS.OTHER]);
  var s = w.sub('sub_1', 'cus_1', 'trialing', 'price_annual'); w.inv('sub_1', 0);
  var st = memStore();
  var r = await send(w, st, 'customer.subscription.created', s); eq(r.statusCode, 200, 'webhook 200');
  eq(w.tagsOf(E), [TAGS.ANNUAL, TAGS.TRIAL, TAGS.OTHER].sort(), 'Trial + Annual applied, Free removed, unrelated tag kept');
  ok(w.tagsOf(E).indexOf(TAGS.PAID) === -1, 'Paid NOT applied during trial');

  console.log('3. $0 trial invoice is not a paid conversion');
  w.kitCalls = [];
  await send(w, st, 'invoice.paid', { customer: 'cus_1', subscription: 'sub_1', amount_paid: 0 });
  ok(w.tagsOf(E).indexOf(TAGS.PAID) === -1, '$0 invoice.paid does not add Paid');
  eq(w.kitCalls.filter(function (c) { return c.indexOf('POST') === 0 || c.indexOf('DELETE') === 0; }), [], 'no Kit writes (no change)');

  console.log('4. Trial conversion (first real payment)');
  s.status = 'active'; w.inv('sub_1', 8800);
  await send(w, st, 'invoice.paid', { customer: 'cus_1', subscription: 'sub_1', amount_paid: 8800 });
  eq(w.tagsOf(E), [TAGS.ANNUAL, TAGS.PAID, TAGS.OTHER].sort(), 'Trial removed, Paid applied, Annual kept');

  console.log('5. Renewal does not touch tags (no restarted welcome sequence)');
  w.kitCalls = []; w.inv('sub_1', 8800);
  await send(w, st, 'invoice.paid', { customer: 'cus_1', subscription: 'sub_1', amount_paid: 8800 });
  eq(w.kitCalls.filter(function (c) { return c.indexOf('POST') === 0 || c.indexOf('DELETE') === 0; }), [], 'zero tag writes on renewal');

  console.log('6. Duplicate event');
  w.kitCalls = [];
  var dupId = 'evt_dup1';
  await send(w, st, 'customer.subscription.updated', s, dupId);
  w.kitCalls = [];
  var dr = await send(w, st, 'customer.subscription.updated', s, dupId);
  eq(JSON.parse(dr.body).duplicate, true, 'second delivery flagged duplicate');
  eq(w.kitCalls.length, 0, 'duplicate makes no Kit calls at all');

  console.log('7. Monthly signup (no trial)');
  var M = 'mo@example.com'; w.cust('cus_2', M); w.kitSub(M, [TAGS.FREE]);
  w.sub('sub_2', 'cus_2', 'active', 'price_monthly'); w.inv('sub_2', 888);
  await send(w, st, 'invoice.paid', { customer: 'cus_2', subscription: 'sub_2', amount_paid: 888 });
  eq(w.tagsOf(M), [TAGS.MONTHLY, TAGS.PAID].sort(), 'Monthly + Paid, no Trial, Free removed');

  console.log('8. Failed renewal payment keeps access, flags issue');
  s.status = 'past_due';
  await send(w, st, 'invoice.payment_failed', { customer: 'cus_1', subscription: 'sub_1' });
  eq(w.tagsOf(E), [TAGS.ANNUAL, TAGS.PAID, TAGS.PAYMENT_ISSUE, TAGS.OTHER].sort(), 'Payment Issue added, Paid kept while Stripe retries');
  console.log('8b. Payment recovered');
  s.status = 'active'; w.inv('sub_1', 8800);
  await send(w, st, 'invoice.paid', { customer: 'cus_1', subscription: 'sub_1', amount_paid: 8800 });
  eq(w.tagsOf(E), [TAGS.ANNUAL, TAGS.PAID, TAGS.OTHER].sort(), 'Payment Issue cleared on recovery');

  console.log('8c. Trial-end charge fails (never paid)');
  var F = 'fail@example.com'; w.cust('cus_3', F); w.kitSub(F, [TAGS.TRIAL, TAGS.ANNUAL]);
  var s3 = w.sub('sub_3', 'cus_3', 'past_due', 'price_annual'); w.inv('sub_3', 0);
  await send(w, st, 'invoice.payment_failed', { customer: 'cus_3', subscription: 'sub_3' });
  eq(w.tagsOf(F), [TAGS.ANNUAL, TAGS.PAYMENT_ISSUE].sort(), 'Trial removed, Payment Issue added, Paid never applied');

  console.log('9. Scheduled cancellation keeps paid access');
  s.cancel_at_period_end = true;
  await send(w, st, 'customer.subscription.updated', s);
  ok(w.tagsOf(E).indexOf(TAGS.PAID) !== -1 && w.tagsOf(E).indexOf(TAGS.LAPSED) === -1, 'still Paid, not Lapsed until period ends');
  console.log('9b. Access actually ends');
  s.status = 'canceled';
  await send(w, st, 'customer.subscription.deleted', s);
  eq(w.tagsOf(E), [TAGS.FREE, TAGS.ANNUAL, TAGS.LAPSED, TAGS.OTHER].sort(), 'Paid removed, Lapsed applied, history + unrelated tags kept');
  console.log('9c. Resubscribes later');
  s.status = 'canceled'; var s4 = w.sub('sub_4', 'cus_1', 'active', 'price_monthly'); w.inv('sub_4', 888);
  await send(w, st, 'invoice.paid', { customer: 'cus_1', subscription: 'sub_4', amount_paid: 888 });
  eq(w.tagsOf(E), [TAGS.MONTHLY, TAGS.PAID, TAGS.OTHER].sort(), 'Lapsed + old plan cleared, Monthly + Paid applied');

  console.log('10. Delayed / out-of-order events');
  var D = 'late@example.com'; w.cust('cus_5', D); w.kitSub(D, []);
  var s5 = w.sub('sub_5', 'cus_5', 'canceled', 'price_annual'); w.inv('sub_5', 8800);
  await send(w, st, 'customer.subscription.created', { id: 'sub_5', customer: 'cus_5', status: 'trialing' });
  eq(w.tagsOf(D), [TAGS.FREE, TAGS.LAPSED], 'stale "trialing" event cannot re-grant Trial; current Stripe state wins');

  console.log('11. Excluded products');
  var P = 'pro@example.com'; w.cust('cus_6', P); w.kitSub(P, ['25500601']);
  w.sub('sub_6', 'cus_6', 'active', 'price_pro'); w.inv('sub_6', 9900);
  await send(w, st, 'invoice.paid', { customer: 'cus_6', subscription: 'sub_6', amount_paid: 9900 });
  eq(w.tagsOf(P), ['25500601'], 'Inner Circle Pro subscriber untouched');
  w.kitCalls = [];
  await send(w, st, 'invoice.paid', { customer: 'cus_6', amount_paid: 5000 });
  eq(w.kitCalls.length, 0, 'one-time invoice (gift card) ignored, zero Kit calls');

  console.log('12. Unsubscribed / missing subscribers');
  var U = 'unsub@example.com'; w.cust('cus_7', U); w.kitSub(U, [], 'cancelled');
  w.sub('sub_7', 'cus_7', 'active', 'price_monthly'); w.inv('sub_7', 888);
  w.kitCalls = [];
  await send(w, st, 'invoice.paid', { customer: 'cus_7', subscription: 'sub_7', amount_paid: 888 });
  eq(w.kit[U].state, 'cancelled', 'unsubscribed stays unsubscribed');
  eq(w.kitCalls.filter(function (c) { return c.indexOf('POST') === 0 || c.indexOf('DELETE') === 0; }), [], 'no writes to an unsubscribed subscriber');
  var N = 'new@example.com'; w.cust('cus_8', N);
  w.sub('sub_8', 'cus_8', 'trialing', 'price_annual'); w.inv('sub_8', 0);
  await send(w, st, 'customer.subscription.created', { customer: 'cus_8' });
  eq(w.tagsOf(N), [TAGS.ANNUAL, TAGS.TRIAL].sort(), 'customer not yet in Kit is created and tagged');
  ok(JSON.stringify(w.kit[N].first) === '"Test"', 'first name from Stripe used only on creation');

  console.log('13. Kit outage → 500, logged, retried');
  var K = 'retry@example.com'; w.cust('cus_9', K); w.kitSub(K, []);
  w.sub('sub_9', 'cus_9', 'trialing', 'price_annual'); w.inv('sub_9', 0);
  w.failKit = true; var st2 = memStore();
  var fr = await send(w, st2, 'customer.subscription.created', { customer: 'cus_9' }, 'evt_fail1');
  eq(fr.statusCode, 500, 'returns 500 so Stripe retries');
  ok(!!st2.m['fail/evt_fail1'], 'failure recorded for retry');
  ok(!st2.m['done/evt_fail1'], 'not marked as done');
  w.failKit = false;
  var rr = await retry._run({}, { fetch: w.fetch, env: ENV, store: st2 });
  eq(JSON.parse(rr.body).retried[0].status, 'ok', 'scheduled retry succeeds once Kit is back');
  eq(w.tagsOf(K), [TAGS.ANNUAL, TAGS.TRIAL].sort(), 'tags applied by retry');
  ok(!st2.m['fail/evt_fail1'], 'failure record cleared');
  eq((await retry._run({ httpMethod: 'POST', headers: {}, body: '{}' }, { fetch: w.fetch, env: ENV, store: st2 })).statusCode, 401, 'manual retry endpoint needs token');

  console.log('14. trial_will_end is reconciled, not tagged');
  w.kitCalls = []; var tw = await send(w, st, 'customer.subscription.trial_will_end', { customer: 'cus_9' });
  eq(tw.statusCode, 200, 'handled');

  console.log('15. Unlisted events ignored');
  eq(JSON.parse((await send(w, st, 'charge.refunded', { customer: 'cus_1' })).body).ignored, 'charge.refunded', 'unhandled type ignored');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
