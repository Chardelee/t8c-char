// netlify/functions/quiz-results-email.js
// Emails the full Signature Beauty Test breakdown (via Resend) right after results show.
// Body: { email, firstName, edition:'fall'|'holiday', track:'glam'|'skin', core, moon, rising }
// Needs env RESEND_KEY (and a verified sending domain). Without it, returns success:false and the quiz page still works.

var crypto = require('crypto');
var re = require('../lib/results-email');

var CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Content-Type': 'application/json' };
var DAILY_LIMIT = 3; // same address + same result type, per day
function reply(status, obj) { return { statusCode: status, headers: CORS, body: JSON.stringify(obj) }; }

async function handler(event, context, deps) {
  deps = deps || {};
  var env = deps.env || process.env, fetchFn = deps.fetch || fetch;
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod === 'GET') return reply(200, { ok: true, ready: !!env.RESEND_KEY });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });
  if (!env.RESEND_KEY) { console.error('quiz-results-email: RESEND_KEY not set'); return reply(200, { success: false, error: 'not-configured' }); }

  var d; try { d = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Bad JSON' }); }
  var email = String(d.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return reply(400, { error: 'Valid email required' });
  var edition = d.edition === 'holiday' ? 'holiday' : 'fall';
  var track = d.track === 'skin' ? 'skin' : 'glam';
  var r = re.resolve(edition, track, String(d.core || ''), String(d.moon || ''), String(d.rising || ''));
  if (!r) return reply(400, { error: 'Unknown result' });
  var firstName = String(d.firstName || '').replace(/[<>\r\n]/g, '').trim().slice(0, 40);

  // throttle: a few sends per address per result type per day (fails open if storage is down)
  var store = deps.store;
  if (store === undefined) { try { var b = require('@netlify/blobs'); b.connectLambda(event); store = b.getStore('quiz-results-email'); } catch (e) { store = null; } }
  var key = null;
  if (store) {
    try {
      key = crypto.createHash('sha256').update(email + '|' + track + '|' + new Date().toISOString().slice(0, 10)).digest('hex').slice(0, 40);
      var rec = (await store.get(key, { type: 'json' })) || { n: 0 };
      if (rec.n >= DAILY_LIMIT) return reply(200, { success: true, throttled: true });
      await store.setJSON(key, { n: rec.n + 1 });
    } catch (e) { console.error('throttle error (continuing):', e.message); }
  }

  var mail = re.build({ edition: edition, track: track, firstName: firstName, email: email, r: r });
  var res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.RESEND_KEY },
    body: JSON.stringify({ from: env.RESULTS_EMAIL_FROM || 'Triple Eight Creative <char@tripleeightcreative.com>', to: [email], subject: mail.subject, html: mail.html, text: mail.text })
  });
  var body = {}; try { body = await res.json(); } catch (e) {}
  if (!res.ok) { console.error('Resend failed:', res.status, JSON.stringify(body).slice(0, 200)); return reply(200, { success: false, error: 'send-failed' }); }
  return reply(200, { success: true });
}

exports.handler = function (event, context) { return handler(event, context); };
exports._handler = handler;
