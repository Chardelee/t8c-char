// netlify/lib/membership-sync.js
// Reconciles a customer's CURRENT Stripe subscription state into Kit tags.
//
// Design rule: webhook events only tell us "something changed for customer X".
// We never trust the event payload's status. We re-read Stripe, work out what
// the tags SHOULD be, and apply only the difference. That makes delayed,
// out-of-order and duplicate events harmless.

var STATE_TAGS = ['FREE', 'TRIAL', 'PAID', 'ANNUAL', 'MONTHLY', 'PAYMENT_ISSUE', 'LAPSED'];

// Exact names as they exist in Kit (used only if a tag ID env var is not set).
var TAG_NAMES = {
  FREE: 'Inner Circle Free',
  TRIAL: 'Inner Circle - Trial',
  PAID: 'Inner Circle Paid',
  ANNUAL: 'Inner Circle - Annual',
  MONTHLY: 'Inner Circle - Monthly',
  PAYMENT_ISSUE: 'Inner Circle - Payment Issue',
  LAPSED: 'Inner Circle - Lapsed'
};

function splitIds(v) {
  return String(v || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}

function loadConfig(env) {
  var ids = {};
  STATE_TAGS.forEach(function (k) { if (env['KIT_TAG_ID_' + k]) ids[k] = String(env['KIT_TAG_ID_' + k]).trim(); });
  return {
    stripeKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    kitKey: env.KIT_V4_API_KEY,
    annualPrices: splitIds(env.IC_PRICE_ID_ANNUAL),
    monthlyPrices: splitIds(env.IC_PRICE_ID_MONTHLY),
    tagIds: ids,
    createMissing: String(env.KIT_CREATE_MISSING_SUBSCRIBERS || 'true').toLowerCase() !== 'false',
    dryRun: String(env.KIT_SYNC_DRY_RUN || '').toLowerCase() === 'true'
  };
}

function missingConfig(cfg) {
  var m = [];
  if (!cfg.stripeKey) m.push('STRIPE_SECRET_KEY');
  if (!cfg.webhookSecret) m.push('STRIPE_WEBHOOK_SECRET');
  if (!cfg.kitKey) m.push('KIT_V4_API_KEY');
  if (!cfg.annualPrices.length) m.push('IC_PRICE_ID_ANNUAL');
  if (!cfg.monthlyPrices.length) m.push('IC_PRICE_ID_MONTHLY');
  return m;
}

// ── Stripe ────────────────────────────────────────────────────────────────
async function stripeGet(path, cfg, fetchFn) {
  var res = await fetchFn('https://api.stripe.com/v1' + path, { headers: { Authorization: 'Bearer ' + cfg.stripeKey } });
  if (!res.ok) throw new Error('Stripe ' + res.status + ' on ' + path.split('?')[0]);
  return res.json();
}

function planFor(sub, cfg) {
  var items = (sub.items && sub.items.data) || [];
  for (var i = 0; i < items.length; i++) {
    var pid = items[i].price && items[i].price.id;
    if (cfg.annualPrices.indexOf(pid) !== -1) return 'ANNUAL';
    if (cfg.monthlyPrices.indexOf(pid) !== -1) return 'MONTHLY';
  }
  return null; // not an Inner Circle Client price (Pro, other products, etc.)
}

// A real paid conversion = some paid invoice on this subscription with money
// actually collected. $0 trial invoices never count.
async function hasRealPayment(sub, cfg, fetchFn) {
  var inv = await stripeGet('/invoices?subscription=' + encodeURIComponent(sub.id) + '&status=paid&limit=20', cfg, fetchFn);
  var list = (inv && inv.data) || [];
  return list.some(function (i) { return (i.amount_paid || 0) > 0; });
}

// Returns { eligibleFound, entitled, kind, plan, paymentIssue }
//   kind: 'paid' | 'trial' | 'ended' | 'none'
async function assess(customerIds, cfg, fetchFn) {
  var found = [];
  for (var c = 0; c < customerIds.length; c++) {
    var subs = await stripeGet('/subscriptions?status=all&limit=50&customer=' + encodeURIComponent(customerIds[c]), cfg, fetchFn);
    ((subs && subs.data) || []).forEach(function (s) {
      var plan = planFor(s, cfg);
      if (plan) found.push({ sub: s, plan: plan });
    });
  }
  if (!found.length) return { eligibleFound: false, kind: 'none' };

  var best = null; // rank: paid(4) > past_due-with-payment(3) > trial(2) > other
  for (var i = 0; i < found.length; i++) {
    var s = found[i].sub, plan = found[i].plan, cand = null;
    if (s.status === 'trialing') {
      cand = { rank: 2, kind: 'trial', plan: plan, paymentIssue: false };
    } else if (s.status === 'active') {
      var paid = await hasRealPayment(s, cfg, fetchFn);
      // active but never paid real money (e.g. 100% coupon): entitled, not "Paid"
      cand = paid ? { rank: 4, kind: 'paid', plan: plan, paymentIssue: false }
                  : { rank: 1, kind: 'active_unpaid', plan: plan, paymentIssue: false };
    } else if (s.status === 'past_due') {
      var hadPay = await hasRealPayment(s, cfg, fetchFn);
      // renewal failed: keep access while Stripe retries. Trial-end failure: no access yet.
      cand = hadPay ? { rank: 3, kind: 'paid', plan: plan, paymentIssue: true }
                    : { rank: 0, kind: 'unpaid_start', plan: plan, paymentIssue: true };
    }
    // canceled / unpaid / incomplete_expired / paused / incomplete → not entitled
    if (cand && (!best || cand.rank > best.rank)) best = cand;
  }
  if (!best) {
    var onlyIncomplete = found.every(function (f) { return f.sub.status === 'incomplete'; });
    if (onlyIncomplete) return { eligibleFound: true, kind: 'none' };
    return { eligibleFound: true, kind: 'ended', plan: found[0].plan, paymentIssue: false };
  }
  return { eligibleFound: true, kind: best.kind, plan: best.plan, paymentIssue: best.paymentIssue };
}

// Desired state of every tag we manage. true = must have, false = must not have.
function desiredTags(a) {
  var d = { FREE: false, TRIAL: false, PAID: false, ANNUAL: false, MONTHLY: false, PAYMENT_ISSUE: false, LAPSED: false };
  if (a.kind === 'trial') {
    d.TRIAL = true; d[a.plan] = true;
  } else if (a.kind === 'paid') {
    d.PAID = true; d[a.plan] = true; d.PAYMENT_ISSUE = !!a.paymentIssue;
  } else if (a.kind === 'active_unpaid') {
    d[a.plan] = true;
  } else if (a.kind === 'unpaid_start') {
    // trial ended, first charge failed: no access, not lapsed yet
    d[a.plan] = true; d.PAYMENT_ISSUE = true; d.FREE = null; d.LAPSED = null;
  } else if (a.kind === 'ended') {
    d.LAPSED = true; // ended trial or plan: back to the free tier (keeps Lapsed so we know they were a member)
    d.FREE = true;
    d.ANNUAL = null; d.MONTHLY = null;
  }
  return d; // null = leave as is
}

// ── Kit v4 ────────────────────────────────────────────────────────────────
function kitHeaders(cfg) { return { 'X-Kit-Api-Key': cfg.kitKey, 'Content-Type': 'application/json', Accept: 'application/json' }; }

async function kit(path, opts, cfg, fetchFn) {
  var o = opts || {};
  o.headers = Object.assign(kitHeaders(cfg), o.headers || {});
  var res = await fetchFn('https://api.kit.com/v4' + path, o);
  var text = await res.text();
  var json = null; try { json = text ? JSON.parse(text) : null; } catch (e) {}
  return { status: res.status, ok: res.ok, json: json, text: text };
}

var tagCache = null;
async function resolveTagIds(cfg, fetchFn) {
  var ids = Object.assign({}, cfg.tagIds);
  var need = STATE_TAGS.filter(function (k) { return !ids[k]; });
  if (!need.length) return ids;
  if (!tagCache) {
    tagCache = {};
    var after = null, guard = 0;
    do {
      var r = await kit('/tags?per_page=1000' + (after ? '&after=' + encodeURIComponent(after) : ''), {}, cfg, fetchFn);
      if (!r.ok) { tagCache = null; throw new Error('Kit list tags ' + r.status); }
      ((r.json && r.json.tags) || []).forEach(function (t) { tagCache[String(t.name).toLowerCase()] = String(t.id); });
      var p = r.json && r.json.pagination;
      after = p && p.has_next_page ? p.end_cursor : null;
    } while (after && ++guard < 20);
  }
  need.forEach(function (k) { var id = tagCache[TAG_NAMES[k].toLowerCase()]; if (id) ids[k] = id; });
  var still = STATE_TAGS.filter(function (k) { return !ids[k]; });
  if (still.length) throw new Error('Kit tag not found: ' + still.map(function (k) { return TAG_NAMES[k]; }).join(', '));
  return ids;
}

async function findSubscriber(email, cfg, fetchFn) {
  var r = await kit('/subscribers?status=all&include=tags&email_address=' + encodeURIComponent(email), {}, cfg, fetchFn);
  if (!r.ok) throw new Error('Kit find subscriber ' + r.status);
  var list = (r.json && r.json.subscribers) || [];
  return list.find(function (s) { return String(s.email_address).toLowerCase() === email; }) || null;
}

async function currentTagIds(sub, cfg, fetchFn) {
  if (Array.isArray(sub.tags)) return sub.tags.map(function (t) { return String(t.id); });
  var r = await kit('/subscribers/' + sub.id + '/tags?per_page=1000', {}, cfg, fetchFn);
  if (!r.ok) throw new Error('Kit subscriber tags ' + r.status);
  return ((r.json && r.json.tags) || []).map(function (t) { return String(t.id); });
}

// Main entry: sync one email. Returns a summary object (also used by tests).
async function syncEmail(email, customerIds, firstName, cfg, fetchFn, log) {
  var a = await assess(customerIds, cfg, fetchFn);
  if (a.kind === 'none') return { email: email, action: 'skip', reason: a.eligibleFound ? 'incomplete' : 'no-inner-circle-client-subscription' };

  var want = desiredTags(a);
  var tagIds = await resolveTagIds(cfg, fetchFn);
  var sub = await findSubscriber(email, cfg, fetchFn);

  if (sub && ['cancelled', 'bounced', 'complained'].indexOf(sub.state) !== -1) {
    log('skip: subscriber is ' + sub.state + ' in Kit, not touching');
    return { email: email, action: 'skip', reason: 'kit-subscriber-' + sub.state, assessed: a.kind };
  }
  if (!sub) {
    if (!cfg.createMissing) return { email: email, action: 'skip', reason: 'not-in-kit', assessed: a.kind };
    if (cfg.dryRun) { sub = { id: 'DRY', tags: [] }; }
    else {
      var body = { email_address: email };
      if (firstName) body.first_name = firstName;
      var created = await kit('/subscribers', { method: 'POST', body: JSON.stringify(body) }, cfg, fetchFn);
      if (!created.ok) throw new Error('Kit create subscriber ' + created.status);
      sub = created.json && (created.json.subscriber || created.json);
      if (!sub || !sub.id) throw new Error('Kit create subscriber: no id');
      if (['cancelled', 'bounced', 'complained'].indexOf(sub.state) !== -1) return { email: email, action: 'skip', reason: 'kit-subscriber-' + sub.state };
      sub.tags = [];
    }
  }

  var have = sub.id === 'DRY' ? [] : await currentTagIds(sub, cfg, fetchFn);
  var add = [], remove = [];
  STATE_TAGS.forEach(function (k) {
    var id = tagIds[k], present = have.indexOf(id) !== -1;
    if (want[k] === true && !present) add.push(k);
    if (want[k] === false && present) remove.push(k);
  });

  // Add before remove so a subscriber is never momentarily untagged.
  if (!cfg.dryRun) {
    for (var i = 0; i < add.length; i++) {
      var r1 = await kit('/tags/' + tagIds[add[i]] + '/subscribers', { method: 'POST', body: JSON.stringify({ email_address: email }) }, cfg, fetchFn);
      if (!r1.ok) throw new Error('Kit add tag ' + add[i] + ' ' + r1.status);
    }
    for (var j = 0; j < remove.length; j++) {
      var r2 = await kit('/tags/' + tagIds[remove[j]] + '/subscribers?email_address=' + encodeURIComponent(email), { method: 'DELETE' }, cfg, fetchFn);
      if (!r2.ok && r2.status !== 404) throw new Error('Kit remove tag ' + remove[j] + ' ' + r2.status);
    }
  }
  return { email: email, action: add.length || remove.length ? (cfg.dryRun ? 'dry-run' : 'updated') : 'no-change', assessed: a.kind, plan: a.plan, add: add, remove: remove };
}

module.exports = { loadConfig: loadConfig, missingConfig: missingConfig, syncEmail: syncEmail, stripeGet: stripeGet,
  assess: assess, desiredTags: desiredTags, resetTagCache: function () { tagCache = null; }, STATE_TAGS: STATE_TAGS, TAG_NAMES: TAG_NAMES };
