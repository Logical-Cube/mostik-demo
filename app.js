// Mostik – Episode test player. No dependencies.
// Reads one episode file (content/*.json) and runs: words → story → tap game → build → say → reward.
// Audio is a PLACEHOLDER: the browser's built-in speech voices. Real build: human vocab audio + TTS files.

import { buildRig, rigHand, animRig } from './rig.js';

const EPISODE = 'content/forest-01-red-apple.json';

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const strip = s => s.replace(/́/g, '');
const norm = s => strip(s).toLowerCase().replace(/[.,!?—–«»"':;()]/g, '').replace(/ё/g, 'е');
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') Object.assign(e.style, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
async function tween(el, frames, opts) {
  const a = el.animate(frames, { fill: 'forwards', easing: 'ease-in-out', ...opts });
  try { await a.finished; a.commitStyles?.(); } catch { /* cancelled */ }
  a.cancel();
}

// ---------- UI text (UI language = the learner's own language) ----------
const UI = {
  en: { meet: 'Meet the words', tapAll: 'Tap every card to hear it. 🐢 = slowly', next: 'Next', story: 'Story time',
        tapPic: 'Listen and tap the right picture', build: 'Put the words in order', say: 'Listen, then say it yourself',
        listen: 'Listen', record: 'Record', mine: 'My voice', recording: 'Recording…', micNo: 'No microphone – you can skip this step.',
        done: 'Well done!', sticker: 'You got the apple sticker!', again: 'Play again', other: 'Learn the other way', home: 'Home',
        stress: 'Show stress marks', noVoice: l => `No ${l} voice in this browser, so lines are shown without sound. Open the page in Microsoft Edge for natural voices.`,
        langName: { ru: 'Russian', en: 'English' } },
  ru: { meet: 'Новые слова', tapAll: 'Нажми на каждую карточку. 🐢 = медленно', next: 'Дальше', story: 'Сказка',
        tapPic: 'Слушай и нажми на картинку', build: 'Собери фразу', say: 'Послушай и скажи сам',
        listen: 'Слушать', record: 'Записать', mine: 'Мой голос', recording: 'Запись…', micNo: 'Нет микрофона – этот шаг можно пропустить.',
        done: 'Молодец!', sticker: 'Ты получил наклейку с яблоком!', again: 'Ещё раз', other: 'Учить наоборот', home: 'Домой',
        stress: 'Показывать ударения', noVoice: l => `В браузере нет голоса (${l}), поэтому фразы без звука. Откройте страницу в Microsoft Edge.`,
        langName: { ru: 'русский', en: 'английский' } },
};
const STEPS = [['meet', '🃏'], ['story', '📖'], ['tap', '👆'], ['build', '🧩'], ['say', '🎙️'], ['reward', '⭐']];

// ---------- state ----------
const Q = new URLSearchParams(location.search);
const S = { d3: !Q.has('2d'), ep: null, native: 'en', target: 'ru', showStress: true, slow: false, help: false, stars: 0, maxStars: 0, run: 0, step: 0, replay: null, story: null };
const T = k => UI[S.native][k];
const disp = s => (S.showStress ? s : strip(s));
const rate = () => (S.slow ? 0.7 : 0.95);
let FORMS = {};

// ---------- speech (placeholder audio) ----------
const Speech = (() => {
  let voices = [], gen = 0, current = null;
  const FEMALE = /svetlana|dariya|irina|ekaterina|aria|jenny|zira|emma|sonia|libby|michelle|hazel|susan|ava|female/i;
  const MALE = /dmitry|pavel|guy|ryan|david|mark|christopher|eric|andrew|brian|george|male/i;
  const ready = new Promise(res => {
    if (!('speechSynthesis' in window)) return res();
    const load = () => { voices = speechSynthesis.getVoices(); if (voices.length) res(); };
    load(); speechSynthesis.addEventListener('voiceschanged', load); setTimeout(res, 1500);
  });
  const of = lang => voices.filter(v => v.lang.toLowerCase().startsWith(lang));
  function pick(lang, gender) {
    const score = v => (/natural|online/i.test(v.name) ? 4 : 0) + ((gender === 'male' ? MALE : FEMALE).test(v.name) ? 2 : 0);
    return of(lang).sort((a, b) => score(b) - score(a))[0] || null;
  }
  // Recorded audio first (assets/audio/index.json, made by tools/gen_audio.py): works on phones and every browser.
  // The browser's speech voice is only the fallback for lines without a file.
  const player = new Audio(); player.preload = 'auto'; player.preservesPitch = true;
  let files = {};
  const filesReady = fetch('assets/audio/index.json').then(r => r.ok ? r.json() : {}).then(j => { files = j; }).catch(() => {});
  const unlock = () => {   // phones only allow sound that starts from a tap: prime the player on the first one
    player.muted = true; player.src = 'assets/audio/silence.mp3';
    player.play().then(() => { player.pause(); player.muted = false; }).catch(() => { player.muted = false; });
    removeEventListener('pointerdown', unlock, true);
  };
  addEventListener('pointerdown', unlock, true);
  const voiceKey = o => o.speaker || (o.gender === 'male' ? 'bublik' : (o.pitch || 1) > 1 ? 'lina' : 'narrator');
  function playFile(src, text, o, my, fin) {
    player.pause(); player.muted = false; player.src = src; player.playbackRate = o.rate || 1;
    const marks = []; text.replace(/\S+/g, (w, i) => { marks.push(i); return w; });
    let next = 0;
    player.ontimeupdate = () => {   // no word timings in a file: move the highlight by elapsed share of the line
      if (my !== gen || !player.duration) return;
      const at = Math.floor(player.currentTime / player.duration * marks.length);
      // (next++ must not sit inside onBoundary?.(...): without a highlighter it is never evaluated and this loops forever)
      while (next <= at && next < marks.length) { const m = marks[next++]; o.onBoundary?.(m); }
    };
    player.onended = () => fin(true); player.onerror = () => fin(false);
    player.play().catch(() => fin(false));
  }
  function stop() { gen++; current?.(false); try { speechSynthesis.cancel(); } catch {} try { player.pause(); } catch {} }
  function speak(text, lang, o = {}) {
    current?.(false);
    const my = ++gen, clean = strip(text);
    const est = (clean.split(/\s+/).length * 450) / (o.rate || 1) + 600;
    const v = pick(lang, o.gender || 'female');
    return new Promise(resolve => {
      let done = false;
      const fin = ok => { if (done) return; done = true; clearTimeout(t); if (current === fin) current = null; resolve(ok && my === gen); };
      current = fin;
      const file = files[`${lang}|${voiceKey(o)}|${clean.trim()}`];
      const t = setTimeout(() => fin(true), file || v ? est * 2.5 + 2500 : est);
      if (file) { try { speechSynthesis.cancel(); } catch {} return playFile(file, clean, o, my, fin); }
      if (!v) return;                                   // no voice: silent, timed
      try { speechSynthesis.cancel(); } catch {}
      const u = new SpeechSynthesisUtterance(clean);
      u.voice = v; u.lang = v.lang; u.rate = o.rate || 1; u.pitch = o.pitch || 1;
      u.onboundary = e => { if (my === gen) o.onBoundary?.(e.charIndex); };
      u.onend = () => fin(true); u.onerror = () => fin(false);
      window._utt = u;                                  // keep a reference (Chrome GC bug)
      speechSynthesis.speak(u);
    });
  }
  // ready also waits for the recorded-audio list, else the start screen warns "no voice" before it has arrived (online)
  return { ready: Promise.all([ready, filesReady]), speak, stop, player, has: l => of(l).length > 0 || Object.keys(files).some(k => k.startsWith(l + '|')) };
})();
const voiceOf = sp => { const v = S.ep.voices[sp] || 'female'; return typeof v === 'string' ? { voice: v, pitch: 1 } : v; };
const sayWord = (id, slow) => Speech.speak(S.ep.items[id][S.target], S.target, { rate: slow ? 0.65 : rate() });

// ---------- shell ----------
function addStar(ok) { S.maxStars++; if (ok) S.stars++; const el = $('.stars'); if (el) el.textContent = `⭐ ${S.stars}`; }
function go(step) {
  S.run++; Speech.stop(); S.step = step; S.replay = null;
  const app = $('#app'); app.innerHTML = '';
  if (step < 0) return startScreen();
  app.append(h('div', { class: 'top' },
    h('button', { class: 'home', title: T('home'), onclick: () => go(-1) }, '✕'),
    h('div', { class: 'steps' }, STEPS.map(([, ico], i) => h('span', { class: i < step ? 'done' : i === step ? 'now' : '' }, ico))),
    h('div', { class: 'stars' }, `⭐ ${S.stars}`)));
  const main = h('main'); app.append(main);
  const run = S.run;
  ({ meet: screenMeet, story: screenStory, tap: screenTap, build: screenBuild, say: screenSay, reward: screenReward })[STEPS[step][0]](main, run);
}
const next = () => go(S.step + 1);
function pic(item) {
  const c = item.card;
  return h('div', { class: 'pic' }, c.img ? h('img', { src: c.img, class: c.cover ? 'cover' : 'contain', alt: '', draggable: 'false' }) : h('div', { class: 'swatch', style: { background: c.color } }));
}

// ---------- start ----------
async function startScreen() {
  const app = $('#app');
  const main = h('main');
  app.append(main);
  const ep = S.ep;
  const pickDir = (native, target) => { S.native = native; S.target = target; S.stars = 0; S.maxStars = 0; go(0); };
  main.append(
    h('h1', {}, 'Mostik · Мостик'),
    h('div', { class: 'hero' }, h('img', { src: 'assets/lina-three-quarter.webp', class: 'flip', alt: 'Lina' }), h('img', { src: 'assets/bublik-three-quarter.webp', alt: 'Bublik' })),
    h('p', { class: 'hint' }, `Episode 1 · ${strip(ep.title.en)} · ${strip(ep.title.ru)}`),
    h('div', { class: 'choices' },
      h('button', { class: 'choice', onclick: () => pickDir('en', 'ru') }, h('span', { class: 'ico' }, 'EN → RU'), h('span', {}, 'I speak English', h('small', {}, 'Learn Russian'))),
      h('button', { class: 'choice', onclick: () => pickDir('ru', 'en') }, h('span', { class: 'ico' }, 'RU → EN'), h('span', {}, 'Я говорю по-русски', h('small', {}, 'Учу английский')))),
    h('label', { class: 'opts' }, h('input', { type: 'checkbox', checked: S.showStress, onchange: e => { S.showStress = e.target.checked; } }), 'Show Russian stress marks · ударения'),
    h('label', { class: 'opts' }, h('input', { type: 'checkbox', checked: S.d3, onchange: e => { S.d3 = e.target.checked; } }), '3D characters in the story · 3D-герои'));
  await Speech.ready;
  const missing = ['ru', 'en'].filter(l => !Speech.has(l));
  if (missing.length) main.append(h('div', { class: 'voice-note' }, missing.map(l => UI.en.noVoice(UI.en.langName[l])).join(' ')));
}

// ---------- 1. meet the words ----------
function screenMeet(main, run) {
  const ep = S.ep, heard = new Set();
  const btn = h('button', { class: 'big', disabled: true, onclick: next }, T('next'));
  const grid = h('div', { class: 'grid' });
  for (const id of ep.words) {
    const it = ep.items[id];
    const card = h('button', { class: 'card' },
      pic(it), h('div', { class: 'w' }, disp(it[S.target])), h('div', { class: 'n' }, disp(it[S.native])),
      h('span', { class: 'turtle', title: 'slow', onclick: e => { e.stopPropagation(); hear(true); } }, '🐢'));
    const hear = slow => {
      card.classList.remove('bounce'); void card.offsetWidth; card.classList.add('bounce', 'heard');
      heard.add(id); sayWord(id, slow);
      if (heard.size === ep.words.length) { btn.disabled = false; btn.classList.add('glow'); }
    };
    card.addEventListener('click', () => hear(false));
    grid.append(card);
  }
  main.append(h('h2', {}, T('meet')), h('p', { class: 'hint' }, T('tapAll')), grid, btn);
}

// ---------- 2. story ----------
// Characters are pose-swapped sprites (assets/poses/poses.json). Every pose of a character shares one canvas
// with the feet at the same point, so swapping never jumps. Props can be held: they sit on the pose's hand anchor.
let POSES = {};
const poseOf = (A, name) => POSES[A.character]?.poses?.[name];
function setPose(A, name, squash = true) {
  const p = poseOf(A, name);
  if (!p || A.pose === name) return;
  A.pose = name;
  if (!name.endsWith('-talk') && !name.endsWith('-blink')) A.base = name;
  A.img.src = p.src;
  const wasSit = !!A.lastBase?.startsWith('sit'), isSit = A.base.startsWith('sit');
  const rigged = A.rig && RIG_POSES.has(name);
  let handoff = false;
  if (A.rig) {   // idle / walk / talk / blink / eat / clap are played by the puppet rig; other poses are still images
    const g = A.rig, on = rigged, half = g.R.motion?.sit?.partial ?? 0.5;
    g.mouth = name.endsWith('-talk'); g.blink = name.endsWith('-blink');
    // sitting: the rig only starts it (leans, bends the knees, drops halfway), then hands over to the sit picture;
    // standing up starts from a half-crouched rig that rises
    g.sitT = isSit ? half : 0;
    g.act = /(^|-)eat/.test(A.base) ? 'eat' : /(^|-)clap/.test(A.base) ? 'clap' : null;
    const sw = g.R.layers.find(l => l.id === 'head')?.swap || {};
    g.layers.head.el.src = (g.mouth && sw.talk) || (g.blink && sw.blink) || g.layers.head.L.src;
    const swap = v => { g.on = v; g.el.style.opacity = v ? 1 : 0; A.img.style.opacity = v ? 0 : 1; g.last = null; };
    if (!on && g.on && isSit && !wasSit) {                    // sit down: crouch with the rig first
      handoff = true; const t0 = ++A.sitHand;
      setTimeout(() => {
        if (A.sitHand !== t0 || !A.base.startsWith('sit') || RIG_POSES.has(A.pose)) return;
        swap(false);
        A.talk.animate([{ transform: 'translateY(2.5%) scale(1.03,.95)' }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });   // settle
        placeHeld(A);
      }, (g.R.motion?.sit?.time ?? 0.65) * half * 1000 * 0.9);
    } else if (on !== g.on) {
      A.sitHand = (A.sitHand || 0) + 1;
      if (on) g.sit = wasSit ? half : 0;                      // stand up: start half-crouched
      swap(on);
    }
  }
  if (rigged || handoff) { /* the rig animates it */ }
  else if (A.lastBase && wasSit !== isSit) {   // still images: sitting down = dip and settle; standing up = push up and stretch
    A.talk.animate(isSit
      ? [{ transform: 'none' }, { transform: 'translateY(4%) scale(1.07,.88)', offset: .4 }, { transform: 'translateY(-1%) scale(.98,1.03)', offset: .75 }, { transform: 'none' }]
      : [{ transform: 'scale(1.06,.9)' }, { transform: 'translateY(-5%) scale(.96,1.06)', offset: .45 }, { transform: 'none' }],
      { duration: isSit ? 520 : 460, easing: 'ease-out' });
  } else if (squash) A.talk.animate([{ transform: 'scale(1.04,.96)' }, { transform: 'scale(1,1)' }], { duration: 170, easing: 'ease-out' });
  A.lastBase = A.base;
  placeHeld(A);
}
function setFlip(A, f) {
  A.flip = f;
  A.img.style.transform = f ? 'scaleX(-1)' : '';
  if (A.rig) A.rig.flip = f;
  placeHeld(A);
}
function placeHeld(A) {
  if (!A.held) return;
  const hand = A.rig?.on ? rigHand(A) : (poseOf(A, A.pose)?.hand || poseOf(A, 'hold-out')?.hand || [0.3, 0.6]);
  const hx = A.flip ? 1 - hand[0] : hand[0];
  Object.assign(A.held.el.style, { left: hx * 100 + '%', top: hand[1] * 100 + '%' });
}

const RIG_POSES = new Set(['idle', 'idle-talk', 'idle-blink', 'walk-a', 'walk-b', 'eat', 'clap']);   // sit* = still pictures (the rig starts and ends the sit)   // played by the puppet rig (rig.js)
let RIGS = {};
function buildStage() {
  const ep = S.ep, actors = {};
  const world = h('div', { class: 'world' }, h('img', { class: 'bg', src: ep.scene.background, alt: '', draggable: 'false' }));
  for (const [id, a0] of Object.entries(ep.scene.actors)) {
    const a = { ...a0 };
    if (a.at) [a.x, a.y, a.h] = spotPos({ size: a.size }, a.at);   // start at a named spot
    const src = (a.character && POSES[a.character]?.poses?.[a.pose || 'idle']?.src) || a.src || `assets/${a.character}-three-quarter.webp`;
    const img = h('img', { src, alt: id, draggable: 'false', style: a.flip ? { transform: 'scaleX(-1)' } : {} });
    const rig = a.character && RIGS[a.character] ? buildRig(RIGS[a.character], !!a.flip) : null;
    const talk = h('div', { class: 'talk' }, img, rig?.el), bob = h('div', { class: 'bob' }, talk);
    const el = h('div', { class: 'actor' + (a.character ? ' char' : ' prop'), 'data-id': id }, bob);
    Object.assign(el.style, { left: a.x + '%', bottom: 100 - a.y + '%', height: a.h + '%', opacity: a.hidden ? 0 : 1 });
    world.append(el);
    const A = actors[id] = { id, el, bob, talk, img, rig, character: a.character, flip: !!a.flip, pose: null, base: a.pose || "idle", pos: { x: a.x, y: a.y, h: a.h }, size: a.size || 1, held: null, holder: null, sitHand: 0 };
    if (a.character) setPose(A, a.pose || 'idle', false); else A.pose = a.pose;
  }
  for (const [id, z] of Object.entries(ep.scene.zones || {})) {
    const [x, y, w, hh] = z.box;
    const el = h('div', { class: 'zone', 'data-id': id, style: { left: x + '%', top: y + '%', width: w + '%', height: hh + '%' } });
    world.append(el);
    actors[id] = { el, zone: true };
  }
  Object.values(POSES).forEach(c => Object.values(c.poses).forEach(p => { new Image().src = p.src; }));   // preload
  const stage = h('div', { class: 'stage' }, world);
  // blinking: every 2.5–5 s, only in a pose that has a -blink twin and only while not talking
  const run = S.run;
  for (const A of Object.values(actors)) {
    if (!A.character) continue;
    const tick = () => {
      if (run !== S.run) return;
      const b = A.base + '-blink';
      const g = A.rig;
      if (g?.on && !A.speaking && !g.mouth) {   // the rig blinks in any pose by swapping the head
        const sw = g.R.layers.find(l => l.id === 'head')?.swap || {};
        if (sw.blink) { g.layers.head.el.src = sw.blink; setTimeout(() => { if (!g.mouth) g.layers.head.el.src = g.layers.head.L.src; }, 140); }
      } else if (!A.speaking && A.pose === A.base && poseOf(A, b)) {
        const keep = A.base; setPose(A, b, false); A.base = keep;
        setTimeout(() => { if (A.pose === b) setPose(A, keep, false); }, 140);
      }
      setTimeout(tick, 2500 + Math.random() * 2500);
    };
    setTimeout(tick, 1500 + Math.random() * 2000);
  }
  const rigged = Object.values(actors).filter(A => A.rig);
  if (rigged.length) {
    const loop = ms => { if (run !== S.run) return; for (const A of rigged) if (animRig(A, ms / 1000) && A.held) placeHeld(A); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  return { stage, world, actors, cam: { x: 50, y: 50, s: 1 }, onTap: null };
}
const camCss = c => { const lim = 50 * (1 - 1 / c.s); return `scale(${c.s}) translate(${clamp(50 - c.x, -lim, lim)}%, ${clamp(50 - c.y, -lim, lim)}%)`; };
function worldPoint(st, el) {   // centre of an element in world % (works while the camera is zoomed)
  const r = el.getBoundingClientRect(), w = st.world.getBoundingClientRect();
  return [((r.left + r.width / 2 - w.left) / w.width) * 100, ((r.top + r.height / 2 - w.top) / w.height) * 100];
}
function hold(st, propId, holderId, size, ms) {
  const P = st.actors[propId], H = st.actors[holderId];
  const before = P.el.getBoundingClientRect();
  const visible = P.el.style.opacity !== '0';
  if (P.holder) P.holder.held = null;
  P.holder = H; H.held = P;
  if (P.el.parentElement !== H.bob) H.bob.append(P.el);
  P.size = size || P.size || 0.14;
  P.el.classList.add('held');
  Object.assign(P.el.style, { height: P.size * 100 + '%', bottom: 'auto' });
  placeHeld(H);
  const after = P.el.getBoundingClientRect();
  if (ms && visible && before.width && after.height) {
    const dx = before.left + before.width / 2 - (after.left + after.width / 2), dy = before.top + before.height / 2 - (after.top + after.height / 2);
    const k = before.height / after.height;
    return tween(P.bob, [
      { transform: `translate(${dx}px, ${dy}px) scale(${k})` },
      { transform: `translate(${dx / 2}px, ${dy / 2 - 50}px) scale(${(k + 1) / 2})`, offset: 0.5 },
      { transform: 'translate(0px, 0px) scale(1)' }], { duration: ms });
  }
  return Promise.resolve();
}

// "to" / "at" can be [x, y, h] numbers or a spot name from the place file ("bench-seat-left"),
// optionally as { "spot": name, "dx": 3, "dy": 0 }. Spot heights are for a size-1 character; actor "size" scales them.
function spotPos(A, to) {
  if (Array.isArray(to)) return [to[0], to[1], to[2] ?? A?.pos?.h];
  const name = typeof to === 'string' ? to : to?.spot, v = S.place?.spots?.[name];
  if (!v) { console.warn('unknown spot', name); return [A?.pos?.x ?? 50, A?.pos?.y ?? 90, A?.pos?.h ?? 50]; }
  return [v[0] + (to.dx || 0), v[1] + (to.dy || 0), v[2] * (A?.size || 1)];
}
function act(a, st) {
  if (a.delay) { const { delay, ...rest } = a; return sleep(delay).then(() => act(rest, st)); }
  if (a.camera) {
    let to = { x: 50, y: 50, s: 1 };
    if (a.camera !== 'reset') {
      const [x, y] = a.target ? worldPoint(st, st.actors[a.target].el) : spotPos(null, a.to);
      to = { x, y, s: a.scale || 1.3 };
    }
    const from = camCss(st.cam); st.cam = to;
    return tween(st.world, [{ transform: from }, { transform: camCss(to) }], { duration: a.ms || 900 });
  }
  if (st.is3d) return st.act3d(a);            // 3D models (story3d.js) do the rest
  if (a.hold) return hold(st, a.hold, a.by, a.size, a.ms);
  const id = a.enter || a.move || a.show || a.hide || a.anim || a.pose, A = st.actors[id];
  if (!A) return Promise.resolve();
  if (a.pose) { setPose(A, a.to); return Promise.resolve(); }
  if (a.enter || a.move) {
    const [x, y, hh] = spotPos(A, a.to), ms = a.ms || 1200;
    const from = A.pos; A.pos = { x, y, h: hh };
    const walking = a.enter || a.walk === true;
    // face the way you walk; turn back afterwards unless "face" says otherwise
    const dir = Math.sign(x - from.x), keepFlip = A.flip;
    if (A.character && (walking || a.walk) && dir && (dir > 0) !== A.flip) setFlip(A, dir > 0);
    const after = () => { if (A.character && a.face !== 'keep' && A.flip !== keepFlip) setFlip(A, keepFlip); };
    if (A.rig && (walking || a.walk === 'carry')) {   // the rig walks for real (and carries a held prop in its paws)
      const wr = st.world.getBoundingClientRect();
      A.speedH = (Math.abs(x - from.x) / 100 * wr.width) / (((from.h + hh) / 2) / 100 * wr.height) / (ms / 1000);
      setPose(A, 'idle', false); A.walking = true;
      return tween(A.el, [{ left: from.x + '%', bottom: 100 - from.y + '%', height: from.h + '%' }, { left: x + '%', bottom: 100 - y + '%', height: hh + '%' }], { duration: ms, easing: 'linear' })
        .then(() => { A.walking = false; return sleep(200); }).then(() => { after(); if (a.then) setPose(A, a.then); });
    }
    if (walking || a.walk === 'carry') A.bob.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-2.5%)' }, { transform: 'translateY(0)' }], { duration: 440, iterations: Math.max(1, Math.round(ms / 440)) });
    let timer = null;
    if (walking && poseOf(A, 'walk-a')) {
      let f = 0; setPose(A, 'walk-a', false);
      timer = setInterval(() => { f ^= 1; setPose(A, f ? 'walk-b' : 'walk-a', false); }, 220);
    }
    return tween(A.el, [{ left: from.x + '%', bottom: 100 - from.y + '%', height: from.h + '%' }, { left: x + '%', bottom: 100 - y + '%', height: hh + '%' }], { duration: ms, easing: 'linear' })
      .then(() => { after(); if (timer) { clearInterval(timer); setPose(A, a.then || 'idle'); } else if (a.then) setPose(A, a.then); });
  }
  if (a.show) {
    A.el.style.opacity = 1;
    return tween(A.bob, [{ transform: 'scale(0)' }, { transform: 'scale(1.3)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 650, easing: 'ease-out' });
  }
  if (a.hide) {
    return tween(A.bob, [{ transform: 'scale(1)' }, { transform: 'scale(1.15) rotate(-10deg)', offset: 0.3 }, { transform: 'scale(0) rotate(20deg)' }], { duration: 800 })
      .then(() => { A.el.style.opacity = 0; A.bob.style.transform = ''; if (A.holder) { A.holder.held = null; A.holder = null; } });
  }
  if (a.anim === id) {
    const moves = {
      hop: [{ transform: 'translateY(0) scale(1,1)' }, { transform: 'translateY(0) scale(1.08,.92)', offset: .2 }, { transform: 'translateY(-14%) scale(.95,1.06)', offset: .5 }, { transform: 'translateY(0) scale(1.05,.95)', offset: .8 }, { transform: 'translateY(0) scale(1,1)' }],
      wiggle: [{ transform: 'rotate(0)' }, { transform: 'rotate(-5deg)' }, { transform: 'rotate(5deg)' }, { transform: 'rotate(-4deg)' }, { transform: 'rotate(4deg)' }, { transform: 'rotate(0)' }],
    };
    return tween(A.bob, moves[a.play] || moves.hop, { duration: a.play === 'wiggle' ? 1000 : 700 });
  }
  return Promise.resolve();
}

function lookup(word) { return FORMS[S.target]?.[norm(word)] || null; }
function showLine(text, nativeText, ask = false) {
  const line = $('#line'), nat = $('#native');
  line.innerHTML = ''; line.className = 'line' + (ask ? ' ask' : '');
  const tokens = []; let pos = 0;
  for (const part of text.split(/(\s+)/)) {
    if (!part) continue;
    const len = strip(part).length;
    if (/^\s+$/.test(part)) { line.append(part); pos += len; continue; }
    const item = lookup(part);
    const span = h('span', { class: 'tok' + (item ? ' vocab' : '') }, disp(part));
    if (item) span.addEventListener('click', e => { e.stopPropagation(); tapWord(item); });
    tokens.push({ span, start: pos, end: pos + len }); line.append(span); pos += len;
  }
  nat.textContent = disp(nativeText || '');
  nat.classList.toggle('hidden', !S.help);
  return tokens;
}
const highlight = (tokens, i) => tokens.forEach(t => t.span.classList.toggle('on', i >= t.start && i < t.end));
function tapWord(id) {
  if (S.story) { S.story.interrupt = sayWord(id).then(() => { if (S.story) S.story.interrupt = null; }); }
  else sayWord(id);
}
function fx(st, xPct, yPct, char) {
  const el = h('div', { class: 'fx', style: { left: xPct + '%', top: yPct + '%' } }, char);
  st.stage.append(el); setTimeout(() => el.remove(), 950);
}
function centerOf(st, el) {
  const r = el.getBoundingClientRect(), s = st.stage.getBoundingClientRect();
  return [((r.left + r.width / 2 - s.left) / s.width) * 100, ((r.top + r.height / 2 - s.top) / s.height) * 100];
}

async function playLine(b, st, run) {
  const text = b.line[S.target], v = voiceOf(b.speaker), sp = st.actors[b.speaker];
  const tokens = showLine(text, b.line[S.native]);
  let talk = null, flap = null;
  if (st.is3d) st.talk(b.speaker, true);     // mouth follows the voice, the others look at the speaker
  else if (sp && !sp.zone) {
    if (poseOf(sp, sp.base + '-talk')) {
      let open = false;
      flap = setInterval(() => { open = !open; setPose(sp, open ? sp.base + '-talk' : sp.base, false); }, 170 + Math.random() * 60);
    } else talk = sp.talk.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(1.03)' }], { duration: 230, direction: 'alternate', iterations: Infinity });
  }
  sp?.el.classList.add('speaking');
  if (sp) sp.speaking = true;
  S.replay = () => { S.story.replayReq = true; Speech.stop(); };
  try {
    while (run === S.run) {
      const ok = await Speech.speak(text, S.target, { rate: rate(), pitch: v.pitch, gender: v.voice, speaker: ['lina', 'bublik'].includes(b.speaker) ? b.speaker : 'narrator', onBoundary: i => highlight(tokens, i) });
      highlight(tokens, -1);
      if (ok || run !== S.run) break;
      if (S.story.interrupt) { await S.story.interrupt; await sleep(250); continue; }
      if (S.story.replayReq) { S.story.replayReq = false; continue; }
      break;
    }
  } finally { if (st.is3d) st.talk(b.speaker, false); talk?.cancel(); if (flap) { clearInterval(flap); setPose(sp, sp.base, false); } sp?.el.classList.remove('speaking'); if (sp) sp.speaking = false; }
}

async function askTap(b, st, run) {
  const q = b.ask, target = st.actors[q.target], prompt = q.prompt[S.target];
  // poses to restore after the question ("during" = while the child looks, "react" = after a correct tap)
  const touched = new Map();
  const runPoses = list => Promise.all((list || []).map(a => { const A = st.actors[a.pose || a.anim]; if (A && !touched.has(A)) touched.set(A, A.base); return act(a, st); }));
  runPoses(q.during);
  showLine(prompt, q.prompt[S.native], true);
  st.stage.classList.add('asking'); target.el.classList.add('tappable');
  let misses = 0;
  const speakPrompt = () => Speech.speak(prompt, S.target, { rate: rate() });
  S.replay = speakPrompt; speakPrompt();
  await new Promise(res => {
    st.onTap = e => {
      if (run !== S.run) return res();
      if (target.el.contains(e.target)) { st.onTap = null; return res(); }
      misses++;
      const s = st.stage.getBoundingClientRect();
      const r = h('div', { class: 'ripple', style: { left: e.clientX - s.left + 'px', top: e.clientY - s.top + 'px' } });
      st.stage.append(r); setTimeout(() => r.remove(), 520);
      if (misses >= 2) target.el.classList.add('hint-on');
      speakPrompt();
    };
  });
  if (run !== S.run) return;
  target.el.classList.remove('tappable', 'hint-on'); st.stage.classList.remove('asking');
  const [cx, cy] = centerOf(st, target.el); fx(st, cx, cy, '✨'); fx(st, cx + 4, cy - 6, misses ? '👍' : '⭐');
  addStar(misses === 0);
  runPoses(q.react);
  await sayWord(q.item);
  await sleep(q.react ? 500 : 0);
  for (const [A, base] of touched) st.is3d ? st.setPose(A, base) : setPose(A, base);
}

async function screenStory(main, run) {
  let st;
  if (S.d3) {   // 3D models: loaded on demand, so the 2D version never downloads three.js
    const wait = h('p', { class: 'hint' }, 'Loading Bublik and Lina…'); main.append(wait);
    try {
      const { buildStage3D } = await import('./story3d.js');
      st = await buildStage3D({ ep: S.ep, place: S.place, spot: spotPos, alive: () => run === S.run, player: Speech.player,
        models: { lina: Q.get('lina') ? 'lina-' + Q.get('lina') : undefined } });
    } catch (e) { console.error('3D stage failed, using 2D', e); }
    wait.remove(); if (run !== S.run) return;
  }
  st ||= buildStage();
  S.story = { interrupt: null, replayReq: false };
  st.stage.addEventListener('pointerdown', e => st.onTap?.(e));
  const helpBtn = h('button', { class: 'round' + (S.help ? ' on' : ''), title: 'help', onclick: () => { S.help = !S.help; helpBtn.classList.toggle('on', S.help); $('#native').classList.toggle('hidden', !S.help); } }, '🛟');
  const slowBtn = h('button', { class: 'round' + (S.slow ? ' on' : ''), title: 'slow', onclick: () => { S.slow = !S.slow; slowBtn.classList.toggle('on', S.slow); } }, '🐢');
  main.append(h('div', { class: 'stage-wrap' }, st.stage),
    h('div', { class: 'stage-wrap' }, h('div', { class: 'bar' },
      h('button', { class: 'round', title: 'again', onclick: () => S.replay?.() }, '🔁'),
      h('div', { class: 'text' }, h('div', { id: 'line', class: 'line' }, '…'), h('div', { id: 'native', class: 'native hidden' })),
      slowBtn, helpBtn)));
  await sleep(600);
  for (const b of S.ep.beats) {
    if (run !== S.run) return;
    const anims = (b.do || []).map(a => act(a, st));
    if (b.line) await playLine(b, st, run);
    await Promise.all(anims);
    if (b.ask) await askTap(b, st, run);
    await sleep(400);
  }
  if (run === S.run) { S.story = null; await sleep(500); if (run === S.run) next(); }
}

// ---------- 3. tap the picture ----------
async function screenTap(main, run) {
  S.story = null;
  const words = S.ep.words, grid = h('div', { class: 'grid' });
  let current = null;
  main.append(h('h2', {}, T('tapPic')), h('button', { class: 'round', style: { width: '78px', height: '78px', fontSize: '36px' }, onclick: () => current && sayWord(current) }, '🔊'), grid);
  for (const id of shuffle(words)) {
    if (run !== S.run) return;
    current = id;
    const options = shuffle([id, ...shuffle(words.filter(w => w !== id)).slice(0, 2)]);
    grid.innerHTML = '';
    let misses = 0;
    await new Promise(res => {
      for (const o of options) {
        const card = h('button', { class: 'card' }, pic(S.ep.items[o]));
        card.addEventListener('click', () => {
          if (o === id) { card.classList.add('right'); res(); }
          else { misses++; card.classList.add('wrong'); card.disabled = true; sayWord(id); }
        });
        grid.append(card);
      }
      sayWord(id);
    });
    addStar(misses === 0);
    await sayWord(id);
    await sleep(350);
  }
  if (run === S.run) next();
}

// ---------- 4. build the phrase ----------
function screenBuild(main, run) {
  const chunks = S.ep.keyPhrase[S.target];
  let order = shuffle(chunks);
  while (chunks.length > 1 && order.join() === chunks.join()) order = shuffle(chunks);
  const picked = [];
  const slots = h('div', { class: 'slots' }), chipsEl = h('div', { class: 'chips' });
  const sayPhrase = () => Speech.speak(chunks.join(' '), S.target, { rate: rate() });
  let tries = 0;
  const render = () => {
    slots.innerHTML = ''; chipsEl.innerHTML = '';
    chunks.forEach((_, i) => {
      const p = picked[i];
      slots.append(h('div', { class: 'slot' }, p != null ? h('button', { class: 'chip', onclick: () => { picked.splice(i, 1); render(); } }, disp(order[p])) : ''));
    });
    order.forEach((c, i) => chipsEl.append(h('button', { class: 'chip' + (picked.includes(i) ? ' used' : ''), onclick: () => { if (!picked.includes(i)) { picked.push(i); render(); check(); } } }, disp(c))));
  };
  const check = async () => {
    if (picked.length < chunks.length) return;
    const ok = picked.map(i => order[i]).join() === chunks.join();
    if (ok) {
      slots.classList.add('ok'); addStar(tries === 0);
      await sayPhrase(); if (run === S.run) { await sleep(400); next(); }
    } else {
      tries++; slots.classList.remove('bad'); void slots.offsetWidth; slots.classList.add('bad');
      await sleep(600); picked.length = 0; render(); sayPhrase();
    }
  };
  main.append(h('h2', {}, T('build')),
    h('div', { class: 'showcase' }, h('img', { src: 'assets/apple.svg', alt: '' })),
    h('button', { class: 'round', onclick: sayPhrase }, '🔊'), slots, chipsEl);
  render(); sayPhrase();
}

// ---------- 5. say it (record & compare, nothing leaves the device) ----------
function screenSay(main, run) {
  const phrase = S.ep.keyPhrase[S.target].join(' ');
  let url = null, starGiven = false;
  const model = () => Speech.speak(phrase, S.target, { rate: rate() });
  const mineBtn = h('button', { class: 'say-btn', disabled: true, onclick: () => url && new Audio(url).play() }, h('span', { class: 'i' }, '🧒'), T('mine'));
  const msg = h('p', { class: 'hint' }, '');
  const recBtn = h('button', { class: 'say-btn', onclick: record }, h('span', { class: 'i' }, '🎙️'), h('span', { class: 'lbl' }, T('record')));
  async function record() {
    if (recBtn.classList.contains('rec')) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream), chunks = [];
      rec.ondataavailable = e => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType }));
        recBtn.classList.remove('rec'); $('.lbl', recBtn).textContent = T('record');
        mineBtn.disabled = false; new Audio(url).play();
        if (!starGiven) { starGiven = true; addStar(true); }
      };
      rec.start(); recBtn.classList.add('rec'); $('.lbl', recBtn).textContent = T('recording');
      setTimeout(() => rec.state === 'recording' && rec.stop(), 3500);
    } catch { msg.textContent = T('micNo'); }
  }
  main.append(h('h2', {}, T('say')),
    h('div', { class: 'showcase' }, h('img', { src: 'assets/apple.svg', alt: '' })),
    h('div', { class: 'phrase' }, disp(phrase)),
    h('div', { class: 'say-row' }, h('button', { class: 'say-btn', onclick: model }, h('span', { class: 'i' }, '🔊'), T('listen')), recBtn, mineBtn),
    msg, h('button', { class: 'big', onclick: next }, T('next')));
  model();
}

// ---------- 6. reward ----------
function screenReward(main) {
  const back = () => { const n = S.native; S.native = S.target; S.target = n; S.stars = 0; S.maxStars = 0; go(0); };
  main.append(h('h1', {}, T('done')),
    h('img', { class: 'sticker', src: 'assets/apple.svg', alt: '' }),
    h('p', { class: 'hint' }, T('sticker')),
    h('div', { class: 'score' }, `⭐ ${S.stars} / ${S.maxStars}`),
    h('div', { class: 'row' },
      h('button', { class: 'big', onclick: () => { S.stars = 0; S.maxStars = 0; go(0); } }, T('again')),
      h('button', { class: 'ghost', onclick: back }, T('other')),
      h('button', { class: 'ghost', onclick: () => go(-1) }, T('home'))));
  Speech.speak(S.target === 'ru' ? 'Молодец!' : 'Well done!', S.target, {});
}

// ---------- boot ----------
(async () => {
  S.ep = await (await fetch(EPISODE)).json();
  const sc = S.ep.scene;   // a lesson set in a shared place: background, named spots and tap zones come from the place file
  S.place = sc.place ? await fetch(`assets/places/${sc.place}.json`).then(r => r.ok ? r.json() : null).catch(() => null) : null;
  if (S.place) { sc.background ||= S.place.background; sc.zones = { ...(S.place.zones || {}), ...(sc.zones || {}) }; }
  try { POSES = await (await fetch('assets/poses/poses.json')).json(); } catch { POSES = {}; }
  const rigList = await fetch('assets/rig/index.json').then(r => r.ok ? r.json() : []).catch(() => []);
  await Promise.all(rigList.map(c => fetch(`assets/rig/${c}.json`).then(r => r.ok ? r.json() : null).then(j => { if (j) RIGS[c] = j; }).catch(() => {})));
  FORMS = { en: {}, ru: {} };
  window.mostik = { S, go, RIGS, act };   // handle for testing in the console
  for (const [id, it] of Object.entries(S.ep.items)) for (const l of ['en', 'ru']) for (const f of [it[l], ...(it.forms?.[l] || [])]) FORMS[l][norm(f)] = id;
  go(-1);
})();
