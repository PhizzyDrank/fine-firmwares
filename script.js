'use strict';
/* Everything happens in the browser. Nothing is sent anywhere. */
const CORE = (() => {
  const K = new Uint32Array(64), H0 = new Uint32Array(8), CRC = new Uint32Array(256);
  for (let n = 2, i = 0; i < 64; n++) {
    let prime = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    const frac = x => Math.floor((x - Math.floor(x)) * 4294967296);
    if (i < 8) H0[i] = frac(Math.sqrt(n));
    K[i++] = frac(Math.cbrt(n));
  }
  for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[i] = c; }
  function sha256(data) {                      /* the browser's own is missing on some pages */
    const len = data.length, total = ((len + 72) >> 6) << 6, buf = new Uint8Array(total), w = new Uint32Array(64), h = H0.slice();
    buf.set(data); buf[len] = 0x80; const v = new DataView(buf.buffer);
    v.setUint32(total - 8, Math.floor(len / 536870912)); v.setUint32(total - 4, (len << 3) >>> 0);
    for (let p = 0; p < total; p += 64) {
      for (let i = 0; i < 16; i++) w[i] = v.getUint32(p + 4 * i);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        w[i] = w[i - 16] + w[i - 7] + ((a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ a >>> 3) + ((b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ b >>> 10);
      }
      let [a, b, c, d, e, f, g, q] = h;
      for (let i = 0; i < 64; i++) {
        const t = (q + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + w[i]) | 0;
        const u = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
        q = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += q;
    }
    return Array.from(h, x => x.toString(16).padStart(8, '0')).join('');
  }
  function crc32(data) { let c = ~0; for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
  async function inflate(bytes) {
    if (typeof DecompressionStream === 'undefined') throw Error('this browser is too old. Use an up-to-date Chrome, Edge, Firefox or Safari');
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  }
  const unbase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  /* Which file is this? 'ok': Yaesu's original. 'done': already changed. 'known': a file we recognize but can't use. 'other': anything else. */
  function identify(raw, radios) {
    const hash = sha256(raw), head = Array.from(raw.subarray(0, 576), c => String.fromCharCode(c)).join('');
    for (const radio of radios) for (const input of radio.inputs) if (hash === input.sha) return { radio, input, state: 'ok' };
    for (const radio of radios) for (const o of radio.outputs) if (hash === o.sha) return { radio, input: radio.inputs.find(i => i.id === o.input), state: 'done' };
    for (const radio of radios) for (const input of radio.inputs) {
      if (input.known[hash]) return { radio, input, state: 'known', why: input.known[hash] };
      if (new RegExp(input.tag).test(head)) return { radio, input, state: 'other' };
    }
    return { state: 'other' };
  }

  /* Makes the new file from Yaesu's original plus a patch. It stops if the result isn't exactly right. */
  async function patch(raw, input, p) {
    if (raw.length !== input.size || sha256(raw) !== input.sha) throw Error('one of the files is not the right one. Add it again');
    const blob = await inflate(unbase64(p.delta)), HDR = 576, len = input.key.at.length, key = new Uint8Array(len);
    input.key.at.forEach((at, j) => { key[j] = raw[HDR + at] - input.key.value; });
    const body = raw.slice(HDR); for (let i = 0; i < body.length; i++) body[i] -= key[i % len];
    let pos = 0; const num = () => { let v = 0, m = 1, b; do { b = blob[pos++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
    const opsEnd = num() + pos, out = new Uint8Array(p.size); let lit = opsEnd, src = 0, o = HDR;
    while (pos < opsEnd) {
      const s = num(); src += s & 1 ? -(s + 1) / 2 : s / 2;
      const copy = num(), fresh = num();
      if (src < 0 || src + copy > body.length || o + copy + fresh > out.length) throw Error('this page did not load properly. Reload it and try again');
      out.set(body.subarray(src, src + copy), o); o += copy; src += copy;
      out.set(blob.subarray(lit, lit + fresh), o); o += fresh; lit += fresh; src += fresh;
    }
    if (o !== out.length || lit !== blob.length) throw Error('this page did not load properly. Reload it and try again');
    for (let i = HDR; i < o; i++) out[i] += key[(i - HDR) % len];
    out.set(raw.subarray(0, HDR)); for (const [at, text] of p.header) for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
    if (sha256(out) !== p.sha) throw Error('a finished file did not come out right. Reload the page and try again');
    return out;
  }

  async function unzip(z) {
    const v = new DataView(z.buffer, z.byteOffset, z.length), out = []; let e = z.length - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054B50) e--;
    if (e < 0) throw Error('this zip file can\'t be opened. Download it again');
    for (let n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true); n--;) {
      if (v.getUint32(p, true) !== 0x02014B50) throw Error('this zip file is damaged. Download it again');
      const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
      const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      if (!/\.(sfl|zip)$/i.test(name) || /(^|\/)(\._|__MACOSX)/.test(name)) continue;
      const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), body = z.subarray(from, from + size);
      if (method !== 0 && method !== 8) throw Error('this page can\'t open this kind of zip. Unzip it first, then add the files');
      out.push({ name: name.split('/').pop(), bytes: method ? await inflate(body) : body.slice() });
    }
    return out;
  }

  function zip(files) {                        /* stored, no compression */
    const parts = [], dir = []; let at = 0, dirLen = 0;
    for (const { name, bytes } of files) {
      const n = new TextEncoder().encode(name), h = new Uint8Array(30 + n.length), c = new Uint8Array(46 + n.length), a = new DataView(h.buffer), b = new DataView(c.buffer);
      a.setUint32(0, 0x04034B50, true); a.setUint16(4, 20, true); a.setUint16(12, 0x5D92, true);
      a.setUint32(14, crc32(bytes), true); a.setUint32(18, bytes.length, true); a.setUint32(22, bytes.length, true); a.setUint16(26, n.length, true); h.set(n, 30);
      b.setUint32(0, 0x02014B50, true); b.setUint16(4, 20, true); c.set(h.subarray(4, 30), 6); b.setUint32(42, at, true); c.set(n, 46);
      parts.push(h, bytes); dir.push(c); at += h.length + bytes.length; dirLen += c.length;
    }
    const end = new Uint8Array(22), v = new DataView(end.buffer);
    v.setUint32(0, 0x06054B50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, dirLen, true); v.setUint32(16, at, true);
    const out = new Uint8Array(at + dirLen + 22); let o = 0; for (const x of [...parts, ...dir, end]) { out.set(x, o); o += x.length; }
    return out;
  }
  return { sha256, crc32, identify, patch, unzip, zip };
})();

const DATA = [FTX1, FTM510D];
const $ = id => document.getElementById(id), have = {}, note = {};
let radio = DATA[0], busy = false;
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; n.textContent = text; return n; };
const slot = (r, i) => r.id + '/' + i.id;
function choose(id) {
  radio = DATA.find(r => r.id === id) || DATA[0]; $('cheer').replaceChildren();
  for (const n of document.querySelectorAll('input[name=radio]')) n.checked = n.value === radio.id;
  for (const n of document.querySelectorAll('[data-radio]')) n.hidden = n.dataset.radio !== radio.id;
  $('hashes').replaceChildren(...radio.outputs.map(o => el('p', 'hash', o.id + '  ' + o.sha)));
  draw();
}
function draw() {
  $('files').replaceChildren(...radio.inputs.map(i => {
    const k = slot(radio, i), li = el('li', '', ''), s = have[k] ? ['ok', 'Got it: ' + i.need] : note[k] ? ['bad', note[k]] : ['st', 'Still needed: ' + i.need];
    li.append(el('b', '', i.id), el('span', s[0], s[1])); return li;
  }));
  $('cards').replaceChildren(...radio.downloads.map(d => {
    const outs = d.outputs.map(id => radio.outputs.find(o => o.id === id)), missing = outs.map(o => o.input).filter(id => !have[radio.id + '/' + id]);
    const card = el('div', 'card', ''), b = el('button', '', 'Save ' + d.title.replace(/^The/, 'the')), risk = $('risk').checked;
    b.disabled = busy || !risk || missing.length > 0; b.onclick = () => save(b, radio, d, outs);
    card.append(el('h3', '', d.title[0].toUpperCase() + d.title.slice(1)), el('p', '', d.text), el('p', '', missing.length ? 'Add ' + missing.join(', ').replace(/, ([^,]*)$/, ' and $1') + ' first.' : risk ? 'You get one zip file with everything for the SD card.' : 'Check the box above first.'), b);
    return card;
  }));
}
async function take(list) {
  $('msg').textContent = 'Checking…'; const bad = [], seen = new Set();
  await new Promise(r => setTimeout(r, 30));
  const open = async (name, bytes, depth) => {
    if (bytes[0] === 0x50 && bytes[1] === 0x4B && depth < 3) {
      const inside = await CORE.unzip(bytes);
      if (!inside.length) bad.push(name + ': there are no firmware files (.SFL) in this zip.');
      for (const f of inside) await open(f.name, f.bytes, depth + 1);
      return;
    }
    const { radio: r, input, state, why } = CORE.identify(bytes, DATA);
    if (!r) { if (!depth) bad.push(name + ': this is not one of the files you need.'); return; }
    const k = slot(r, input); seen.add(r.id);
    if (state === 'ok') { have[k] = bytes; delete note[k]; }
    else if (!have[k]) note[k] = name + ': ' + (state === 'done' ? 'this file has already been changed. Add ' + input.need + ' instead' : state === 'known' ? why : 'this is a different version, or it is damaged. You need ' + input.need) + '.';
  };
  for (const f of list) { try { await open(f.name, new Uint8Array(await f.arrayBuffer()), 0); } catch (e) { bad.push(f.name + ': ' + e.message + '.'); } }
  $('msg').textContent = bad.join(' ');
  if (seen.size && !seen.has(radio.id)) choose([...seen][0]); else draw();
}
async function save(button, r, d, outs) {
  if (busy) return;
  busy = true; button.disabled = true; button.textContent = 'Working…'; $('msg').textContent = ''; $('cheer').replaceChildren();
  $('drop').classList.add('open');
  await new Promise(done => setTimeout(done, 30));
  try {
    const files = [];
    for (const o of outs) { const i = r.inputs.find(x => x.id === o.input); files.push({ name: r.folder + '/' + o.file, bytes: await CORE.patch(have[slot(r, i)], i, o) }); }
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([CORE.zip(files)], { type: 'application/zip' }));
    a.href = url; a.download = d.zip; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    $('cheer').append(el('b', '', 'Saved.'), ' Look for ' + d.zip + ' in your downloads. The steps below show what to do next.');
  } catch (e) { $('msg').textContent = 'Nothing was saved: ' + e.message + '.'; }
  $('drop').classList.remove('open');
  busy = false; draw();
}
$('pick').onchange = e => { take([...e.target.files]); e.target.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); take([...e.dataTransfer.files]); });
$('risk').onchange = draw;
for (const n of document.querySelectorAll('input[name=radio]')) n.onchange = () => { history.replaceState(null, '', '#' + n.value); choose(n.value); };
for (const n of document.querySelectorAll('.go')) n.onclick = () => $('work').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
/* Pictures that change by themselves: only the ones on screen, never under the mouse or keyboard, and one button stops them all. */
const calm = matchMedia('(prefers-reduced-motion:reduce)'), halts = []; let still = calm.matches;
const hold = on => { still = on; for (const b of halts) { b.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="' + (on ? 'M4 2l12 7-12 7z' : 'M3 2h4v14H3zM11 2h4v14h-4z') + '"/></svg>'; b.setAttribute('aria-label', on ? 'Play the pictures' : 'Stop the pictures'); } };
const auto = (box, every, step) => {
  let wait = every, seen = false, over = false;
  new IntersectionObserver(e => { seen = e[e.length - 1].isIntersecting; }, { threshold: .5 }).observe(box);
  box.addEventListener('pointerenter', e => { over = e.pointerType === 'mouse'; }); box.addEventListener('pointerleave', () => { over = false; });
  setInterval(() => { if (still || !seen || over || document.hidden || box.querySelector(':focus-visible')) return; if ((wait -= 250) <= 0) { wait = every; step(); } }, 250);
  return ms => { wait = Math.max(wait, ms); };
};
for (const s of document.querySelectorAll('.stack')) { let n = 0; auto(s, 2500, () => { s.children[n].className = ''; n = (n + 1) % s.children.length; s.children[n].className = 'on'; }); }
for (const show of document.querySelectorAll('.show')) {
  const rail = show.firstElementChild, slides = [...rail.children], bar = el('div', 'move', ''), where = el('span', '', ''), back = el('button', '', '\u2039'), next = el('button', '', '\u203a');
  let at = 0, aim = -1, timer = 0;
  rail.setAttribute('role', 'group'); rail.setAttribute('aria-label', show.getAttribute('aria-label')); show.removeAttribute('aria-label');
  back.type = next.type = 'button'; back.setAttribute('aria-label', 'Previous picture'); next.setAttribute('aria-label', 'Next picture');
  const most = () => rail.scrollWidth - rail.clientWidth, left = n => Math.min(slides[n].offsetLeft - slides[0].offsetLeft, most());
  const seen = () => Math.max(1, Math.floor((rail.clientWidth + 30) / (slides[0].offsetWidth || 1e9))), stops = () => slides.length - seen() + 1;      /* how many fit side by side */
  const write = () => { const n = seen(); where.textContent = (at + 1) + (n > 1 ? '-' + (at + n) : '') + ' of ' + slides.length; };
  const go = n => { at = aim = (n + stops()) % stops(); write(); rail.scrollTo({ left: left(at), behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); };
  const later = auto(show, 4000, () => go(at + 1)), halt = el('button', 'halt', ''); halt.type = 'button'; halts.push(halt); halt.onclick = () => hold(!still);
  back.onclick = () => { later(12000); go(at - 1); }; next.onclick = () => { later(12000); go(at + 1); };
  for (const e of ['touchstart', 'wheel']) rail.addEventListener(e, () => later(12000), { passive: true });
  rail.onkeydown = e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); later(12000); go(at + d); } };
  const settle = () => { at = slides.slice(0, stops()).reduce((b, _, n) => Math.abs(left(n) - rail.scrollLeft) < Math.abs(left(b) - rail.scrollLeft) - 1 ? n : b, 0); write(); };
  rail.onscroll = () => { clearTimeout(timer); timer = setTimeout(() => { aim = -1; settle(); }, 160); if (aim < 0) settle(); };
  bar.append(back, where, next, halt); show.append(bar); new ResizeObserver(() => { at = Math.min(at, stops() - 1); write(); }).observe(rail);
}
hold(still);
addEventListener('hashchange', () => choose(location.hash.slice(1)));
choose(location.hash.slice(1));
