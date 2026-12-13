var fn = require('../netlify/functions/quiz-results-email'); var re = require('../netlify/lib/results-email'); var f = 0;
function ok(c, n) { console.log((c ? '  ✓ ' : '  ✗ FAIL ') + n); if (!c) f++; }
(async function () {
  var sent = []; var fetchOk = async function (u, o) { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async function () { return { id: 'x' }; } }; };
  var store = (function () { var m = {}; return { get: async function (k) { return m[k] || null; }, setJSON: async function (k, v) { m[k] = v; } }; })();
  var env = { RESEND_KEY: 'rk' };
  function post(o, e) { return fn._handler({ httpMethod: 'POST', body: JSON.stringify(o) }, {}, { fetch: fetchOk, env: e || env, store: store }); }
  var glam = { email: 'A@B.co', firstName: 'Ana', edition: 'fall', track: 'glam', core: 'The Soft Power', moon: 'The High Gloss', rising: 'The Wild Card' };
  var r = await post(glam); ok(JSON.parse(r.body).success && sent.length === 1, 'glam breakdown sends');
  ok(sent[0].to[0] === 'a@b.co' && /Soft Power/.test(sent[0].subject), 'lowercased recipient, subject has archetype');
  ok(/The High Gloss/.test(sent[0].html) && /The Wild Card/.test(sent[0].html) && /Talk to Char/.test(sent[0].html), 'html has trinity + Char button');
  ok(/#email=a%40b\.co/.test(sent[0].html), 'Char link carries email in fragment');
  var skin = await post({ email: 'c@d.co', edition: 'holiday', track: 'skin', core: 'The Clean Slate', moon: 'The Grounded', rising: 'The Glow Ritual' });
  ok(JSON.parse(skin.body).success && /Holiday/.test(sent[1].subject) && /#8A0808/i.test(sent[1].html), 'holiday skin sends in red');
  ok((await post(Object.assign({}, glam, { core: 'The Clean Slate' }))).statusCode === 400, 'skin name on glam track rejected');
  ok((await post(Object.assign({}, glam, { core: '<script>alert(1)</script>' }))).statusCode === 400, 'arbitrary text rejected (cannot inject content)');
  ok((await post(Object.assign({}, glam, { firstName: '<b>x</b>' }))).statusCode === 200 && !/<b>x/.test(sent[sent.length - 1].html), 'name is escaped');
  ok((await post(Object.assign({}, glam, { email: 'nope' }))).statusCode === 400, 'bad email rejected');
  await post(glam); await post(glam); var n = sent.length; var t = await post(glam);
  ok(JSON.parse(t.body).throttled && sent.length === n, 'throttled after 3 per day');
  ok(JSON.parse((await post(glam, {})).body).error === 'not-configured', 'no RESEND_KEY → harmless');
  process.exit(f ? 1 : 0);
})();
