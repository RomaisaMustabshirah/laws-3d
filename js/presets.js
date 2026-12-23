// presets.js — the ready-made laws players can pick from.

export const PRESETS = [
  { text: 'Gravity is halved.', when: 'always', target: 'world', do: { gravity: 0.5 }, for: 'permanent' },
  { text: 'Red is lava.', when: 'always', target: 'tiles', do: { becomes: { red: 'lava' } }, for: 'permanent' },
  { text: 'Every jump costs you a part of yourself.', when: 'jump', target: 'runner', do: { size: 0.85 }, for: 'permanent' },
  { text: "The leader's gravity doubles.", when: 'always', target: 'runner', do: { gravity: 2 }, for: 'permanent', who: 'leader' },
  { text: 'Jumping while on red kills you.', when: 'jump', target: 'runner', do: { kill: true }, for: 'permanent', while: 'on:red' },
  { text: 'Stand on blue for 2 seconds and you can almost fly.', when: 'standstill:2', target: 'runner', do: { gravity: 0.35 }, for: 4, while: 'on:blue' },
  { text: 'Every 30 seconds, everyone but me slows down for 8.', when: 'every:30', target: 'runner', do: { speed: 0.6 }, for: 8, who: 'others' },
  { text: 'It rains lava on blue.', when: 'always', target: 'world', do: { rain: 'blue' }, for: 'permanent' },
  { text: 'Every 20 seconds, everyone in Teal territory freezes for 3.', when: 'every:20', target: 'runner', do: { freeze: true }, for: 3, while: 'zone:2' },
  { text: 'Whoever stands still for three seconds becomes stone.', when: 'standstill:3', target: 'runner', do: { kill: true }, for: 'permanent' },
  { text: 'Every 10 seconds, left becomes right for 4 seconds.', when: 'every:10', target: 'runner', do: { reverse: true }, for: 4 },
  { text: 'Blue remembers how to bounce.', when: 'always', target: 'tiles', do: { becomes: { blue: 'bouncy' } }, for: 'permanent' },
  { text: 'Touching green makes you fast, briefly.', when: 'touch:green', target: 'runner', do: { speed: 1.8 }, for: 3 },
  { text: 'Every 15 seconds, the sky and the floor trade places.', when: 'every:15', target: 'world', do: { gravity: -1 }, for: 5 },
  { text: 'The lights go out.', when: 'always', target: 'world', do: { dark: true }, for: 'permanent' },
  { text: 'Green is only a memory.', when: 'always', target: 'tiles', do: { becomes: { green: 'ghost' } }, for: 'permanent' },
  { text: 'Every landing makes you heavier.', when: 'land', target: 'runner', do: { jump: 0.92 }, for: 'permanent' },
  { text: 'Gray is ice.', when: 'always', target: 'tiles', do: { becomes: { gray: 'ice' } }, for: 'permanent' },

  // ---- Stage 2 effects ----
  { text: 'A wind blows from the west, forever.', when: 'always', target: 'world', do: { wind: 1.2 }, for: 'permanent' },
  { text: 'Every 8 seconds, a gale for 3 seconds.', when: 'every:8', target: 'world', do: { wind: -2.5 }, for: 3 },
  { text: 'Blue no longer stays where it is put.', when: 'always', target: 'tiles', do: { becomes: { blue: 'drift' } }, for: 'permanent' },
  { text: 'A fog rolls in and never leaves.', when: 'always', target: 'world', do: { fog: true }, for: 'permanent' },
  { text: 'Touching green turns the world upside down for 4 seconds.', when: 'touch:green', target: 'world', do: { invert: true }, for: 4 },
  { text: 'Whoever touches red is sent home.', when: 'touch:red', target: 'runner', do: { restart: true }, for: 'permanent' },
  { text: 'Whoever lingers for four seconds is sent home.', when: 'standstill:4', target: 'runner', do: { restart: true }, for: 'permanent' },

  // ---- cursed spirits ----
  { text: 'A wraith hunts whoever runs.', when: 'always', target: 'world', do: { spawn: 'wraith' }, for: 'permanent' },
  { text: 'Every 15 seconds, a sentinel rises ahead.', when: 'every:15', target: 'world', do: { spawn: 'sentinel' }, for: 'permanent' },
  { text: 'Touching blue wakes a spitter for 12 seconds.', when: 'touch:blue', target: 'world', do: { spawn: 'spitter' }, for: 12 },
  { text: 'Whoever stands still for two seconds is noticed.', when: 'standstill:2', target: 'world', do: { spawn: 'wraith' }, for: 8 },

  // ---- blessings: laws that help every runner ----
  { text: 'Every stage opens with a ward: eight seconds no law can touch you.', when: 'always', target: 'runner', do: { ward: true }, for: 8 },
  { text: 'A brief grace at the start of every stage.', when: 'always', target: 'runner', do: { ward: true }, for: 4 },
  { text: 'Every 30 seconds, the spirits are banished.', when: 'every:30', target: 'world', do: { banish: true }, for: 'permanent' },
  { text: 'Red is only stone again.', when: 'always', target: 'tiles', do: { becomes: { red: 'solid' } }, for: 'permanent' },

  // ---- a contradiction: add "Red is lava." first, then this one overrules it ----
  { text: 'Red is merciful: it bounces instead.', when: 'always', target: 'tiles', do: { becomes: { red: 'bouncy' } }, for: 'permanent' },
];
