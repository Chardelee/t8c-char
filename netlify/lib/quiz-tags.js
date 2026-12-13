// netlify/lib/quiz-tags.js
// Decides which Kit tags + custom fields a quiz submission gets. Pure logic (no network).
//
// Every test taker:   Signature Beauty Test  +  Signature Glam Test OR Signature Skin Test
// At an event:        + T8C Event  + the specific event tag (T8C Pop-Up / Hotel Partner)
// Where they took it: + Source - Home Page / Seasonal Edit / Signature Edit Blog (by page URL)
// Holiday Hub:        + T8C Holiday Hub (when the link carries ?source=T8C Holiday Hub)
// Both tests saved:   glam_core/moon/rising and skin_core/moon/rising (separate), plus the
//                     legacy beauty_trinity_* fields hold the LATEST result.

var MAIN_TAG = 'Signature Beauty Test';
var TRACK_TAGS = { glam: 'Signature Glam Test', skin: 'Signature Skin Test' };
var EVENT_PARENT = 'T8C Event';
var EVENT_TAGS = ['T8C Pop-Up', 'Hotel Partner']; // allowlist: arbitrary text never becomes a tag
var SOURCE_TAGS = ['T8C Holiday Hub'];

// page path (lowercase, no trailing slash) → tag. Add the Winter Edit path here when it goes live.
var PAGE_TAGS = {
  '': 'Source - Home Page',
  '/thefalledit': 'Source - Seasonal Edit',
  '/studioeight/the-signature-glam-test-your-beauty-blueprint': 'Source - Signature Edit Blog'
};

function normPath(p) {
  var s = String(p || '').split('?')[0].split('#')[0].toLowerCase().trim();
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s === '/' ? '' : s;
}

function trackOf(d) {
  var t = String(d.track || '').toLowerCase();
  if (t === 'skin' || t === 'glam') return t;
  if (t === 'makeup') return 'glam';
  // older pasted quiz pages only send skinType
  return /skin/i.test(String(d.skinType || '')) ? 'skin' : 'glam';
}

function buildPlan(d) {
  var track = trackOf(d);
  var tags = [MAIN_TAG, TRACK_TAGS[track]];

  var inEvent = String(d.eventMode || '').toLowerCase() === 'event';
  if (inEvent) {
    tags.push(EVENT_PARENT);
    var ev = EVENT_TAGS.filter(function (n) { return n.toLowerCase() === String(d.eventName || '').trim().toLowerCase(); })[0];
    if (ev) tags.push(ev);
  }

  var pageTag = d.page ? PAGE_TAGS[normPath(d.page)] : null; // no page sent (older pasted quiz) → no page tag
  if (pageTag) tags.push(pageTag);

  var src = SOURCE_TAGS.filter(function (n) { return n.toLowerCase() === String(d.source || '').trim().toLowerCase(); })[0];
  if (src) tags.push(src);

  var fields = {};
  if (d.glamType) { fields.beauty_trinity_core = d.glamType; fields[track + '_core'] = d.glamType; }
  if (d.moon)     { fields.beauty_trinity_moon = d.moon;     fields[track + '_moon'] = d.moon; }
  if (d.rising)   { fields.beauty_trinity_rising = d.rising; fields[track + '_rising'] = d.rising; }
  if (d.source)   fields.sgt_source = d.source;

  return { track: track, tags: tags.filter(function (t, i, a) { return a.indexOf(t) === i; }), fields: fields };
}

module.exports = { buildPlan: buildPlan, normPath: normPath, PAGE_TAGS: PAGE_TAGS, EVENT_TAGS: EVENT_TAGS };
