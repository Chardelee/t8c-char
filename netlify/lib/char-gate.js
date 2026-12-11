// netlify/lib/char-gate.js
// Free-preview gate for Char.
//
// Counts the questions each email has asked (stored as a hash, never the raw
// email) and blocks once the free limit is used, unless Stripe shows an
// active or trialing subscription for that email.
//
// Dormant by default: it only enforces when BOTH CHAR_FREE_LIMIT and
// STRIPE_SECRET_KEY are set in Netlify, so deploying this changes nothing
// until those settings are added. Every failure path fails OPEN so a storage
// or Stripe hiccup can never lock a paying member out of Char.

var crypto = require('crypto');

var PAID_CACHE_MS = 6 * 60 * 60 * 1000; // re-check Stripe at most every 6 hours

function normalizeEmail(raw) {
  var e = String(raw || '').trim().toLowerCase();
  if (e.length > 254) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function keyFor(email) {
  return crypto.createHash('sha256').update(email).digest('hex').slice(0, 40);
}

async function stripeGet(path, stripeKey, fetchFn) {
  var res = await fetchFn('https://api.stripe.com/v1' + path, {
    headers: { Authorization: 'Bearer ' + stripeKey }
  });
  if (!res.ok) throw new Error('Stripe ' + res.status + ' on ' + path.split('?')[0]);
  return res.json();
}

// True when any Stripe customer with one of these emails has an active or
// trialing subscription. Stripe matches email exactly, so try each spelling.
async function isPaidSubscriber(emails, stripeKey, fetchFn) {
  var seen = {};
  for (var i = 0; i < emails.length; i++) {
    var email = emails[i];
    if (!email || seen[email]) continue;
    seen[email] = true;
    var customers = await stripeGet('/customers?limit=10&email=' + encodeURIComponent(email), stripeKey, fetchFn);
    var list = (customers && customers.data) || [];
    for (var j = 0; j < list.length; j++) {
      var subs = await stripeGet('/subscriptions?status=all&limit=20&customer=' + encodeURIComponent(list[j].id), stripeKey, fetchFn);
      var items = (subs && subs.data) || [];
      for (var k = 0; k < items.length; k++) {
        if (items[k].status === 'active' || items[k].status === 'trialing') return true;
      }
    }
  }
  return false;
}

// Decide whether this request may reach Char.
// Returns { enforced, blocked, key, count, usage, paid }.
async function checkGate(opts) {
  var limit = opts.limit;
  if (!(limit > 0) || !opts.stripeKey) return { enforced: false };

  var email = normalizeEmail(opts.body && opts.body.email);
  if (!email) return { enforced: false, reason: 'no-email' };

  var key = keyFor(email);
  var rec = (await opts.store.get(key, { type: 'json' })) || { count: 0 };
  var count = rec.count || 0;
  var now = (opts.now || Date.now)();

  if (count < limit) {
    return { enforced: true, blocked: false, key: key, count: count, usage: { used: count, limit: limit } };
  }

  // Limit reached: paying (or trialing) members pass.
  if (rec.paidUntil && rec.paidUntil > now) {
    return { enforced: true, blocked: false, paid: true, key: key, count: count };
  }
  var typed = String((opts.body && opts.body.email) || '').trim();
  var paid = await isPaidSubscriber([email, typed], opts.stripeKey, opts.fetchFn);
  if (paid) {
    await opts.store.setJSON(key, { count: count, paidUntil: now + PAID_CACHE_MS });
    return { enforced: true, blocked: false, paid: true, key: key, count: count };
  }
  return { enforced: true, blocked: true, key: key, count: count, usage: { used: count, limit: limit } };
}

// Call after Char answered successfully, so failed or retried requests are never counted.
async function recordQuestion(store, key, count, limit) {
  var used = count + 1;
  await store.setJSON(key, { count: used });
  return { used: used, limit: limit };
}

module.exports = { normalizeEmail: normalizeEmail, keyFor: keyFor, isPaidSubscriber: isPaidSubscriber, checkGate: checkGate, recordQuestion: recordQuestion };
