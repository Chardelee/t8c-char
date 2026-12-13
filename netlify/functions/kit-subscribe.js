// netlify/functions/kit-subscribe.js
// Adds SGT quiz subscribers to Kit using v3 API (API Secret)

exports.handler = async function(event) {
  var CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: CORS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS, body: 'Method Not Allowed' };
  }

  try {
    var data      = JSON.parse(event.body);
    var email     = (data.email     || '').trim();
    var firstName = (data.firstName || '').trim();
    var source    = (data.source    || '').trim();
    var glamType  = (data.glamType  || '').trim();
    var moon      = (data.moon      || '').trim();
    var rising    = (data.rising    || '').trim();

    if (!email) {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Email required' }) };
    }

    var API_SECRET = process.env.KIT_API_KEY;
    if (!API_SECRET) {
      console.error('KIT_API_KEY env var is not set');
      return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Server config error' }) };
    }

    var BASE = 'https://api.convertkit.com/v3';
    var plan = require('../lib/quiz-tags').buildPlan(data);

    // ── Resolve tag IDs by name (list first; create only if missing) ────────
    var listRes  = await fetch(BASE + '/tags?api_secret=' + encodeURIComponent(API_SECRET));
    var listData = await listRes.json();
    var byName = {};
    (listData.tags || []).forEach(function(t) { byName[String(t.name).toLowerCase()] = t.id; });

    async function tagId(name) {
      var id = byName[name.toLowerCase()];
      if (id) return id;
      var cr = await fetch(BASE + '/tags', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_secret: API_SECRET, tag: { name: name } })
      });
      var cd = await cr.json();
      if (cd && cd.id) { byName[name.toLowerCase()] = cd.id; return cd.id; }
      return null;
    }

    var ids = [];
    for (var i = 0; i < plan.tags.length; i++) {
      var id = await tagId(plan.tags[i]);
      if (id) ids.push({ id: id, name: plan.tags[i] }); else console.error('Could not resolve tag:', plan.tags[i]);
    }
    if (!ids.length) {
      return { statusCode: 500, headers: CORS, body: JSON.stringify({ success: false, error: 'Tag lookup failed' }) };
    }

    // ── First tag creates/updates the subscriber + fields; the rest add tags ─
    var subPayload = { api_secret: API_SECRET, email: email };
    if (firstName) subPayload.first_name = firstName;
    if (Object.keys(plan.fields).length) subPayload.fields = plan.fields;

    var subRes  = await fetch(BASE + '/tags/' + ids[0].id + '/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subPayload)
    });
    var subBody = await subRes.json();
    console.log('Subscribe response:', subRes.status, JSON.stringify(subBody).slice(0, 300));
    if (!subRes.ok) {
      console.error('Subscribe failed:', subRes.status, JSON.stringify(subBody));
      return { statusCode: subRes.status, headers: CORS, body: JSON.stringify({ success: false, error: subBody }) };
    }

    for (var j = 1; j < ids.length; j++) {
      try {
        await fetch(BASE + '/tags/' + ids[j].id + '/subscribe', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_secret: API_SECRET, email: email })
        });
      } catch (e) { console.error('Extra tag failed (non-fatal):', ids[j].name, e.message); }
    }

    // ── Inner Circle Free: every test taker starts here, unless already on a trial/paid plan ──
    try {
      var qs = 'api_secret=' + encodeURIComponent(API_SECRET);
      var sr = await fetch(BASE + '/subscribers?' + qs + '&email_address=' + encodeURIComponent(email));
      var sd = await sr.json();
      var sid = sd && sd.subscribers && sd.subscribers[0] && sd.subscribers[0].id;
      var hasMembership = false;
      if (sid) {
        var tr = await fetch(BASE + '/subscribers/' + sid + '/tags?' + qs);
        var td = await tr.json();
        (td.tags || []).forEach(function (t) {
          var n = String(t.name).toLowerCase();
          if (n === 'inner circle - trial' || n === 'inner circle paid') hasMembership = true;
        });
      }
      if (!hasMembership) {
        var freeId = await tagId('Inner Circle Free');
        if (freeId) {
          await fetch(BASE + '/tags/' + freeId + '/subscribe', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_secret: API_SECRET, email: email })
          });
          plan.tags.push('Inner Circle Free');
        }
      }
    } catch (e) { console.error('Inner Circle Free tag failed (non-fatal):', e.message); }

    logToSheetAsync(email, firstName, glamType, moon, rising, source);

    return { statusCode: 200, headers: CORS, body: JSON.stringify({ success: true, tags: plan.tags }) };

  } catch (err) {
    console.error('kit-subscribe unhandled error:', err.message);
    return {
      statusCode: 500,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ success: false, error: err.message })
    };
  }
};

// ── Fire-and-forget: log SGT result to Google Sheet ─────────────────────────
function logToSheetAsync(email, firstName, glamType, moon, rising, source) {
  var APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;
  if (!APPS_SCRIPT_URL) {
    console.log('APPS_SCRIPT_URL not set, skipping sheet log');
    return;
  }

  (async function() {
    try {
      var payload = JSON.stringify({
        type:      'sgt',
        email:     email,
        firstName: firstName,
        glamType:  glamType,
        moon:      moon,
        rising:    rising,
        source:    source,
        timestamp: new Date().toISOString()
      });

      // GAS web apps redirect POST → GET to retrieve the response.
      // Using default redirect:'follow' lets fetch convert to GET automatically.
      // Content-Type text/plain avoids a CORS preflight that can break GAS.
      var res = await fetch(APPS_SCRIPT_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body:    payload
      });

      var body = await res.text();
      console.log('GAS status:', res.status);
      console.log('GAS body:', body.slice(0, 150));
    } catch (e) {
      console.log('Sheet log error (non-fatal):', e.message);
    }
  })();
}
