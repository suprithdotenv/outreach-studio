// Landing interactions: nav state, icons, scroll reveal, count-up facts, rotating headline word, animated demo,
// how-it-works tabs, FAQ accordion. Everything respects prefers-reduced-motion.
import { hydrateIcons } from '/js/icons.js';

hydrateIcons();
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (reduced) document.documentElement.classList.add('reduced');
$('#yr').textContent = new Date().getFullYear();

// sticky nav shadow + mobile menu
const nav = $('#nav');
const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
const burger = $('#burger'), links = $('#nav-links');
const setMenu = (open) => { links.classList.toggle('open', open); burger.setAttribute('aria-expanded', String(open)); burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); };
burger.addEventListener('click', () => setMenu(!links.classList.contains('open')));
links.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && links.classList.contains('open')) { setMenu(false); burger.focus(); } });

// scroll reveal (staggered within a grid)
const revealEls = $$('.reveal');
revealEls.forEach((el) => { const sibs = el.parentElement ? [...el.parentElement.children].filter((c) => c.classList.contains('reveal')) : [el]; el.style.setProperty('--rd', `${Math.min(sibs.indexOf(el), 5) * 80}ms`); });
if (reduced || !('IntersectionObserver' in window)) revealEls.forEach((el) => el.classList.add('in'));
else {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  revealEls.forEach((el) => io.observe(el));
}

// feature card spotlight follows the pointer
$$('.feat').forEach((c) => c.addEventListener('pointermove', (e) => { const r = c.getBoundingClientRect(); c.style.setProperty('--mx', `${e.clientX - r.left}px`); c.style.setProperty('--my', `${e.clientY - r.top}px`); }));

// count-up facts (real product limits, not usage stats)
const facts = $$('.fact');
const count = (el) => {
  const to = +el.dataset.to; if (reduced || !to) { el.textContent = to.toLocaleString(); return; }
  const t0 = performance.now();
  const step = (t) => { const p = Math.min(1, (t - t0) / 1200); el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))).toLocaleString(); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
};
if ('IntersectionObserver' in window) { const fo = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { count(e.target); fo.unobserve(e.target); } }), { threshold: 0.6 }); facts.forEach((f) => fo.observe(f)); } else facts.forEach(count);

// rotating headline word
const words = ['personal', 'compliant', 'safe', 'on-brand'];
const rot = $('#rot');
if (!reduced) {
  let i = 0;
  setInterval(() => {
    const cur = $('.rot-word', rot); cur.classList.add('out');
    setTimeout(() => { i = (i + 1) % words.length; const n = document.createElement('span'); n.className = 'rot-word grad-text'; n.textContent = words[i]; rot.replaceChildren(n); }, 300);
  }, 2600);
}

// animated product demo: lead -> typed draft -> safety checks -> approve -> sent (loops while visible)
const demo = $('#demo'), typed = $('#typed');
const TEXT = 'Hi Alex,\n\nI saw Northwind lists a Head of Growth role, so I figured onboarding is on your mind. We help small teams cut the time a new customer takes to reach their first win.\n\nWorth a 15 minute chat? If not, no worries at all.\n\nBest,\nSam';
let stage = 0, timer = null, typing = null;
const setStage = (n) => { stage = n; demo.dataset.stage = String(n); for (let k = 1; k <= 4; k++) demo.classList.toggle('s' + k, n >= k); };
function typeText(done) {
  let k = 0; typed.textContent = '';
  typing = setInterval(() => { k += 2; typed.textContent = TEXT.slice(0, k); if (k >= TEXT.length) { clearInterval(typing); done(); } }, 22);
}
function play() {
  clearTimeout(timer); clearInterval(typing);
  setStage(0); typed.textContent = '';
  timer = setTimeout(() => { setStage(1); typeText(() => { timer = setTimeout(() => { setStage(2); timer = setTimeout(() => { setStage(3); timer = setTimeout(() => { setStage(4); timer = setTimeout(play, 3200); }, 1300); }, 2400); }, 500); }); }, 1100);
}
if (reduced) { typed.textContent = TEXT; setStage(4); }
else {
  let visible = true;
  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { const v = es[0].isIntersecting; if (v && !visible) play(); if (!v) { clearTimeout(timer); clearInterval(typing); } visible = v; }, { threshold: 0.1 }).observe(demo);
  play();
}

// how it works tabs (auto-advance until the user interacts)
const how = $('.how'), tabs = $$('.how-tab'), panels = $$('.how-panel');
let hi = 0, htimer = null;
const showHow = (i, focus) => { hi = i; tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === i)); t.tabIndex = k === i ? 0 : -1; }); panels.forEach((p, k) => { p.hidden = k !== i; }); if (focus) tabs[i].focus(); };
const stopHow = () => { clearInterval(htimer); how.classList.add('paused'); };
tabs.forEach((t, k) => { t.addEventListener('click', () => { stopHow(); showHow(k); }); t.addEventListener('keydown', (e) => { const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); stopHow(); showHow((k + d + tabs.length) % tabs.length, true); } }); });
showHow(0);
if (!reduced) {
  how.classList.remove('paused');
  htimer = setInterval(() => { const r = how.getBoundingClientRect(); if (r.top < window.innerHeight && r.bottom > 0) showHow((hi + 1) % tabs.length); }, 6000);
} else how.classList.add('paused');

// FAQ accordion
$$('.qa button').forEach((b) => b.addEventListener('click', () => {
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open)); b.closest('.qa').classList.toggle('open', open);
}));
