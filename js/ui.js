// ui.js — the side panel: rulebook list and the manual Arbiter (paste/choose a rule, submit).

import { PRESETS } from './presets.js';
import { summarize, LAW_LOCK_SECONDS, isBlessing, validateRule } from './rules.js';
import { readLaw } from './words.js';
import { COLONIES } from './level.js';

export class UI {
  // onRepeal(id) → { ok, error }
  constructor({ onSubmit, onClearRules, onRepeal }) {
    this.onRepeal = onRepeal;
    this.shown = [];
    setInterval(() => this.tick(), 1000);     // count down the repeal locks
    this.list = document.getElementById('rulebook');
    this.empty = document.getElementById('rulebook-empty');
    this.select = document.getElementById('preset');
    this.input = document.getElementById('rule-json');
    this.status = document.getElementById('status');

    PRESETS.forEach((p, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = p.text;
      this.select.appendChild(opt);
    });
    this.select.addEventListener('change', () => this.loadPreset());
    this.loadPreset();

    // writing a law in plain words, like the phones do
    const words = document.getElementById('arb-words');
    const reading = document.getElementById('arb-read');
    const showReading = () => {
      const text = words.value.trim();
      if (!text) { reading.textContent = 'Type a law; the game shows how it reads it.'; reading.className = 'muted arb-read'; return; }
      const read = readLaw(text);
      if (!read.rule) { reading.textContent = read.hint; reading.className = 'bad arb-read'; return; }
      const check = validateRule(read.rule);
      reading.textContent = 'Reads as: ' + read.understood.join(' → ') + (check.ok ? '' : `. ${check.errors[0]}`);
      reading.className = (check.ok ? 'good' : 'bad') + ' arb-read';
    };
    words.addEventListener('input', showReading);
    showReading();
    const submitWords = () => {
      const read = readLaw(words.value);
      if (!read.rule) { this.setStatus(words.value.trim() ? read.hint : 'Write a law first.', 'bad'); return; }
      this.submit(onSubmit, read.rule).then(() => {
        if (this.status.className === 'good') { words.value = ''; showReading(); }
      });
    };
    document.getElementById('arb-submit').addEventListener('click', submitWords);
    words.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitWords(); });

    document.getElementById('submit').addEventListener('click', () => {
      let raw;
      try {
        raw = JSON.parse(this.input.value);
      } catch (e) {
        this.setStatus('Not valid JSON: ' + e.message, 'bad');
        return;
      }
      this.submit(onSubmit, raw);
    });

    document.getElementById('clear').addEventListener('click', async () => {
      const res = await onClearRules();
      if (res && res.ok === false) this.setStatus(res.error || 'Could not clear the rulebook.', 'bad');
      else this.setStatus('Rulebook cleared.', 'good');
    });
  }

  async submit(onSubmit, raw) {
    {
      const result = await onSubmit(raw);
      if (result.ok) {
        const over = result.overrules && result.overrules.length
          ? ` It overrules Rule ${result.overrules.join(', Rule ')}.`
          : '';
        this.setStatus(`ACCEPTED as Rule ${result.rule.id}.${over}`, 'good');
      } else {
        this.setStatus('REJECTED: ' + result.errors.join(' '), 'bad');
      }
    }
  }

  loadPreset() {
    const p = PRESETS[Number(this.select.value)] || PRESETS[0];
    this.input.value = JSON.stringify(p, null, 2);
  }

  setStatus(msg, kind) {
    this.status.textContent = msg;
    this.status.className = kind || '';
  }

  // overruled: Map(ruleId → { by, colors }) from RuleEngine.overruled()
  renderRules(rules, overruled = new Map()) {
    this.shown = rules;
    this.list.replaceChildren();
    this.empty.style.display = rules.length ? 'none' : 'block';
    for (const r of rules) {
      const li = document.createElement('li');
      li.dataset.id = String(r.id);
      if (isBlessing(r)) li.classList.add('blessing');

      // ✕ repeals this one law — locked for a while after it's added, so it can't be pulled straight back
      const x = document.createElement('button');
      x.className = 'rule-x';
      x.type = 'button';
      x.dataset.id = String(r.id);
      x.addEventListener('click', async () => {
        const res = await this.onRepeal(r.id);
        if (res && !res.ok) this.setStatus(res.error, 'bad');
        else this.setStatus(`Rule ${r.id} has been repealed.`, 'good');
      });
      li.appendChild(x);

      const head = document.createElement('div');
      head.className = 'rule-text';
      head.textContent = `Rule ${r.id}: ${r.text}`;

      const code = document.createElement('div');
      code.className = 'rule-code';
      code.textContent = summarize(r);

      li.append(head, code);

      if (r.author) {
        const by = document.createElement('div');
        by.className = 'rule-author';
        by.textContent = `— proposed by ${r.author.name}`;
        const c = COLONIES.find((x) => x.id === r.author.colony);
        if (c) {
          by.textContent += ` (${c.name})`;
          by.style.color = c.color;
        }
        li.appendChild(by);
      }

      const over = overruled.get(r.id);
      if (over) {
        li.classList.add('overruled');
        const note = document.createElement('div');
        note.className = 'rule-note';
        note.textContent = `Overruled by Rule ${over.by} (${over.colors.join(', ')})`;
        li.appendChild(note);
      }
      this.list.appendChild(li);
    }
    this.tick();
  }

  // Each ✕ shows how long until its law can be repealed.
  tick() {
    const now = Date.now();
    for (const x of this.list.querySelectorAll('.rule-x')) {
      const r = this.shown.find((q) => String(q.id) === x.dataset.id);
      if (!r) continue;
      const left = Math.max(0, Math.ceil(LAW_LOCK_SECONDS - (now - r.addedAt) / 1000));
      // the host may repeal at any time; the countdown shows when players will be able to
      x.disabled = false;
      x.textContent = left > 0 ? `✕ 🔒${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : '✕';
      x.title = left > 0 ? 'Repeal this law (players can repeal it once the lock runs out)' : 'Repeal this law';
    }
  }

  flash(id) {
    const li = this.list.querySelector(`li[data-id="${id}"]`);
    if (!li) return;
    li.classList.remove('flash');
    void li.offsetWidth;              // restart the CSS animation
    li.classList.add('flash');
  }
}
