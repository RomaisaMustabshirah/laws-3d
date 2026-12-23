// words.js — read a law written in plain words.
//
// "Every 10 seconds, red turns to lava for 5 seconds."  →  { when: 'every:10', do: { becomes: { red: 'lava' } }, for: 5 }
//
// It looks for three parts, in any order:
//   when     always (default) · when you jump · when you land · standing still for N seconds ·
//            every N seconds · touching <color>
//   what     colors turning into lava / ice / bouncy / ghost / drift / stone · gravity, speed, jump, size
//            going up or down · wind · darkness · fog · upside down · left and right swapped ·
//            dying · being sent home · summoning a wraith / spitter / sentinel · a ward · banishing spirits
//   how long for N seconds (default: forever)
//   who      everyone (default) · the leader · Amber / Violet / Teal runners · everyone but me
//   where    while on <color> · jumping from <color> · standing on <color> for N seconds ·
//            in Amber / Violet / Teal territory
//   also     lava raining on <color> · freezing
// readLaw() returns { rule, understood: [plain-English parts] } or { rule: null, hint }.
// The rule then goes through validateRule() like any other law.

import { COLORS } from './level.js';

const NUMBER_WORDS = {
  one: 1, a: 1, an: 1, two: 2, twice: 2, double: 2, three: 3, thrice: 3, triple: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  thirty: 30, half: 0.5,
};
const NUM = '(\\d+(?:\\.\\d+)?|' + Object.keys(NUMBER_WORDS).join('|') + ')';
const SEC = '(?:seconds?|secs?|s)\\b';

function num(word) {
  if (word === undefined) return null;
  const n = Number(word);
  return Number.isFinite(n) ? n : NUMBER_WORDS[word] ?? null;
}

// color words: "grey" is gray, "stone"/"rock" mean solid
const COLOR_RE = new RegExp('\\b(' + [...COLORS, 'grey'].join('|') + ')\\b', 'g');
const C = '(gray|grey|red|blue|green)';
const colorOf = (w) => (w === 'grey' ? 'gray' : w);
const COLONY_IDS = { amber: 0, violet: 1, teal: 2 };
const BEHAVIOUR_WORDS = [
  [/\blava\b|\bburns?\b|\bfire\b|\bmolten\b/, 'lava'],
  [/\bice\b|\bicy\b|\bslippery\b|\bslides?\b|\bfrozen\b/, 'ice'],
  [/\bbounc\w*|\btrampoline\b|\bspring\w*/, 'bouncy'],
  [/\bghosts?\b|\bvanish\w*|\bdisappear\w*|\binvisible\b|\bmemory\b|\bnot there\b|\bgone\b/, 'ghost'],
  [/\bdrift\w*|\bmov(e|es|ing)\b|\bfloat\w*|\bwander\w*/, 'drift'],
  [/\bsolid\b|\bstone\b|\brock\b|\bnormal\b|\bsafe\b|\bground\b/, 'solid'],
];

// "doubles", "x2", "halves" …  → multiplier; up/down words → a default
function multiplier(s, upDefault, downDefault) {
  const times = s.match(new RegExp('(?:x|×|times\\s*|by\\s*)' + NUM + '|' + NUM + '\\s*(?:x|×|times)\\b'));
  if (times) {
    const n = num(times[1] ?? times[2]);
    if (n) return n;
  }
  if (/\bdoubl\w*|\btwice\b/.test(s)) return 2;
  if (/\btripl\w*|\bthrice\b/.test(s)) return 3;
  if (/\bhalv\w*|\bhalf\b/.test(s)) return 0.5;
  if (/\b(heav\w*|strong\w*|high\w*|fast\w*|quick\w*|big\w*|grow\w*|more|up|increas\w*|rais\w*|giant)\b/.test(s)) return upDefault;
  if (/\b(light\w*|weak\w*|low\w*|slow\w*|small\w*|shrink\w*|tiny|less|down|decreas\w*|reduc\w*)\b/.test(s)) return downDefault;
  return null;
}

export function readLaw(textIn) {
  const text = String(textIn || '').trim();
  const s = ' ' + text.toLowerCase().replace(/[“”"’']/g, '').replace(/\s+/g, ' ') + ' ';
  const said = [];          // what we understood, in plain words
  let when = 'always';
  let whenSaid = 'always';
  let dur = 'permanent';
  const doo = {};
  let target = 'runner';

  let rest = s;
  let m;
  let who = 'all';
  let whoSaid = '';
  let onColor = null;

  // ---------------- where: in a colony's territory ("everyone in Teal territory freezes")
  let zone = null;
  if ((m = rest.match(/\b(?:everyone|everybody|all(?: the)?(?: runners| players)?|runners|players|anyone|whoever is)?\s*(?:on|in|inside|standing in|standing on)\s+(?:the\s+)?(amber|violet|teal)(?:s)?\s+(?:territory|territories|land|lands|ground|islands?|zone|side)\b/))) {
    zone = COLONY_IDS[m[1]];
    rest = rest.replace(m[0], ' ');
  }

  // ---------------- lava rain: "it rains lava on blue", "lava falls on red"
  let rainOn = null;
  if ((m = rest.match(new RegExp('\\b(?:it\\s+)?(?:rains?|raining|pours?|pouring|showers?)\\s+(?:lava|fire|magma|molten \\w+)\\s+(?:down\\s+)?(?:on|onto|over|upon)\\s+(?:the\\s+|every\\s+|all\\s+)?' + C + '\\b')))
      || (m = rest.match(new RegExp('\\b(?:lava|fire|magma)(?:\\s+rain)?\\s+(?:rains?|raining|falls?|falling|pours?|pouring|drops?|dropping|showers?)?\\s*(?:down\\s+)?(?:on|onto|over|upon)\\s+(?:the\\s+|every\\s+|all\\s+)?' + C + '\\b')))) {
    if (/rain|fall|pour|drop|shower/.test(m[0])) {
      rainOn = colorOf(m[1]);
      rest = rest.replace(m[0], ' ');
    }
  }

  // ---------------- who it's aimed at (taken out first, so "runners" isn't read as running speed)
  if ((m = rest.match(/\b(?:everyone|everybody|all(?: the)?(?: runners| players)?|every runner|all runners)\s+(?:but|except|apart from|other than|besides)\s+me\b|\b(?:everyone|everybody) else\b|\bother runners\b|\bthe others\b/))) {
    who = 'others';
    whoSaid = 'everyone but you';
    rest = rest.replace(m[0], ' ');
  } else if ((m = rest.match(/\b(?:the\s+)?leaders?\b|\bwhoever (?:is )?(?:in )?first(?: place)?\b|\bwhoever leads\b|\bfirst place\b|\bwhoever is winning\b/))) {
    who = 'leader';
    whoSaid = 'only the leader';
    rest = rest.replace(m[0], ' ');
  } else if ((m = rest.match(/\b(amber|violet|teal)(?:\s+(?:runners?|players?|colony|colonists?|team|side))?\b/))) {
    who = `colony:${COLONY_IDS[m[1]]}`;
    whoSaid = `only ${m[1][0].toUpperCase() + m[1].slice(1)} runners`;
    rest = rest.replace(m[0], ' ');
  }

  // ---------------- where: "standing on blue for 2 seconds", "jumping while on red", "while on green"
  let standOn = null;
  if ((m = rest.match(new RegExp('\\b(?:stand\\w*|stay\\w*|wait\\w*|linger\\w*)(?:\\s+still)?\\s+on\\s+(?:the\\s+|a\\s+)?' + C + '\\s+for\\s+' + NUM + '\\s*' + SEC)))) {
    onColor = colorOf(m[1]);
    standOn = num(m[2]);
    rest = rest.replace(m[0], ' ');
  } else if ((m = rest.match(new RegExp('\\b(jump\\w*|leap\\w*)\\s+(?:while\\s+|when\\s+)?(?:you(?:re| are)\\s+|standing\\s+)?(?:on|from|off)\\s+(?:the\\s+|a\\s+)?' + C + '\\b')))) {
    onColor = colorOf(m[2]);
    rest = rest.replace(m[0], ' when jumping ');
  } else if ((m = rest.match(new RegExp('\\b(?:while|whilst|as long as|when(?:ever)?)\\s+(?:you(?:re| are)\\s+|standing\\s+|you stand\\s+|runners? (?:is |are )?)?on\\s+(?:the\\s+|a\\s+)?' + C + '\\b')))) {
    onColor = colorOf(m[1]);
    rest = rest.replace(m[0], ' ');
  }
  // "stands still for 4 seconds" is a trigger, not a duration: read it first
  const stillRe = new RegExp('\\b(?:stand\\w*|stay\\w*|stop\\w*|wait\\w*|linger\\w*|idle)\\b(?:\\s+still)?\\s+(?:for\\s+)?' + NUM + '\\s*' + SEC);
  const still = rest.match(stillRe);
  if (still) rest = rest.replace(still[0], ' ');

  // ---------------- how long: "for 5 seconds", "for a while" (strip it so its number isn't reused)
  const forM = rest.match(new RegExp('\\b(?:for|lasting)\\s+' + NUM + '\\s*' + SEC));
  if (forM) {
    dur = num(forM[1]);
    rest = rest.replace(forM[0], ' ');
  } else if (/\bfor a (while|moment|bit)\b|\bbriefly\b|\bfor a few seconds\b/.test(rest)) {
    dur = 5;
    rest = rest.replace(/\bfor a (while|moment|bit)\b|\bbriefly\b|\bfor a few seconds\b/, ' ');
  }

  // ---------------- when
  if (standOn !== null) {
    when = `standstill:${standOn}`;
    whenSaid = `standing on ${onColor} for ${standOn} seconds`;
  } else if (still) {
    when = `standstill:${num(still[1])}`;
    whenSaid = `standing still for ${num(still[1])} seconds`;
  } else if ((m = rest.match(new RegExp('\\bevery\\s+' + NUM + '\\s*' + SEC)))) {
    when = `every:${num(m[1])}`;
    whenSaid = `every ${num(m[1])} seconds`;
    rest = rest.replace(m[0], ' ');
  } else if (/\bevery (few )?seconds?\b/.test(rest)) {
    when = 'every:5';
    whenSaid = 'every 5 seconds';
    rest = rest.replace(/\bevery (few )?seconds?\b/, ' ');
  } else if (/\b(stands? still|standing still|stops? moving|stay\w* still|linger\w*|idle)\b/.test(rest)) {
    when = 'standstill:3';
    whenSaid = 'standing still for 3 seconds';
    rest = rest.replace(/\b(stands? still|standing still|stops? moving|stay\w* still|linger\w*|idle)\b/, ' ');
  } else if (/\b(jumps?|jumping|leaps?|leaping)\b/.test(rest) && /\b(when|whenever|each time|every time|whoever|if|anyone who|on)\b[^.]*\b(jumps?|jumping|leaps?|leaping)\b/.test(rest)
             && !/\bjump\w*\s+(higher|lower|power|height|stronger|weaker|x|×|\d)/.test(rest)) {
    when = 'jump';
    whenSaid = 'when you jump';
    rest = rest.replace(/\b(jumps?|jumping|leaps?|leaping)\b/, ' ');
  } else if (/\b(lands?|landing)\b/.test(rest)) {
    when = 'land';
    whenSaid = 'when you land';
    rest = rest.replace(/\b(lands?|landing)\b/, ' ');
  } else if ((m = rest.match(/\b(?:touch\w*|step\w* on|stand\w* on|land\w* on|tread\w* on|walk\w* on)\s+(?:the\s+|a\s+|any\s+)?(gray|grey|red|blue|green)\b/))) {
    // "touching red kills" — but "red turns to lava" is a color law, handled below
    const c = m[1] === 'grey' ? 'gray' : m[1];
    when = `touch:${c}`;
    whenSaid = `touching ${c}`;
    rest = rest.replace(m[0], ' ');
  }

  // ---------------- what
  const add = (k, v, plain) => {
    if (k in doo) return;
    doo[k] = v;
    said.push(plain);
  };

  // colors turning into something
  const colors = [...new Set([...rest.matchAll(COLOR_RE)].map((x) => (x[1] === 'grey' ? 'gray' : x[1])))];
  if (colors.length) {
    const beh = BEHAVIOUR_WORDS.find(([re]) => re.test(rest));
    if (beh) {
      doo.becomes = {};
      for (const c of colors) doo.becomes[c] = beh[1];
      said.push(`${colors.join(' and ')} ${colors.length > 1 ? 'become' : 'becomes'} ${beh[1] === 'solid' ? 'plain ground' : beh[1]}`);
      target = 'tiles';
    }
  }

  // the runner and the world
  if (/\bgravit\w*|\bheav(y|ier)\b|\bweigh\w*/.test(rest)) {
    if (/\b(revers\w*|flip\w*|upside|inverts?|negative|fall up|falls up)\b/.test(rest) && /\bgravit/.test(rest)) {
      add('gravity', -1, 'gravity flips');
    } else {
      const x = multiplier(rest.replace(/\bheav(y|ier)\b/, 'heavier'), 2, 0.5);
      if (x) add('gravity', x, `gravity ×${x}`);
      else if (/\bheav(y|ier)\b/.test(rest)) add('gravity', 1.6, 'gravity ×1.6');
    }
  }
  if (/\bfl(y|ies|ying|ight)\b|\bsoar\w*|\bweightless\b/.test(rest)) add('gravity', 0.35, 'you can almost fly (gravity ×0.35)');
  if (/\bspeed\b|\bfast\w*|\bslow\w*|\bquick\w*|\brun\w*\b/.test(rest)) {
    const x = multiplier(rest, 1.6, 0.6);
    if (x) add('speed', x, `speed ×${x}`);
  }
  if (/\bjump\w*\s+(higher|lower|power|height|stronger|weaker|x|×|\d)|\b(higher|lower|stronger|weaker) jumps?\b|\bjump power\b/.test(rest)) {
    const x = multiplier(rest, 1.5, 0.6);
    if (x) add('jump', x, `jump ×${x}`);
  }
  // "grows heavier" is about weight, not size
  if (/\b(shrink\w*|bigger|smaller|giant|tiny|size)\b/.test(rest)
      || /\bgrow\w*\b(?!\s+(heav|light|fast|slow|strong|weak|quick|tired|dark|cold))/.test(rest)) {
    const x = multiplier(rest, 1.5, 0.6);
    if (x) add('size', x, `size ×${x}`);
  }
  if (/\bwind\b|\bgust\w*|\bblow\w*|\bstorm\b/.test(rest)) {
    const x = multiplier(rest, 2, 1) || 1.5;
    const sign = /\b(left|west|back\w*)\b/.test(rest) ? -1 : 1;
    add('wind', sign * Math.min(4, x), `a wind blows (${sign * Math.min(4, x)})`);
    target = 'world';
  }
  if (/\b(dark\w*|lights? (go|goes|went) out|night|blind\w*|black)\b/.test(rest)) { add('dark', true, 'the lights go out'); target = 'world'; }
  if (/\b(fog\w*|mist\w*|haze)\b/.test(rest)) { add('fog', true, 'fog rolls in'); target = 'world'; }
  if (/\bupside down\b|\b(world|sky|screen) (flips|turns|inverts)\b/.test(rest)) { add('invert', true, 'the world turns upside down'); target = 'world'; }
  if (/\b(left|right)\b[^.]*\b(swap\w*|switch\w*|revers\w*|becomes?|flip\w*|opposite)\b|\b(controls?|steering)\b[^.]*\b(revers\w*|swap\w*|flip\w*|backwards|opposite)\b|\bmirror\w*/.test(rest)) {
    add('reverse', true, 'left and right swap');
  }

  if (rainOn) { add('rain', rainOn, `lava rains on ${rainOn}`); target = 'world'; }
  if (/\bfr(?:eeze|eezes|eezing|oze|ozen)\b|\bcan(?:no|)?t move\b|\bparaly\w*|\bstuck in place\b|\bstand frozen\b/.test(rest)) {
    add('freeze', true, 'frozen: no moving or jumping');
  }

  // spirits
  if (/\bwraith\w*|\bhunt\w*|\bchas\w*/.test(rest)) { add('spawn', 'wraith', 'a Grade 1 Wraith is summoned'); target = 'world'; }
  else if (/\bspitter\w*|\bspit\w*|\borbs?\b/.test(rest)) { add('spawn', 'spitter', 'a Grade 2 Spitter is summoned'); target = 'world'; }
  else if (/\bsentinel\w*|\bguard\w*/.test(rest)) { add('spawn', 'sentinel', 'a Grade 3 Sentinel is summoned'); target = 'world'; }

  // blessings
  if (/\bward\w*|\bprotect\w*|\bshield\w*|\bimmun\w*|\binvincib\w*|\bgrace\b/.test(rest)) { add('ward', true, 'a ward: no law can kill you'); }
  if (/\bbanish\w*|\bexorcis\w*|\bspirits? (vanish|leave|flee|are gone)|\bno spirits\b|\bclear\w* the spirits\b/.test(rest)) { add('banish', true, 'every spirit is banished'); target = 'world'; }

  // death and home (only if nothing protective was asked for)
  if (!doo.ward && /\b(dies?|death|dead|kill\w*|perish\w*|struck down|strikes? down|destroy\w*)\b/.test(rest)) add('kill', true, 'the runner dies');
  if (!doo.ward && /\b(sent home|send\w*(?: \w+)? home|back to (the )?start|restart\w*|start over|home again|returns? home)\b/.test(rest)) add('restart', true, 'the runner is sent home');

  if (!Object.keys(doo).length) {
    return {
      rule: null,
      hint: 'I couldn\'t read a law in that yet. Try words like: "red is lava", "gravity doubles", '
        + '"whoever jumps dies", "every 10 seconds the lights go out", "a wraith hunts the runners", '
        + '"touching blue sends you home", "for 5 seconds".',
    };
  }

  if (doo.ward) dur = dur === 'permanent' ? 5 : dur;
  // a freeze needs a when and a length: if none was given, every 20 seconds for 3
  if (doo.freeze) {
    if (dur === 'permanent') dur = 3;
    if (when === 'always') { when = 'every:20'; whenSaid = 'every 20 seconds'; }
  }
  if (zone !== null && !onColor) onColor = null;
  const rule = { text: text.slice(0, 100), when, target, do: doo, for: dur };
  if (who !== 'all') rule.who = who;
  if (onColor) rule.while = `on:${onColor}`;
  else if (zone !== null) rule.while = `zone:${zone}`;
  const zoneName = zone !== null ? ['Amber', 'Violet', 'Teal'][zone] : null;
  let whenPart = whenSaid === 'always' ? (doo.ward ? 'at the start of every stage' : 'always') : whenSaid;
  if (onColor && standOn === null) whenPart = whenSaid === 'always' ? `while on ${onColor}` : `${whenSaid} while on ${onColor}`;
  else if (zoneName) whenPart = whenSaid === 'always' ? `while in ${zoneName} territory` : `${whenSaid}, for whoever is in ${zoneName} territory`;
  const parts = [whenPart, said.join(', ')];
  if (whoSaid) parts.unshift(whoSaid);
  if (dur !== 'permanent') parts.push(`for ${dur} seconds`);
  else parts.push('forever');
  return { rule, understood: parts };
}
