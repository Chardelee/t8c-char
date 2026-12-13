var q=require('../netlify/lib/quiz-tags'); var f=0;
function eq(a,b,n){var ok=JSON.stringify(a)===JSON.stringify(b);console.log((ok?'  ✓ ':'  ✗ FAIL ')+n+(ok?'':' got '+JSON.stringify(a)));if(!ok)f++;}
var P=function(o){return q.buildPlan(o).tags;};
eq(P({track:'glam',page:'/thefalledit'}),['Signature Beauty Test','Signature Glam Test','Source - Seasonal Edit'],'glam on own, seasonal edit');
eq(P({track:'skin',page:'/'}),['Signature Beauty Test','Signature Skin Test','Source - Home Page'],'skin, home page');
eq(P({track:'skin',page:'/studioeight/the-signature-glam-test-your-beauty-blueprint/'}),['Signature Beauty Test','Signature Skin Test','Source - Signature Edit Blog'],'blog page (trailing slash)');
eq(P({track:'glam',page:'/thefalledit',eventMode:'event',eventName:'T8C Pop-Up'}),['Signature Beauty Test','Signature Glam Test','T8C Event','T8C Pop-Up','Source - Seasonal Edit'],'event + specific event');
eq(P({track:'skin',eventMode:'event',eventName:'Hotel Partner',page:'/x'}),['Signature Beauty Test','Signature Skin Test','T8C Event','Hotel Partner'],'hotel event, unknown page → no page tag');
eq(P({track:'glam',eventMode:'event',eventName:'Entering My Villain Era'}),['Signature Beauty Test','Signature Glam Test','T8C Event'],'unlisted event name never becomes a tag');
eq(P({track:'glam',eventMode:'own',eventName:'T8C Pop-Up'}),['Signature Beauty Test','Signature Glam Test'],'own mode ignores event name');
eq(P({track:'glam',source:'T8C Holiday Hub',page:'/'}),['Signature Beauty Test','Signature Glam Test','Source - Home Page','T8C Holiday Hub'],'holiday hub kept');
eq(P({skinType:'Skin Style'}),['Signature Beauty Test','Signature Skin Test'],'old pages (skinType only) still work');
eq(P({skinType:'Signature Glam'}),['Signature Beauty Test','Signature Glam Test'],'old glam pages');
var pl=q.buildPlan({track:'skin',glamType:'The Clean Slate',moon:'The Glow Ritual',rising:'The Grounded'});
eq(pl.fields,{beauty_trinity_core:'The Clean Slate',skin_core:'The Clean Slate',beauty_trinity_moon:'The Glow Ritual',skin_moon:'The Glow Ritual',beauty_trinity_rising:'The Grounded',skin_rising:'The Grounded'},'skin result saved to skin_* (glam_* untouched)');
process.exit(f?1:0);
