'use strict';

// Boss Fight engine for a GitHub profile README.
// No dependencies. Runs inside a GitHub Action when someone opens an
// issue titled "attack:<move>".

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const REPO = process.env.GITHUB_REPOSITORY || 'Enzoceon/Enzoceon';
const OWNER = REPO.split('/')[0];
const TITLE = (process.env.ISSUE_TITLE || '').trim();
const RAW_USER = (process.env.ISSUE_USER || '').trim();

const ROOT = process.cwd();
const STATE_PATH = path.join(ROOT, 'boss', 'state.json');
const SVG_PATH = path.join(ROOT, 'boss', 'boss.svg');
const README_PATH = path.join(ROOT, 'README.md');
const RESULT_PATH = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'boss-result.md');

const COOLDOWN_SECONDS = 20;
const CRIT_CHANCE = 10; // percent

const ATTACKS = {
  slash: { label: 'Slash', min: 8, max: 14, miss: 0 },
  fireball: { label: 'Fireball', min: 2, max: 26, miss: 0 },
  vibe: { label: 'Vibe Check', min: 20, max: 40, miss: 50 },
};

const BOSSES = [
  { name: 'The Merge Conflict', hp: 100, color: '#ff4d6d', accent: '#7a1030', tag: '<<<<<<< HEAD  =======  >>>>>>> main' },
  { name: 'The Infinite Loop', hp: 130, color: '#8b5cf6', accent: '#3b1d8a', tag: 'while (true) { suffer(); }' },
  { name: 'The Memory Leak', hp: 160, color: '#22c55e', accent: '#0f5a2a', tag: 'it only ever gets bigger' },
  { name: 'Legacy Code Golem', hp: 190, color: '#f59e0b', accent: '#7a4a00', tag: 'nobody knows how it works' },
  { name: 'The Null Pointer', hp: 220, color: '#38bdf8', accent: '#0b4a6e', tag: 'cannot read properties of undefined' },
  { name: 'Dependency Hell', hp: 250, color: '#ec4899', accent: '#7a1650', tag: 'node_modules weighs 4 GB' },
  { name: 'The 3AM Prod Bug', hp: 280, color: '#ef4444', accent: '#7a1111', tag: 'works fine on my machine' },
];

// ---------- helpers ----------

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function randInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

function bossFor(round) {
  const i = (round - 1) % BOSSES.length;
  const cycle = Math.floor((round - 1) / BOSSES.length);
  const def = BOSSES[i];
  return { def, maxHp: Math.round(def.hp * (1 + 0.25 * cycle)) };
}

function freshState() {
  const b = bossFor(1);
  return {
    rev: 0,
    round: 1,
    hp: b.maxHp,
    maxHp: b.maxHp,
    prevHp: b.maxHp,
    totalHits: 0,
    fighters: {},
    cooldowns: {},
    lastHit: null,
    lastKill: null,
    hall: [],
    log: [],
  };
}

function loadState() {
  try {
    return Object.assign(freshState(), JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')));
  } catch (e) {
    return freshState();
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

// ---------- game logic ----------

function rollAttack(atk) {
  if (atk.miss && crypto.randomInt(0, 100) < atk.miss) {
    return { damage: 0, crit: false, miss: true };
  }
  let damage = randInt(atk.min, atk.max);
  const crit = crypto.randomInt(0, 100) < CRIT_CHANCE;
  if (crit) damage *= 2;
  return { damage, crit, miss: false };
}

function applyAttack(state, key, now) {
  const user = /^[A-Za-z0-9-]{1,39}$/.test(RAW_USER) ? RAW_USER : 'mystery-fighter';

  if (!Object.prototype.hasOwnProperty.call(ATTACKS, key)) {
    return { changed: false, message: 'That attack does not exist. Use the buttons on the profile page.' };
  }
  const atk = ATTACKS[key];

  for (const [u, t] of Object.entries(state.cooldowns)) {
    if (now - Date.parse(t) > 3600 * 1000) delete state.cooldowns[u];
  }
  const last = state.cooldowns[user] ? Date.parse(state.cooldowns[user]) : 0;
  const waitMs = COOLDOWN_SECONDS * 1000 - (now - last);
  if (waitMs > 0) {
    return {
      changed: false,
      message: `Easy there, ${user}. Your weapon is recharging. Try again in ${Math.ceil(waitMs / 1000)}s.`,
    };
  }

  state.cooldowns[user] = new Date(now).toISOString();
  state.lastKill = null;

  const bossName = bossFor(state.round).def.name;
  const roll = rollAttack(atk);

  state.prevHp = state.hp;
  state.hp = Math.max(0, state.hp - roll.damage);
  state.totalHits += 1;

  const f = state.fighters[user] || { damage: 0, hits: 0, kills: 0 };
  f.damage += roll.damage;
  f.hits += 1;
  state.fighters[user] = f;

  state.lastHit = { user, attack: atk.label, damage: roll.damage, crit: roll.crit, miss: roll.miss };
  state.log.unshift(
    `${user} used ${atk.label}: ${roll.miss ? 'missed' : (roll.crit ? 'CRIT ' : '') + '-' + roll.damage}`
  );
  state.log = state.log.slice(0, 5);

  let message = roll.miss
    ? `${user} used ${atk.label} on ${bossName} and missed. The vibes were off.`
    : `${user} used ${atk.label} on ${bossName} and dealt ${roll.damage} damage${roll.crit ? ' (CRITICAL HIT!)' : ''}.`;

  if (state.hp <= 0) {
    f.kills += 1;
    state.hall.unshift({ round: state.round, boss: bossName, by: user });
    state.hall = state.hall.slice(0, 5);
    state.lastKill = { boss: bossName, by: user };
    state.round += 1;
    const next = bossFor(state.round);
    state.maxHp = next.maxHp;
    state.hp = next.maxHp;
    state.prevHp = next.maxHp;
    message += `\n\n${bossName} has been SLAIN by ${user}! A new boss appears: ${next.def.name} (${next.maxHp} HP).`;
  } else {
    message += `\n\n${bossName} has ${state.hp}/${state.maxHp} HP left.`;
  }

  message += `\n\nSee the fight: https://github.com/${OWNER}`;
  return { changed: true, message };
}

// ---------- rendering: SVG ----------

function renderSvg(state) {
  const { def } = bossFor(state.round);
  const ratio = Math.max(0.0001, state.hp / state.maxHp);
  const prevRatio = Math.max(0.0001, state.prevHp / state.maxHp);
  const drainStart = (prevRatio / ratio).toFixed(4);
  const BAR_W = 360;
  const fillW = Math.max(6, BAR_W * ratio).toFixed(1);
  const barColor = ratio > 0.5 ? '#00e5ff' : ratio > 0.25 ? '#f5b301' : '#ff4d6d';
  const pct = Math.max(1, Math.round(ratio * 100));
  const rage = ratio <= 0.25;

  const h = state.lastHit;
  let floatText = '';
  let floatColor = '#ff6b81';
  if (h) {
    floatText = h.miss ? 'MISS' : h.crit ? `CRIT -${h.damage}` : `-${h.damage}`;
    floatColor = h.miss ? '#94a3b8' : h.crit ? '#fde047' : '#ff6b81';
  }
  const lastLine = h
    ? `@${h.user}  /  ${h.attack}  /  ${h.miss ? 'miss' : '-' + h.damage}`
    : 'Nobody has dared yet. Be the first.';

  const bottomLine = state.lastKill
    ? `SLAIN: ${state.lastKill.boss} by @${state.lastKill.by}`
    : 'Pick an attack below to hit it';
  const bottomColor = state.lastKill ? '#fde047' : '#00e5ff';

  const stars = [
    [38, 26, 0], [380, 270, 1.1], [300, 18, 0.5], [430, 300, 1.8], [468, 62, 0.9],
    [708, 22, 1.4], [768, 112, 0.3], [772, 282, 2.1], [690, 298, 0.7], [452, 160, 1.6],
    [330, 296, 2.4], [24, 190, 0.2],
  ]
    .map(([x, y, d]) => `<circle class="tw" style="animation-delay:${d}s" cx="${x}" cy="${y}" r="1.6" fill="#fff"/>`)
    .join('');

  const teeth = [-30, -10, 10, 30]
    .map((x) => {
      const tip = Math.abs(x) === 30 ? 38 : 42;
      return `<polygon points="${x - 7},30 ${x + 7},30 ${x},${tip}" fill="#fff"/>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="320" viewBox="0 0 800 320" role="img" aria-label="Boss fight: ${esc(def.name)}, ${state.hp} of ${state.maxHp} HP left">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#09090f"/><stop offset=".6" stop-color="#17132b"/><stop offset="1" stop-color="#1b1442"/></linearGradient>
<linearGradient id="bar" x1="0" x2="1"><stop offset="0" stop-color="${barColor}"/><stop offset="1" stop-color="${barColor}" stop-opacity=".6"/></linearGradient>
<radialGradient id="shine" cx=".35" cy=".25" r=".7"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${def.color}" stop-opacity=".32"/><stop offset="1" stop-color="${def.color}" stop-opacity="0"/></radialGradient>
</defs>
<style>
.m{font-family:'JetBrains Mono','SF Mono','Cascadia Code',Consolas,'Courier New',monospace}
.float{animation:float 3.2s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-10px)}}
.shake{animation:shake .7s ease-out 1 both;transform-box:fill-box;transform-origin:center}
@keyframes shake{0%{transform:translateX(0)}15%{transform:translateX(-14px) rotate(-3deg)}30%{transform:translateX(11px) rotate(2deg)}45%{transform:translateX(-8px)}60%{transform:translateX(5px)}100%{transform:translateX(0)}}
.flash{animation:flash .9s ease-out 1 both}
@keyframes flash{0%{opacity:.9}100%{opacity:0}}
.blink{animation:blink 4.2s infinite;transform-box:fill-box;transform-origin:center}
@keyframes blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.08)}}
.pop{animation:pop 1.9s ease-out .3s 1 both}
@keyframes pop{0%{opacity:0;transform:translateY(26px)}20%{opacity:1;transform:translateY(0)}65%{opacity:1;transform:translateY(-14px)}100%{opacity:0;transform:translateY(-44px)}}
.drain{animation:drain 1.3s cubic-bezier(.2,.8,.2,1) .25s 1 both;transform-box:fill-box;transform-origin:left center}
@keyframes drain{from{transform:scaleX(${drainStart})}to{transform:scaleX(1)}}
.tw{animation:tw 3s ease-in-out infinite}
@keyframes tw{0%,100%{opacity:.12}50%{opacity:.85}}
.rage{animation:rage 1s ease-in-out infinite}
@keyframes rage{0%,100%{opacity:.04}50%{opacity:.22}}
.hint{animation:hint 2.4s ease-in-out infinite}
@keyframes hint{0%,100%{opacity:.55}50%{opacity:1}}
</style>
<rect width="800" height="320" rx="18" fill="url(#bg)"/>
<rect x=".75" y=".75" width="798.5" height="318.5" rx="17.5" fill="none" stroke="#00e5ff" stroke-opacity=".35" stroke-width="1.5"/>
${stars}

<text class="m" x="40" y="46" font-size="13" letter-spacing="3" fill="#00e5ff">BOSS FIGHT  /  ROUND ${state.round}</text>
<text class="m" x="40" y="92" font-size="30" font-weight="700" fill="#fff">${esc(def.name)}</text>
<text class="m" x="40" y="118" font-size="13" fill="#8b8fa8">${esc(def.tag)}</text>

<text class="m" x="40" y="164" font-size="11" letter-spacing="2" fill="#8b8fa8">LAST HIT</text>
<text class="m" x="40" y="186" font-size="15" fill="#fff">${esc(lastLine)}</text>

<rect x="40" y="206" width="${BAR_W}" height="22" rx="11" fill="#120f26" stroke="#30205c" stroke-width="1.5"/>
<rect class="drain" x="40" y="206" width="${fillW}" height="22" rx="11" fill="url(#bar)"/>
<text class="m" x="40" y="254" font-size="13" fill="#c9d1d9">HP  ${state.hp} / ${state.maxHp}</text>
<text class="m" x="${40 + BAR_W}" y="254" font-size="13" text-anchor="end" fill="${barColor}">${pct}%</text>

<text class="m hint" x="40" y="292" font-size="13" fill="${bottomColor}">${esc(bottomLine)}</text>

<g transform="translate(600 168)">
<ellipse cx="0" cy="0" rx="190" ry="150" fill="url(#glow)"/>
${rage ? '<ellipse class="rage" cx="0" cy="0" rx="150" ry="130" fill="#ff1744" opacity=".04"/>' : ''}
<ellipse cx="0" cy="112" rx="80" ry="9" fill="#000" opacity=".35"/>
<g class="float"><g class="shake">
<path d="M -60 -78 L -88 -132 L -34 -92 Z" fill="${def.accent}"/>
<path d="M 60 -78 L 88 -132 L 34 -92 Z" fill="${def.accent}"/>
<path d="M -90 40 C -100 -60 -50 -100 0 -100 C 50 -100 100 -60 90 40 C 85 80 50 95 0 95 C -50 95 -85 80 -90 40 Z" fill="${def.color}" stroke="${def.accent}" stroke-width="4"/>
<path d="M -90 40 C -100 -60 -50 -100 0 -100 C 50 -100 100 -60 90 40 C 85 80 50 95 0 95 C -50 95 -85 80 -90 40 Z" fill="url(#shine)"/>
<ellipse cx="0" cy="48" rx="52" ry="34" fill="#fff" opacity=".1"/>
<g class="blink"><ellipse cx="-32" cy="-20" rx="16" ry="20" fill="#fff"/><ellipse cx="32" cy="-20" rx="16" ry="20" fill="#fff"/><circle cx="-29" cy="-14" r="8" fill="#09090f"/><circle cx="29" cy="-14" r="8" fill="#09090f"/></g>
<line x1="-54" y1="-50" x2="-14" y2="-36" stroke="${def.accent}" stroke-width="7" stroke-linecap="round"/>
<line x1="54" y1="-50" x2="14" y2="-36" stroke="${def.accent}" stroke-width="7" stroke-linecap="round"/>
<path d="M -42 30 Q 0 70 42 30 Z" fill="#09090f"/>
${teeth}
<path d="M -90 40 C -100 -60 -50 -100 0 -100 C 50 -100 100 -60 90 40 C 85 80 50 95 0 95 C -50 95 -85 80 -90 40 Z" class="flash" fill="#fff" opacity="0"/>
</g></g>
${floatText ? `<text class="m pop" x="112" y="-52" font-size="26" font-weight="700" text-anchor="middle" fill="${floatColor}" opacity="0">${esc(floatText)}</text>` : ''}
</g>
</svg>
`;
}

// ---------- rendering: README block ----------

function renderReadmeBlock(state) {
  const issueUrl = (k) => {
    const body = encodeURIComponent('Just press "Submit new issue". Do not edit the title. The bot does the rest.');
    return `https://github.com/${REPO}/issues/new?title=${encodeURIComponent('attack:' + k)}&body=${body}`;
  };
  const btn = (label, color, key) =>
    `[![${label}](https://img.shields.io/badge/ATTACK-${label}-${color}?style=for-the-badge&labelColor=09090f)](${issueUrl(key)})`;

  const top = Object.entries(state.fighters)
    .sort((a, b) => b[1].damage - a[1].damage)
    .slice(0, 5);

  const board = top.length
    ? [
        '| # | Fighter | Damage | Hits | Kills |',
        '|:-:|:--|--:|--:|--:|',
        ...top.map(
          ([u, f], i) =>
            `| ${i + 1} | <img src="https://github.com/${u}.png?size=40" width="20" height="20" alt="" /> [${u}](https://github.com/${u}) | ${f.damage} | ${f.hits} | ${f.kills} |`
        ),
      ].join('\n')
    : 'No fighters yet. The boss is getting lonely.';

  const hall = state.hall.length
    ? state.hall
        .map((e) => `- Round ${e.round}: ${e.boss}, slain by [${e.by}](https://github.com/${e.by})`)
        .join('\n')
    : 'No boss has fallen yet.';

  return `<!-- BOSS-FIGHT:START -->
<div align="center">

<img src="boss/boss.svg?v=${state.rev}" alt="Boss fight: ${esc(bossFor(state.round).def.name)}" width="100%" />

${btn('SLASH', '00e5ff', 'slash')}
${btn('FIREBALL', 'ff4d6d', 'fireball')}
${btn('VIBE_CHECK', '8b5cf6', 'vibe')}

<sub>Click an attack, press "Submit new issue", then refresh in about 20 seconds.</sub>

### Top fighters

${board}

### Hall of fame

${hall}

</div>
<!-- BOSS-FIGHT:END -->`;
}

function updateReadme(state) {
  if (!fs.existsSync(README_PATH)) return;
  const src = fs.readFileSync(README_PATH, 'utf8');
  const re = /<!-- BOSS-FIGHT:START -->[\s\S]*?<!-- BOSS-FIGHT:END -->/;
  if (!re.test(src)) {
    console.warn('README markers not found, skipping README update.');
    return;
  }
  fs.writeFileSync(README_PATH, src.replace(re, () => renderReadmeBlock(state)));
}

// ---------- main ----------

function main() {
  const state = loadState();
  let message = 'The arena has been redrawn.';
  let changed = true;

  const m = TITLE.match(/^attack:\s*([a-z]+)/i);
  if (m) {
    const outcome = applyAttack(state, m[1].toLowerCase(), Date.now());
    message = outcome.message;
    changed = outcome.changed;
  }

  fs.writeFileSync(RESULT_PATH, message + '\n');
  console.log(message);
  if (!changed) return;

  state.rev = (state.rev || 0) + 1;
  saveState(state);
  fs.writeFileSync(SVG_PATH, renderSvg(state));
  updateReadme(state);
}

main();
