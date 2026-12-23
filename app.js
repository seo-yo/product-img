const SITE = window.SITE; // 각 페이지(mlb/dx)가 정의
const API = SITE.api + '/search/keyword-filter?sort=SOLD_COUNT&gf=A';
const DETAIL_API = SITE.api + '/goods/';
const PAGE = erp => `${SITE.web}/product-detail/${erp}?gf=A`;
const RESIZE = /\/cdn-cgi\/image\/[^/]+/;
const $out = document.getElementById('out');
const $q = document.getElementById('q');
const $zipAll = document.getElementById('zipAll');
let sections = [];

const norm = s => (s || '').replace(/\s+/g, '').toLowerCase();
const bare = s => s.replace(/-/g, '').toUpperCase();
const styleOf = erp => erp.split('-')[0];
const isCode = q => /^[A-Za-z0-9-]+$/.test(q) && /\d/.test(q);
const orig = u => u.replace(RESIZE, '');
const isVideo = u => /\.mp4(\?|$)/i.test(u);
const thumb = u => u.replace(RESIZE, '/cdn-cgi/image/q=75,w=400,format=auto,fit=scale-down,onerror=redirect');

// 이미지 경로형(M26F3APTB016650BKS / X26FDMDJ67066BKS)·하이픈 없는 품번 → 검색되는 형태(3APTB0166-50BKS / DMDJ67066-BKS) 후보
function terms(q) {
  if (!isCode(q)) return [q];
  const up = q.toUpperCase();
  const core = up.replace(SITE.pathPrefix, '');
  const hyphen = core.includes('-') || core.length < 11 ? core : core.slice(0, -SITE.tail) + '-' + core.slice(-SITE.tail);
  return [...new Set(core === up ? [up, hyphen] : [hyphen, core, up])];
}

async function search(text, page) {
  const r = await fetch(`${API}&page=${page}&text=${encodeURIComponent(text)}`);
  if (!r.ok) throw new Error('검색 실패 (' + r.status + ')');
  return (await r.json()).search;
}

function isExact(sec, g) {
  return sec.code ? bare(g.erpGoodsNo).startsWith(bare(sec.term)) : norm(g.name.pc) === norm(sec.q);
}

function addGoods(sec, s) {
  for (const g of s.goods) {
    const key = styleOf(g.erpGoodsNo);
    let st = sec.styles.get(key);
    if (!st) sec.styles.set(key, st = { key, goods: new Map(), open: false, filled: false });
    st.goods.set(g.erpGoodsNo, g);
    if (isExact(sec, g)) { st.open = true; st.name = st.name || g.name.pc; }
  }
  sec.total = s.pagination.totalItemCount;
  sec.isLast = s.pagination.isLast || !s.goods.length;
}

// 검색 결과에 안 잡힌 색상(팀명이 다른 색상 등)을 품번으로 조회해 채움
async function fill(st) {
  if (st.filled) return;
  st.filled = true;
  const chips = new Map();
  for (const g of st.goods.values()) for (const c of g.colorChips || []) chips.set(c.erpGoodsNo, c);
  await Promise.all([...chips.keys()].filter(erp => !st.goods.has(erp)).map(async erp => {
    try {
      const g = (await search(erp, 1)).goods.find(x => x.erpGoodsNo === erp);
      if (g) st.goods.set(erp, g);
    } catch (e) {}
  }));
  const order = [...chips.keys()];
  const pos = erp => { const i = order.indexOf(erp); return i < 0 ? 999 : i; };
  st.goods = new Map([...st.goods].sort((a, b) => pos(a[0]) - pos(b[0])));
  await Promise.all([...st.goods.values()].map(loadDetail));
}

// 색상마다 상세페이지 이미지 전부를 가져옴(영상 제외). 실패하면 목록 이미지 2장 그대로
async function loadDetail(g) {
  if (g.images) return;
  const list = (g.mainImageUrls || []).filter(u => !isVideo(u));
  g.images = list;
  try {
    const r = await fetch(DETAIL_API + encodeURIComponent(g.erpGoodsNo));
    const imgs = ((await r.json()).mainImageUrls || []).filter(u => !isVideo(u));
    if (imgs.length) g.images = imgs;
  } catch (e) {}
}

async function fillOpen(sec) {
  await Promise.all([...sec.styles.values()].filter(st => st.open).map(fill));
}

async function run(q) {
  const sec = { q, code: isCode(q), term: q, styles: new Map(), page: 1, total: 0, isLast: true, loading: true };
  sections.push(sec);
  render();
  try {
    let s;
    for (const t of terms(q)) { sec.term = t; s = await search(t, 1); if (s.goods.length) break; }
    addGoods(sec, s);
    await fillOpen(sec);
  } catch (e) { sec.error = e.message; }
  sec.loading = false;
  render();
}

async function more(sec, btn) {
  btn.disabled = true;
  try {
    addGoods(sec, await search(sec.term, ++sec.page));
    await fillOpen(sec);
  } catch (e) { sec.error = e.message; }
  render();
}

async function openStyle(st) {
  st.open = true;
  st.name = st.name || [...st.goods.values()][0].name.pc;
  await fill(st);
  render();
}

// ---------- 다운로드 ----------
// 파일명에 못 쓰는 문자만 제거 (공백·한글은 그대로)
const safe = t => (t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
function files(g) {
  const base = safe(g.name.pc) + '_' + safe(g.colorName);
  return (g.images || []).map((u, i) => {
    const url = orig(u);
    const ext = (url.split('?')[0].match(/\.(\w+)$/) || [, 'jpg'])[1];
    return { url, name: `${base}_${i + 1}.${ext}` };
  });
}
const styleFiles = st => [...st.goods.values()].flatMap(files);
const openFiles = () => {
  const seen = new Map();
  for (const sec of sections) for (const st of sec.styles.values()) if (st.open) for (const f of styleFiles(st)) seen.set(f.name, f);
  return [...seen.values()];
};

async function getBlob(url) {
  // 브라우저에 CORS 헤더 없이 캐시된 같은 URL 이 있으면 fetch 가 막힘 → 캐시 안 쓰고 새로 받음
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      return await r.blob();
    } catch (e) {
      if (i) throw new Error(e.message + ' — ' + url.split('/').pop());
    }
  }
}
function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// 2장 이하는 개별 저장, 그 이상은 ZIP 한 개
async function download(list, zipName, btn) {
  const text = btn.matches('.btn');
  const label = btn.textContent;
  btn.disabled = true;
  try {
    if (list.length <= 2) {
      for (const f of list) save(await getBlob(f.url), f.name);
    } else {
      const zip = new JSZip();
      let n = 0;
      await Promise.all(list.map(async f => {
        zip.file(f.name, await getBlob(f.url));
        if (text) btn.textContent = `${++n}/${list.length}`;
      }));
      save(await zip.generateAsync({ type: 'blob' }), zipName);
    }
  } catch (e) {
    alert('다운로드 실패: ' + e.message);
  }
  btn.disabled = false;
  if (text) btn.textContent = label;
}

// ---------- 화면 ----------
function h(tag, props, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.filter(k => k != null));
  return el;
}

function colorCard(st, g) {
  const fs = files(g);
  const chip = (g.colorChips || []).find(c => c.erpGoodsNo === g.erpGoodsNo);
  const dot = h('i', { className: 'dot' });
  if (chip && chip.code) dot.style.background = chip.code;
  return h('div', { className: 'color' },
    h('div', { className: 'info' }, dot, h('b', {}, g.colorName || '-'),
      h('button', { className: 'btn line', disabled: !fs.length, onclick: e => download(fs, safe(g.name.pc) + '_' + safe(g.colorName) + '.zip', e.currentTarget) }, fs.length + '장 받기')),
    h('div', { className: 'sub' }, h('a', { href: PAGE(g.erpGoodsNo), target: '_blank', rel: 'noopener' }, g.erpGoodsNo + ' ↗'), (g.name.pc !== st.name ? ' · ' + g.name.pc : '') + (g.isSoldOut ? ' · 품절' : '')),
    h('div', { className: 'thumbs' }, ...(g.images || []).map((u, i) => {
      const li = (g.mainImageUrls || []).findIndex(x => orig(x) === orig(u));
      return h('button', { className: 'thumb', title: fs[i].name, onclick: e => download([fs[i]], '', e.currentTarget) },
        h('img', { src: thumb(u), alt: fs[i].name, loading: 'lazy' }),
        h('span', { className: li === 0 || li === 1 ? 'on' : '' }, li === 0 ? '대표' : li === 1 ? 'hover' : String(i + 1)));
    })));
}

function styleBlock(st) {
  const goods = [...st.goods.values()];
  const fs = styleFiles(st);
  return h('article', { className: 'style' },
    h('header', {}, h('strong', {}, st.name), h('code', {}, st.key), h('span', {}, goods.length + '색상'),
      h('button', { className: 'btn', disabled: !fs.length, onclick: e => download(fs, safe(st.name) + '.zip', e.currentTarget) }, `전 색상 받기 (${fs.length}장)`)),
    h('div', { className: 'colors' }, ...goods.map(g => colorCard(st, g))));
}

function similarList(sec, closed, hasOpen) {
  return h('div', { className: 'similar' },
    h('h3', {}, (hasOpen ? '비슷한 상품 ' : '후보 ') + closed.length + '개 — 누르면 펼쳐집니다'),
    ...closed.map(st => {
      const g = [...st.goods.values()][0];
      const img = (g.mainImageUrls || [])[0];
      return h('div', { className: 'row', onclick: () => openStyle(st) },
        img && !isVideo(img) ? h('img', { src: thumb(img), alt: '', loading: 'lazy' }) : null,
        h('span', {}, g.name.pc), h('code', {}, st.key),
        h('a', { href: PAGE(g.erpGoodsNo), target: '_blank', rel: 'noopener', onclick: e => e.stopPropagation() }, '상세 ↗'));
    }));
}

function render() {
  $out.replaceChildren(...sections.map(sec => {
    const all = [...sec.styles.values()];
    const open = all.filter(st => st.open), closed = all.filter(st => !st.open);
    return h('section', { className: 'query' },
      h('h2', {}, sec.q, h('small', {}, sec.loading ? '검색 중…' : `검색 결과 ${sec.total}건`)),
      sec.error ? h('p', { className: 'msg' }, sec.error) : null,
      !sec.loading && !sec.error && !all.length ? h('p', { className: 'msg' }, '검색 결과가 없습니다.') : null,
      ...open.map(styleBlock),
      closed.length ? similarList(sec, closed, open.length > 0) : null,
      !sec.loading && !sec.isLast ? h('button', { className: 'btn line more', onclick: e => more(sec, e.currentTarget) }, '더 보기') : null);
  }));
  $zipAll.disabled = !openFiles().length;
}

document.getElementById('form').addEventListener('submit', e => {
  e.preventDefault();
  sections = [];
  const qs = [...new Set($q.value.split(/[,\n]+/).map(s => s.trim()).filter(Boolean))];
  render();
  qs.forEach(run);
});
$q.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); }
});
$zipAll.addEventListener('click', e => download(openFiles(), SITE.key + '_images.zip', e.currentTarget));
