// netlify/functions/chat.js
// Proxies Char widget requests to Anthropic's Messages API.
// Optional free-preview gate: see netlify/lib/char-gate.js (dormant until
// CHAR_FREE_LIMIT and STRIPE_SECRET_KEY are set in Netlify).

var gate = require('../lib/char-gate');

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
    var body = JSON.parse(event.body);

    // ── Free-preview gate (fails open on any error) ──
    var limit = parseInt(process.env.CHAR_FREE_LIMIT || '0', 10);
    var gateState = { enforced: false };
    var store = null;
    if (limit > 0 && process.env.STRIPE_SECRET_KEY) {
      try {
        var blobs = require('@netlify/blobs');
        blobs.connectLambda(event);
        store = blobs.getStore('char-free-usage');
        gateState = await gate.checkGate({
          body: body,
          limit: limit,
          stripeKey: process.env.STRIPE_SECRET_KEY,
          store: store,
          fetchFn: fetch
        });
      } catch (gateErr) {
        console.error('char gate check failed, allowing request:', gateErr.message);
        gateState = { enforced: false };
      }
    }

    if (gateState.enforced && gateState.blocked) {
      return {
        statusCode: 402,
        headers: CORS,
        body: JSON.stringify({ error: 'free_limit_reached', charUsage: gateState.usage })
      };
    }

    var response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type':            'application/json',
        'x-api-key':               process.env.ANTHROPIC_API_KEY,
        'anthropic-version':       '2023-06-01'
      },
      body: JSON.stringify({
        model:      body.model      || 'claude-sonnet-4-6',
        max_tokens: body.max_tokens || 800,
        system:     body.system     || '',
        messages:   body.messages   || []
      })
    });

    var data = await response.json();

    if (!response.ok) {
      return {
        statusCode: response.status,
        headers: CORS,
        body: JSON.stringify({ error: data })
      };
    }

    // Count this question only after Char answered it (paid members are not counted)
    var usage = gateState.usage || null;
    if (gateState.enforced && !gateState.paid && body.countQuestion === true) {
      try {
        usage = await gate.recordQuestion(store, gateState.key, gateState.count, limit);
      } catch (countErr) {
        console.error('char gate could not record question:', countErr.message);
      }
    }
    if (usage) data.charUsage = usage;

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify(data)
    };

  } catch (err) {
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: err.message })
    };
  }
};
