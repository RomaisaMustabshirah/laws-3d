// filter.js — keeps names and announced laws clean. Server only: never sent to browsers.
//
// It catches the usual tricks: capitals, l33t (sh1t, @ss), stretched letters (fuuuck),
// letters spaced out (f u c k, f.u.c.k) and look-alike characters. Words are matched whole,
// so "class", "passage" or "push it" are fine; a few roots are matched inside longer words.

// whole words
const WORDS = `
  fuck fucks fucked fucker fuckers fucking fuk fck fcuk fuq wtf stfu
  shit shits shitty shithead shitface bullshit chod chodu
  bitch bitches bitchy
  cunt cunts cunty
  dick dicks dickhead cock cocks pussy pussies
  ass asses asshole assholes arse arsehole jackass dumbass
  bastard bastards whore whores slut sluts hoe hoes
  porn porno nude nudes sex sexy horny boobs tits titties penis vagina
  rape raped raping rapist molest
  nigger niggers nigga niggas negro
  fag fags faggot faggots tranny retard retards retarded
  chink chinks spic spics kike kikes paki pakis gook
  kys

  bc mc bsdk bkl mkc
  chutiya chutiye chutia chootiya chutiyapa
  gandu gaandu gaand gaandu
  harami haramkhor haramzada haramzadi
  kamina kamine kameena kameeni kanjar kanjri kanjari
  kutti kuttiya randi randwa lund lunn lulli
  bhosda bhosdi bhosdike bhosadi
  bhadwa bhadwe bhadwi dalla dallay dalle chinal
  tatte tattay
`;

// roots that are never innocent, wherever they appear in a word
// (not "shit": Shital and Sheetal are names; not "chod": Chodhry is one too)
const ROOTS = ['fuck', 'nigg', 'fagg', 'enchod', 'archod', 'bhosd', 'chutiy', 'haramzad', 'motherf', 'bitch', 'whore'];

// phrases, after the text is boiled down to plain words
const PHRASES = ['teri maa', 'teri ma', 'maa ki', 'behen ki', 'bhen ki', 'maa chod', 'kill yourself'];

const LEET = { 0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l' };

const squeeze = (w) => w.replace(/(.)\1+/g, '$1');      // fuuuck → fuck, faggot → fagot
const BAD = new Set();
for (const w of WORDS.split(/\s+/).filter(Boolean)) {
  BAD.add(w);
  BAD.add(squeeze(w));
}

function plain(text) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')    // é → e
    .normalize('NFKC').toLowerCase()
    .replace(/\p{Cf}/gu, '')                              // invisible characters
    .replace(/[0-9@$!|+€£]/g, (c) => LEET[c] || c)
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

function badToken(t) {
  if (!t) return false;
  const s = squeeze(t);
  if (BAD.has(t) || BAD.has(s)) return true;
  return ROOTS.some((r) => t.includes(r) || s.includes(squeeze(r)));
}

// true if the text has something the game won't show
export function isRude(text) {
  const words = plain(text).split(' ').filter(Boolean);
  // f u c k / f.u.c.k: runs of single letters are read as one word
  const tokens = [];
  let run = '';
  for (const w of words) {
    if (w.length === 1) { run += w; continue; }
    if (run) { tokens.push(run); run = ''; }
    tokens.push(w);
  }
  if (run) tokens.push(run);
  if (tokens.some(badToken)) return true;
  const joined = ` ${words.join(' ')} `;
  return PHRASES.some((p) => joined.includes(` ${p} `));
}
