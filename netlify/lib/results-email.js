// netlify/lib/results-email.js
// Builds the emailed "full breakdown" card for a Signature Beauty Test result.
// Content comes ONLY from server-side data (quiz-results-data.js). The browser sends
// archetype names, never HTML, so nobody can use this to send custom text from our domain.

var DATA = require('./quiz-results-data');

var CHAR_URL = 'https://www.tripleeightcreative.com/signatureglam-char';
var QUIZ_URL = 'https://www.tripleeightcreative.com';
var THEME = {
  fall:    { accent: '#8A1952', edition: 'The Fall Edit', label: 'Fall' },
  holiday: { accent: '#8A0808', edition: 'The Holiday Edition', label: 'Holiday' }
};
var INK = '#161112', BRONZE = '#9F5E23', IVORY = '#F7F1EA', ASH = '#86837F';

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function findByName(table, name) {
  var keys = Object.keys(table);
  for (var i = 0; i < keys.length; i++) if (table[keys[i]].name === name) return table[keys[i]];
  return null;
}

// Validates a request and returns the three archetype records, or null.
function resolve(edition, track, core, moon, rising) {
  var set = DATA[edition] && DATA[edition][track];
  if (!set) return null;
  var c = findByName(set, core), m = findByName(set, moon), r = findByName(set, rising);
  return c && m && r ? { core: c, moon: m, rising: r } : null;
}

var SERIF = "Georgia,'Times New Roman',serif";
function kicker(t, color) { return '<div style="font-family:' + SERIF + ';font-size:11px;letter-spacing:3px;text-transform:uppercase;color:' + (color || BRONZE) + ';margin:0 0 8px;">' + esc(t) + '</div>'; }
function para(t) { return '<p style="font-family:' + SERIF + ';font-size:15px;line-height:1.7;color:' + INK + ';margin:0 0 16px;">' + esc(t) + '</p>'; }
function row(label, text) {
  if (!text) return '';
  return '<tr><td style="padding:12px 0;border-top:1px solid #E2C3A3;vertical-align:top;width:110px;font-family:' + SERIF + ';font-size:11px;letter-spacing:2px;text-transform:uppercase;color:' + BRONZE + ';">' + esc(label) + '</td>' +
         '<td style="padding:12px 0;border-top:1px solid #E2C3A3;font-family:' + SERIF + ';font-size:14px;line-height:1.65;color:' + INK + ';">' + esc(text) + '</td></tr>';
}
function trinity(label, rec, accent, showBorrow) {
  return '<tr><td style="padding:14px 0;border-top:1px solid #E2C3A3;">' + kicker(label) +
    '<div style="font-family:' + SERIF + ';font-size:20px;font-weight:bold;color:' + INK + ';">' + esc(rec.name) + '</div>' +
    '<div style="font-family:' + SERIF + ';font-style:italic;font-size:14px;color:' + accent + ';margin:2px 0 8px;">' + esc(rec.tagline) + '</div>' +
    (showBorrow && rec.borrow ? '<div style="font-family:' + SERIF + ';font-size:14px;line-height:1.65;color:' + INK + ';">' + esc(rec.borrow) + '</div>' : '') +
    '</td></tr>';
}

function charLink(p, accentMode) {
  var q = '?name=' + encodeURIComponent(p.firstName || '') + '&core=' + encodeURIComponent(p.r.core.name) +
    '&moon=' + encodeURIComponent(p.r.moon.name) + '&rising=' + encodeURIComponent(p.r.rising.name) + '&status=exploring' +
    (p.edition === 'holiday' ? '&mode=holiday' : '');
  return CHAR_URL + q + '#email=' + encodeURIComponent(p.email);
}

function build(p) {
  // p: { edition, track, firstName, email, r:{core,moon,rising} }
  var T = THEME[p.edition], A = T.accent, c = p.r.core, skin = p.track === 'skin';
  var trackName = skin ? 'Signature Skin' : 'Signature Glam';
  var hi = (p.firstName ? esc(p.firstName) + ', here' : 'Here') + ' is your full breakdown.';

  var details = skin
    ? row('Routine focus', c.routine) + row('Prep', c.prep) + row('Polish', c.polish) + row('Signature', c.sig)
    : row(T.label + ' energy', c.fallEnergy) + row('Prep', c.prep) + row('Polish', c.polish) + row('Signature', c.signature) + row('After hours', c.afterhours);

  var html = '<!doctype html><html><body style="margin:0;padding:0;background:#EFE6DB;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EFE6DB;"><tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:' + IVORY + ';border:1px solid ' + INK + ';">' +
    '<tr><td style="padding:34px 36px 8px;text-align:center;">' +
      '<div style="border-top:2px solid ' + INK + ';height:0;margin-bottom:14px;"></div>' +
      '<div style="font-family:' + SERIF + ';font-size:12px;letter-spacing:5px;text-transform:uppercase;color:' + INK + ';">Triple Eight Creative</div>' +
    '</td></tr>' +
    '<tr><td style="padding:22px 36px 6px;text-align:center;">' + kicker('The Signature Beauty Test · ' + T.edition) +
      '<div style="font-family:' + SERIF + ';font-size:13px;color:' + ASH + ';margin-bottom:14px;">' + hi + '</div>' +
      kicker('Your ' + trackName, A) +
      (skin && c.number ? '<div style="font-family:' + SERIF + ';font-size:13px;color:' + ASH + ';">' + esc(c.number) + '</div>' : '') +
      '<div style="font-family:' + SERIF + ';font-size:34px;line-height:1.1;font-weight:bold;color:' + INK + ';margin:4px 0 8px;">' + esc(c.name) + '</div>' +
      '<div style="font-family:' + SERIF + ';font-style:italic;font-size:17px;color:' + A + ';">' + esc(c.tagline) + '</div>' +
    '</td></tr>' +
    '<tr><td style="padding:20px 36px 4px;">' + para(c.desc) + '</td></tr>' +
    '<tr><td style="padding:0 36px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + details + '</table></td></tr>' +
    '<tr><td style="padding:28px 36px 6px;text-align:center;">' + kicker('Your Beauty Trinity', A) + '</td></tr>' +
    '<tr><td style="padding:0 36px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">' +
      trinity('Sun · Your core', p.r.core, A, false) + trinity('Moon · What you borrow', p.r.moon, A, true) + trinity('Rising · How you show up', p.r.rising, A, true) +
    '</table></td></tr>' +
    '<tr><td style="padding:30px 36px 8px;text-align:center;">' +
      '<a href="' + esc(charLink(p)) + '" style="display:inline-block;background:' + A + ';color:#ffffff;font-family:' + SERIF + ';font-size:12px;letter-spacing:3px;text-transform:uppercase;text-decoration:none;padding:16px 30px;border-radius:10px;">Talk to Char about my results</a>' +
      '<div style="font-family:' + SERIF + ';font-size:13px;color:' + ASH + ';margin-top:12px;">Char is T8C\'s AI beauty advisor.</div>' +
    '</td></tr>' +
    (c.pinterest ? '<tr><td style="padding:10px 36px 0;text-align:center;"><a href="' + esc(c.pinterest) + '" style="font-family:' + SERIF + ';font-size:13px;color:' + A + ';text-decoration:underline;">View your style board</a></td></tr>' : '') +
    '<tr><td style="padding:28px 36px 34px;text-align:center;border-top:0;">' +
      '<div style="font-family:' + SERIF + ';font-size:13px;line-height:1.6;color:' + ASH + ';">Know someone with a signature look?<br><a href="' + QUIZ_URL + '/?source=friend" style="color:' + A + ';">Send them the test</a></div>' +
      '<div style="font-family:' + SERIF + ';font-size:11px;line-height:1.6;color:' + ASH + ';margin-top:18px;">You received this because you took The Signature Beauty Test at tripleeightcreative.com.</div>' +
    '</td></tr></table></td></tr></table></body></html>';

  var text = [
    'TRIPLE EIGHT CREATIVE — The Signature Beauty Test · ' + T.edition, '',
    (p.firstName ? p.firstName + ', here' : 'Here') + ' is your full breakdown.', '',
    'YOUR ' + trackName.toUpperCase() + ': ' + c.name, c.tagline, '', c.desc, '',
    skin ? ['Routine focus: ' + c.routine, 'Prep: ' + c.prep, 'Polish: ' + c.polish, 'Signature: ' + c.sig].join('\n')
         : [T.label + ' energy: ' + c.fallEnergy, 'Prep: ' + c.prep, 'Polish: ' + c.polish, 'Signature: ' + c.signature, 'After hours: ' + c.afterhours].join('\n'), '',
    'YOUR BEAUTY TRINITY',
    'Sun (core): ' + c.name, 'Moon: ' + p.r.moon.name + ' — ' + p.r.moon.borrow, 'Rising: ' + p.r.rising.name + ' — ' + p.r.rising.borrow, '',
    'Talk to Char about your results: ' + charLink(p), '',
    'Send the test to a friend: ' + QUIZ_URL + '/?source=friend'
  ].join('\n');

  var subject = (p.firstName ? p.firstName + ', your ' : 'Your ') + (p.edition === 'holiday' ? 'Holiday ' : '') + trackName + ' breakdown: ' + c.name;
  return { subject: subject, html: html, text: text };
}

module.exports = { resolve: resolve, build: build, THEME: THEME };
