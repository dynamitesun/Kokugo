(function () {
  'use strict';
  const L = window.Lang;
  const N = window.Native;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------- native bridge ----------------
  function sql(q, args) {
    let r;
    try { r = JSON.parse(N.query(q, JSON.stringify((args || []).map(String)))); } catch (e) { console.error(e); return []; }
    if (!Array.isArray(r)) { console.error(r && r.error, q); return []; }
    return r;
  }
  // Android's SQLite may allow only 999 parameters: query IN (...) in chunks.
  function sqlIn(prefix, list, suffix) {
    const out = [];
    for (let i = 0; i < list.length; i += 400) {
      const part = list.slice(i, i + 400);
      out.push(...sql(prefix + '(' + part.map(() => '?').join(',') + ')' + (suffix || ''), part));
    }
    return out;
  }
  const Pref = {
    get(k, d) { try { const v = N.getPref(k); return v == null || v === '' ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { N.setPref(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
  };

  let settings = Object.assign({ size: 100, theme: 'auto', furigana: true, examples: true, tapMode: 'open' }, Pref.get('settings', {}));
  delete settings.mode;
  let historyList = Pref.get('history', []); // [{id, w, r, k, t}]
  let book = Pref.get('book', []); // [{id, w, r, k, g, t}]
  let recent = Pref.get('recent', []); // query strings
  const saveSettings = () => Pref.set('settings', settings);

  // ---------------- theme ----------------
  function applyTheme() {
    let dark = settings.theme === 'dark';
    if (settings.theme === 'auto') { try { dark = N.isNight() === true || N.isNight() === 'true'; } catch (e) { dark = false; } }
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--fs', (16 * settings.size / 100) + 'px');
    document.documentElement.classList.toggle('nofuri', !settings.furigana);
    try { N.setBars(dark ? '#14120f' : '#f4efe4', dark ? '#1d1a15' : '#fffcf5', !dark); } catch (e) { /* ignore */ }
  }
  window.kokugoTheme = applyTheme;

  // ---------------- state & navigation ----------------
  let tab = 'search';
  let stack = []; // pages pushed over the tab root: {type:'entry', id}
  let mode = 'head'; // always start in headword mode
  let query = '';
  const scrollMemo = {};

  const view = $('#view');
  const qEl = $('#q');

  function setTab(t) {
    tab = t;
    stack = [];
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    closeSheet();
    render();
  }

  function push(page) {
    scrollMemo[depthKey()] = view.scrollTop;
    stack.push(page);
    closeSheet();
    render();
    view.scrollTop = 0;
  }

  function depthKey() { return tab + ':' + stack.length; }

  function back() {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (stack.length) {
      stack.pop();
      render();
      view.scrollTop = scrollMemo[depthKey()] || 0;
      return true;
    }
    if (tab !== 'search') { setTab('search'); return true; }
    if (query) { setQuery(''); return true; }
    return false;
  }
  window.kokugoBack = back;

  function render() {
    const page = stack[stack.length - 1];
    $('#searchbar').hidden = !(tab === 'search' && !page);
    hideHl();
    if (page && page.type === 'entry') return renderEntry(page.id, page);
    if (tab === 'search') return renderSearch();
    if (tab === 'history') return renderHistory();
    if (tab === 'book') return renderBook();
    if (tab === 'settings') return renderSettings();
  }

  // ---------------- search ----------------
  const SEL = 'e.id, e.word, e.reading, e.pos, e.pos_title, e.common, e.kj, substr(e.gloss,1,90), length(e.gloss)';

  function rowObj(r) {
    return { id: r[0], word: r[1], reading: r[2], pos: r[3], posTitle: r[4], common: r[5], kj: r[6], gloss: r[7], glen: r[8] };
  }

  function rankSort(a, b) {
    return (a.depth - b.depth) || (a.w - b.w) || (b.common - a.common) || (b.glen - a.glen) || (a.id - b.id);
  }

  // Exact + de-inflected matches for a normalised string.
  function exactMatches(qn) {
    const cands = L.deinflect(qn);
    const byText = new Map(cands.map((c) => [c.t, c]));
    const rows = sqlIn('SELECT k.k, MIN(k.w), ' + SEL + ' FROM keys k JOIN entries e ON e.id = k.entry WHERE k.k IN ',
      cands.map((c) => c.t), ' GROUP BY e.id, k.k');
    const best = new Map();
    for (const r of rows) {
      const c = byText.get(r[0]);
      const o = rowObj(r.slice(2));
      if (!c || !L.posOk(c, o.pos)) continue;
      o.w = r[1]; o.depth = c.depth; o.reasons = c.reasons; o.key = r[0];
      const prev = best.get(o.id);
      if (!prev || rankSort(o, prev) < 0) best.set(o.id, o);
    }
    return Array.from(best.values()).sort(rankSort);
  }

  function prefixMatches(qn, col, limit) {
    const rows = sql('SELECT MIN(k.w), MIN(length(k.k)), ' + SEL + ' FROM keys k JOIN entries e ON e.id = k.entry WHERE k.' + col +
      ' > ? AND k.' + col + ' < ? GROUP BY e.id ORDER BY MIN(length(k.k)), e.common DESC, MIN(k.w), length(e.gloss) DESC LIMIT ' + limit,
    [qn, qn + '￿']);
    return rows.map((r) => Object.assign(rowObj(r.slice(2)), { w: r[0], depth: 9 }));
  }

  function globMatches(qn, limit) {
    const pat = qn.replace(/\[/g, '[[]');
    const rows = sql('SELECT MIN(k.w), ' + SEL + ' FROM keys k JOIN entries e ON e.id = k.entry WHERE k.k GLOB ? GROUP BY e.id ' +
      'ORDER BY MIN(length(k.k)), e.common DESC, length(e.gloss) DESC LIMIT ' + limit, [pat]);
    return rows.map((r) => Object.assign(rowObj(r.slice(1)), { w: r[0], depth: 9 }));
  }

  function meaningMatches(raw, limit) {
    const s = raw.trim().normalize('NFKC').replace(/[\\%_]/g, (c) => '\\' + c);
    const rows = sql('SELECT ' + SEL.replace('substr(e.gloss,1,90)', 'e.gloss') + ' FROM entries e WHERE e.gloss LIKE ? ESCAPE \'\\\' ' +
      'ORDER BY e.common DESC, length(e.word), length(e.gloss) DESC LIMIT ' + limit, ['%' + s + '%']);
    return rows.map(rowObj);
  }

  function runSearch(raw) {
    const out = { exact: [], more: [], romaji: null };
    let qn = L.norm(raw);
    if (!qn) return out;
    if (/^[a-z' -]+$/.test(qn)) {
      const k = L.romaToHira(qn);
      if (k && L.isKana(k)) { out.romaji = k; qn = k; }
    }
    if (mode === 'mean') { out.more = meaningMatches(raw, 150); out.meanQ = raw.trim().normalize('NFKC'); return out; }
    if (/[*?]/.test(qn)) { out.more = globMatches(mode === 'end' && !qn.startsWith('*') ? '*' + qn : qn, 150); return out; }
    if (mode === 'end') {
      const rq = Array.from(qn).reverse().join('');
      const ex = sql('SELECT MIN(k.w), ' + SEL + ' FROM keys k JOIN entries e ON e.id = k.entry WHERE k.rk = ? GROUP BY e.id', [rq])
        .map((r) => Object.assign(rowObj(r.slice(1)), { w: r[0], depth: 0 })).sort(rankSort);
      const seen = new Set(ex.map((o) => o.id));
      out.exact = ex;
      out.more = prefixMatches(rq, 'rk', 150).filter((o) => !seen.has(o.id));
      return out;
    }
    out.exact = exactMatches(qn);
    const seen = new Set(out.exact.map((o) => o.id));
    out.more = prefixMatches(qn, 'k', 100).filter((o) => !seen.has(o.id));
    return out;
  }

  function resultItem(o, extra) {
    const kana = L.isKana(o.word);
    const kj = kana && o.kj ? '<span class="r-kj">【' + esc(o.kj) + '】</span>' : '';
    const rd = !kana && o.reading ? '<span class="r-read">' + esc(o.reading) + '</span>' : '';
    let gloss = esc(o.gloss.split('／')[0]);
    if (extra && extra.mark) {
      const g = o.gloss.split('／').find((x) => x.includes(extra.mark)) || o.gloss;
      const i = g.indexOf(extra.mark);
      const start = Math.max(0, i - 18);
      gloss = (start ? '…' : '') + esc(g.slice(start, i)) + '<mark>' + esc(extra.mark) + '</mark>' + esc(g.slice(i + extra.mark.length, i + 60));
    }
    const note = o.reasons && o.reasons.length
      ? '<div class="r-note">' + esc(o.key) + ' ← ' + esc(o.reasons.slice().reverse().join('・')) + '</div>' : '';
    return '<li class="res" data-id="' + o.id + '"><div class="r-head"><span class="r-word">' + esc(o.word) + '</span>' + kj + rd +
      '<span class="r-pos">' + esc(o.posTitle) + '</span></div><div class="r-gloss">' + gloss + '</div>' + note + '</li>';
  }

  let searchTimer = 0;
  function setQuery(v) {
    qEl.value = v;
    query = v;
    $('#clear').hidden = !v;
    renderSearch();
  }

  function renderSearch() {
    $$('.modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    if (!query.trim()) return renderHome();
    const t0 = Date.now();
    const r = runSearch(query);
    let html = '';
    if (r.romaji) html += '<div class="romaji-note">ローマ字 → <b>' + esc(r.romaji) + '</b> で検索</div>';
    if (!r.exact.length && !r.more.length) {
      html += '<div class="empty"><span class="big">無</span>見つかりませんでした' +
        (mode === 'head' ? '<br><span class="small">「意味から」で定義文を検索できます</span>' : '') + '</div>';
    } else {
      html += '<ul class="results">';
      for (const o of r.exact) html += resultItem(o);
      if (r.exact.length && r.more.length) html += '</ul><div class="sec-label">' + (mode === 'end' ? '後方一致' : '前方一致') + '</div><ul class="results">';
      for (const o of r.more) html += resultItem(o, r.meanQ ? { mark: r.meanQ } : null);
      html += '</ul>';
      const n = r.exact.length + r.more.length;
      html += '<div class="more">' + n + '件' + (n >= 100 ? '（上位のみ表示）' : '') + ' · ' + (Date.now() - t0) + 'ms</div>';
    }
    view.innerHTML = html;
  }

  function dayIndex() { const d = new Date(); return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000); }

  let commonCount = null;
  function renderHome() {
    const POOL = "common BETWEEN 38 AND 52 AND pos NOT LIKE 'name%' AND length(gloss) > 12";
    if (commonCount == null) { const r = sql('SELECT count(*) FROM entries WHERE ' + POOL); commonCount = r.length ? r[0][0] : 0; }
    let html = '<div class="pad">';
    if (commonCount) {
      const off = (dayIndex() * 7919) % commonCount;
      const w = sql('SELECT e.id, e.word, e.reading, e.kj, e.pos_title, e.gloss FROM entries e WHERE ' + POOL + ' ORDER BY id LIMIT 1 OFFSET ' + off)[0];
      if (w) {
        const kana = L.isKana(w[1]);
        html += '<div class="card res-card" data-id="' + w[0] + '"><div class="card-label">今日のことば</div>' +
          (!kana && w[2] ? '<div class="wotd-read">' + esc(w[2]) + '</div>' : '') +
          '<div class="wotd-word">' + esc(w[1]) + (kana && w[3] ? '<span class="r-kj">【' + esc(w[3]) + '】</span>' : '') + '</div>' +
          '<div class="wotd-gloss">' + esc(w[5].split('／')[0]) + '</div></div>';
      }
    }
    if (recent.length) {
      html += '<div class="card"><div class="row-between"><div class="card-label" style="margin:0">最近の検索</div>' +
        '<button class="text-btn" data-act="clear-recent">消去</button></div><div class="chips">' +
        recent.slice(0, 16).map((q) => '<button class="chip" data-q="' + esc(q) + '">' + esc(q) + '</button>').join('') + '</div></div>';
    }
    html += '<div class="card"><div class="card-label">使い方</div><ul class="tips">' +
      '<li>活用形のままでOK：<b>食べた</b>・<b>書かれて</b>・<b>きれいだった</b></li>' +
      '<li>ローマ字でも：<b>tabemono</b></li>' +
      '<li>ワイルドカード：<b>*的</b>・<b>?気</b>（後方一致もあります）</li>' +
      '<li>定義や例文の中の言葉をタップすると、その言葉のページへ</li>' +
      '<li>他のアプリで文字を選択 →「国語辞典」で検索</li></ul></div>';
    const total = sql("SELECT v FROM meta WHERE k='entries'");
    if (total.length) html += '<div class="muted small" style="text-align:center">収録 ' + Number(total[0][0]).toLocaleString() + ' 項目 · オフライン</div>';
    html += '</div>';
    view.innerHTML = html;
  }

  function rememberQuery(q) {
    q = q.trim();
    if (!q) return;
    recent = [q].concat(recent.filter((x) => x !== q)).slice(0, 30);
    Pref.set('recent', recent);
  }

  // ---------------- entry page ----------------
  function loadEntries(id) {
    const rows = sql('SELECT id, word, reading, pos, pos_title, common, kj, body FROM entries WHERE word = (SELECT word FROM entries WHERE id = ?) ' +
      'ORDER BY (id = ?) DESC, id', [id, id]);
    return rows.map((r) => ({ id: r[0], word: r[1], reading: r[2], pos: r[3], posTitle: r[4], common: r[5], kj: r[6], body: JSON.parse(r[7]) }));
  }

  // Text with furigana (flat [start, len, reading, ...], code-point offsets)
  // and optional bold spans [[a, b], ...] for the headword in examples.
  function richHtml(text, furi, bold) {
    const chars = Array.from(text || '');
    const n = chars.length;
    const open = new Array(n + 1).fill(0), close = new Array(n + 1).fill(0);
    for (const [a, b] of bold || []) {
      if (a >= 0 && b <= n && a < b) { open[a]++; close[b]++; }
    }
    const rubyAt = new Map();
    if (settings.furigana && furi) {
      for (let i = 0; i + 2 < furi.length; i += 3) {
        const a = furi[i], len = furi[i + 1];
        if (a >= 0 && len > 0 && a + len <= n && !rubyAt.has(a)) rubyAt.set(a, [len, furi[i + 2]]);
      }
    }
    let out = '';
    let i = 0;
    const tags = (k) => '</b>'.repeat(close[k]) + '<b>'.repeat(open[k]);
    while (i < n) {
      const r = rubyAt.get(i);
      if (r) {
        const [len, rt] = r;
        let inner = '';
        for (let k = i; k < i + len; k++) { if (k > i) inner += tags(k); inner += esc(chars[k]); }
        out += tags(i) + '<ruby>' + inner + '<rt>' + esc(rt) + '</rt></ruby>';
        i += len;
      } else {
        out += tags(i) + esc(chars[i]);
        i++;
      }
    }
    return out + '</b>'.repeat(close[n]);
  }

  const REL = [['syn', '類義語'], ['ant', '対義語'], ['rel', '関連語'], ['der', '派生語'], ['prv', '熟語・成句'], ['phr', '成句'],
    ['col', '連語'], ['hyper', '上位語'], ['hypo', '下位語'], ['abbr', '略語'], ['hom', '同音語']];

  function chips(words) {
    return '<div class="chips wrap-tight">' + words.map((w) => '<button class="chip link" data-w="' + esc(w) + '">' + esc(w) + '</button>').join('') + '</div>';
  }

  function isBooked(id) { return book.some((b) => b.id === id); }

  function renderEntry(id, page) {
    const ents = loadEntries(id);
    if (!ents.length) { view.innerHTML = '<div class="empty">項目が見つかりません</div>'; return; }
    const main = ents[0];
    const kana = L.isKana(main.word);
    const allKj = [];
    ents.forEach((e) => (e.body.kj || []).forEach((k) => { if (!allKj.includes(k)) allKj.push(k); }));
    const readings = [];
    ents.forEach((e) => [e.reading].concat(e.body.rd || []).forEach((r) => { if (r && r !== e.word && !readings.includes(r)) readings.push(r); }));

    addHistory(main);
    let html = '<div class="topbar"><button class="back" data-act="back" aria-label="戻る">‹</button>' +
      '<div class="tb-title">' + esc(main.word) + '</div>' +
      '<button class="star' + (isBooked(main.id) ? ' on' : '') + '" data-act="star" data-id="' + main.id + '" aria-label="単語帳">' +
      (isBooked(main.id) ? '★' : '☆') + '</button></div><article class="entry">';
    if (page && ((page.alts && page.alts.length) || page.note)) {
      html += '<div class="cands">' + (page.note ? '<span class="sh-note">' + esc(page.note) + '</span>' : '') +
        (page.alts && page.alts.length ? '<span class="muted small">ほかの候補</span>' +
          page.alts.map((a) => '<button class="chip link" data-open="' + a.id + '">' + esc(a.w) + '</button>').join('') : '') + '</div>';
    }
    if (!kana && readings.length) html += '<div class="hw-read">' + esc(readings.join('・')) + '</div>';
    html += '<h1 class="hw">' + esc(main.word) + (kana && allKj.length ? '<span class="kj">【' + esc(allKj.join('・')) + '】</span>' : '') + '</h1>';
    if (!kana && allKj.length) html += '<div class="alt">表記：' + esc(allKj.join('・')) + '</div>';
    const alts = [];
    ents.forEach((e) => (e.body.alt || []).forEach((a) => { if (!alts.includes(a) && a !== main.word) alts.push(a); }));
    if (alts.length) html += '<div class="alt">別表記：' + esc(alts.join('・')) + '</div>';

    const kr = ents.find((e) => (e.body.on && e.body.on.length) || (e.body.kun && e.body.kun.length));
    if (kr) {
      html += '<dl class="kanji-rd">';
      if (kr.body.on && kr.body.on.length) html += '<dt>音</dt><dd>' + esc(kr.body.on.join('・')) + '</dd>';
      if (kr.body.kun && kr.body.kun.length) html += '<dt>訓</dt><dd>' + esc(kr.body.kun.join('・')) + '</dd>';
      html += '</dl>';
    }

    for (const e of ents) {
      const b = e.body;
      html += '<section class="pos-block"><span class="pos">' + esc(e.posTitle) + (e.pos.includes('|vs') ? '<span class="vs">スル</span>' : '') + '</span>';
      html += '<ol class="senses' + (b.s.length === 1 ? ' single' : '') + '">';
      for (const s of b.s) {
        html += '<li class="sense"><div class="gloss tl">' + (s.t || []).map((t) => '<span class="tag">' + esc(t) + '</span>').join('') +
          s.g.map((g, i) => (i ? '<br>' : '') + richHtml(g, s.fg && s.fg[i])).join('') + '</div>';
        if (s.f && s.f.length) html += '<div class="formof">→ ' + s.f.map((w) => '<button class="chip link" data-w="' + esc(w) + '">' + esc(w) + '</button>').join(' ') + '</div>';
        if (settings.examples && s.e && s.e.length) {
          html += '<ul class="exs">' + s.e.map((x) => '<li class="ex tl">' + richHtml(x[0], x[3], x[2]) +
            (x[1] ? '<span class="ex-ref">' + esc(x[1]) + '</span>' : '') + '</li>').join('') + '</ul>';
        }
        html += '</li>';
      }
      html += '</ol>';
      if (b.n && b.n.length) html += '<div class="notes tl">' + b.n.map(esc).join('<br>') + '</div>';
      html += '</section>';
    }

    const ety = [], etyF = [];
    ents.forEach((e) => (e.body.et || []).forEach((t, i) => { if (!ety.includes(t)) { ety.push(t); etyF.push((e.body.etf || [])[i]); } }));
    if (ety.length) html += '<div class="sub-h">語源</div>' + ety.map((t, i) => '<p class="ety tl">' + richHtml(t, etyF[i]).replace(/\n/g, '<br>') + '</p>').join('');

    for (const [k, label] of REL) {
      const ws = [];
      ents.forEach((e) => (e.body[k] || []).forEach((w) => { if (!ws.includes(w) && w !== main.word) ws.push(w); }));
      if (ws.length) html += '<div class="sub-h">' + label + '</div>' + chips(ws);
    }
    html += '<div class="tap-hint">' + (settings.tapMode === 'popup' ? '定義や例文の中の言葉をタップすると意味を表示します' : '定義や例文の中の言葉をタップすると、その言葉のページに移動します（戻るで元のページへ）') + '</div></article>';
    view.innerHTML = html;
  }

  function addHistory(e) {
    historyList = [{ id: e.id, w: e.word, r: e.reading, k: e.kj, t: Date.now() }].concat(historyList.filter((h) => h.id !== e.id)).slice(0, 300);
    Pref.set('history', historyList);
  }

  function toggleBook(id) {
    if (isBooked(id)) {
      book = book.filter((b) => b.id !== id);
      toast('単語帳から削除しました');
    } else {
      const r = sql('SELECT id, word, reading, kj, gloss FROM entries WHERE id = ?', [id])[0];
      if (!r) return;
      book = [{ id: r[0], w: r[1], r: r[2], k: r[3], g: r[4].split('／')[0].slice(0, 120), t: Date.now() }].concat(book);
      toast('単語帳に追加しました');
    }
    Pref.set('book', book);
  }

  // Open the entry whose headword is exactly w; otherwise search for it.
  function openWord(w) {
    const r = sql('SELECT id FROM entries WHERE word = ? ORDER BY common DESC, length(gloss) DESC LIMIT 1', [w]);
    if (r.length) { push({ type: 'entry', id: r[0][0] }); return; }
    const m = exactMatches(L.norm(w));
    if (m.length) { push({ type: 'entry', id: m[0].id }); return; }
    tab = 'search'; stack = [];
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'search'));
    mode = 'head';
    setQuery(w);
    render();
  }

  // ---------------- tap to look up ----------------
  function caretAt(x, y) {
    let node = null, off = 0;
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      if (r) { node = r.startContainer; off = r.startOffset; }
    } else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) { node = p.offsetNode; off = p.offset; }
    }
    if (!node || node.nodeType !== 3) return null;
    // the caret may sit after the tapped character: pick the char whose box holds the point
    for (const o of [off, off - 1]) {
      if (o < 0 || o >= node.data.length) continue;
      const rg = document.createRange();
      rg.setStart(node, o); rg.setEnd(node, o + 1);
      const b = rg.getBoundingClientRect();
      if (x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 2 && y <= b.bottom + 2) return { node, off: o };
    }
    return off < node.data.length ? { node, off } : null;
  }

  function textFrom(zone, node, off, max) {
    // Text from (node, off) onward inside zone, skipping furigana.
    const walker = document.createTreeWalker(zone, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('rt') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let s = '', started = false, n;
    while ((n = walker.nextNode())) {
      if (n === node) { started = true; s += n.data.slice(off); } else if (started) s += n.data;
      if (s.length >= max) break;
    }
    return s.slice(0, max);
  }

  function longestMatch(text) {
    const chars = Array.from(text);
    let n = 0;
    while (n < chars.length && n < 14 && L.isJpChar(chars[n])) n++;
    if (!n) return null;
    const all = [];
    const meta = new Map();
    for (let len = 1; len <= n; len++) {
      const piece = L.norm(chars.slice(0, len).join(''));
      for (const c of L.deinflect(piece, 3).slice(0, 60)) {
        if (!meta.has(c.t)) { meta.set(c.t, []); all.push(c.t); }
        meta.get(c.t).push(Object.assign({ len }, c));
      }
    }
    const rows = sqlIn('SELECT k.k, MIN(k.w), ' + SEL + ' FROM keys k JOIN entries e ON e.id = k.entry WHERE k.k IN ', all, ' GROUP BY e.id, k.k');
    let best = null;
    const found = [];
    for (const r of rows) {
      const o = rowObj(r.slice(2));
      for (const c of meta.get(r[0]) || []) {
        if (!L.posOk(c, o.pos)) continue;
        found.push(Object.assign({}, o, { w: r[1], depth: c.depth, len: c.len, reasons: c.reasons, key: r[0] }));
      }
    }
    for (const f of found) if (!best || f.len > best.len) best = f;
    if (!best) return null;
    const pick = new Map();
    found.filter((f) => f.len === best.len).sort(rankSort).forEach((f) => { if (!pick.has(f.id)) pick.set(f.id, f); });
    return { len: best.len, entries: Array.from(pick.values()).slice(0, 4) };
  }

  function showHl(node, off, len) {
    const hl = $('#hl');
    try {
      const rg = document.createRange();
      rg.setStart(node, off);
      rg.setEnd(node, Math.min(node.data.length, off + len));
      const rects = rg.getClientRects();
      if (!rects.length) return;
      const b = rects[0];
      const host = view.getBoundingClientRect();
      if (hl.parentElement !== view) view.appendChild(hl);
      Object.assign(hl.style, {
        left: (b.left - host.left + view.scrollLeft - 1) + 'px', top: (b.top - host.top + view.scrollTop - 1) + 'px',
        width: (Array.from(rects).filter((x) => Math.abs(x.top - b.top) < 2).reduce((w, x) => w + x.width, 0) + 2) + 'px',
        height: (b.height + 2) + 'px',
      });
      hl.hidden = false;
    } catch (e) { /* ignore */ }
  }
  function hideHl() { const hl = $('#hl'); if (hl) hl.hidden = true; }

  function lookupAt(zone, x, y) {
    const c = caretAt(x, y);
    if (!c || !L.isJpChar(c.node.data[c.off])) return false;
    const text = textFrom(zone, c.node, c.off, 20);
    const m = longestMatch(text);
    if (!m) { toast('見つかりませんでした'); return true; }
    const inSheet = !!zone.closest('#sheet');
    if (!inSheet) showHl(c.node, c.off, m.len);
    if (settings.tapMode === 'popup') { openSheet(m); return true; }
    const first = m.entries[0];
    const alts = [];
    m.entries.forEach((e) => { if (e.word !== first.word && !alts.some((a) => a.w === e.word)) alts.push({ id: e.id, w: e.word }); });
    const note = first.reasons && first.reasons.length ? first.key + ' ← ' + first.reasons.slice().reverse().join('・') : '';
    setTimeout(() => push({ type: 'entry', id: first.id, alts, note }), inSheet ? 0 : 140);
    return true;
  }

  function openSheet(m) {
    const ids = m.entries.map((e) => e.id);
    const bodies = new Map(sqlIn('SELECT id, body FROM entries WHERE id IN ', ids).map((r) => [r[0], JSON.parse(r[1])]));
    let html = '<div class="grip"></div>';
    for (const e of m.entries) {
      const b = bodies.get(e.id) || { s: [] };
      const kana = L.isKana(e.word);
      html += '<div class="sh-ent"><div class="sh-head"><span class="sh-word">' + esc(e.word) + '</span>' +
        (kana && e.kj ? '<span class="r-kj">【' + esc(e.kj) + '】</span>' : '') +
        (!kana && e.reading ? '<span class="r-read">' + esc(e.reading) + '</span>' : '') +
        '<span class="r-pos">' + esc(e.posTitle) + '</span></div>' +
        (e.reasons && e.reasons.length ? '<div class="sh-note">' + esc(e.key) + ' ← ' + esc(e.reasons.slice().reverse().join('・')) + '</div>' : '') +
        '<ol class="sh-gloss">' + b.s.slice(0, 3).map((s) => '<li class="tl">' + (s.t || []).map((t) => '<span class="tag">' + esc(t) + '</span>').join('') +
          s.g.map((g, i) => richHtml(g, s.fg && s.fg[i])).join(' ') + '</li>').join('') + '</ol>' +
        (b.s.length > 3 ? '<div class="muted small">ほか ' + (b.s.length - 3) + ' 件の語義</div>' : '') +
        '<div class="sh-actions"><button class="btn" data-open="' + e.id + '">詳しく見る</button>' +
        '<button class="btn ghost" data-star="' + e.id + '">' + (isBooked(e.id) ? '★ 登録済み' : '☆ 単語帳') + '</button></div></div>';
    }
    const sh = $('#sheet');
    sh.innerHTML = html;
    sh.hidden = false;
    sh.scrollTop = 0;
    $('#sheet-bg').hidden = false;
  }

  function closeSheet() {
    $('#sheet').hidden = true;
    $('#sheet-bg').hidden = true;
    hideHl();
  }

  // ---------------- history / book ----------------
  function listItem(h, sub) {
    const kana = L.isKana(h.w);
    return '<li class="res" data-id="' + h.id + '"><div class="r-head"><span class="r-word">' + esc(h.w) + '</span>' +
      (kana && h.k ? '<span class="r-kj">【' + esc(h.k) + '】</span>' : '') +
      (!kana && h.r ? '<span class="r-read">' + esc(h.r) + '</span>' : '') + '</div>' + (sub ? '<div class="r-gloss">' + esc(sub) + '</div>' : '') + '</li>';
  }

  function renderHistory() {
    let html = '<div class="list-head"><h2>履歴</h2>' + (historyList.length ? '<button class="text-btn" data-act="clear-history">すべて消去</button>' : '') + '</div>';
    if (!historyList.length) html += '<div class="empty"><span class="big">歴</span>まだ履歴はありません</div>';
    else html += '<ul class="results">' + historyList.map((h) => listItem(h, timeAgo(h.t))).join('') + '</ul>';
    view.innerHTML = html;
  }

  function renderBook() {
    let html = '<div class="list-head"><h2>単語帳 <span class="muted small">' + book.length + '語</span></h2>' +
      (book.length ? '<button class="text-btn" data-act="export">書き出す</button>' : '') + '</div>';
    if (!book.length) html += '<div class="empty"><span class="big">帳</span>項目ページの ☆ で単語を登録できます</div>';
    else html += '<ul class="results">' + book.map((b) => listItem(b, b.g)).join('') + '</ul>';
    view.innerHTML = html;
  }

  function timeAgo(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'たった今';
    if (s < 3600) return Math.floor(s / 60) + '分前';
    if (s < 86400) return Math.floor(s / 3600) + '時間前';
    if (s < 86400 * 30) return Math.floor(s / 86400) + '日前';
    const d = new Date(t);
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }

  // ---------------- settings ----------------
  function renderSettings() {
    const meta = {};
    sql('SELECT k, v FROM meta').forEach((r) => { meta[r[0]] = r[1]; });
    const seg = (key, opts) => '<div class="seg">' + opts.map(([v, l]) => '<button data-set="' + key + '" data-val="' + v + '" class="' +
      (settings[key] === v ? 'on' : '') + '">' + l + '</button>').join('') + '</div>';
    const sw = (key) => '<button class="switch' + (settings[key] ? ' on' : '') + '" data-toggle="' + key + '" aria-label="' + key + '"></button>';
    view.innerHTML = '<div class="list-head"><h2>設定</h2></div>' +
      '<div class="set-title">表示</div><div class="set-group">' +
      '<div class="set-row" style="display:block"><div class="row-between" style="margin:0"><span>文字の大きさ</span><span class="muted" id="size-val">' + settings.size + '%</span></div>' +
      '<input type="range" min="85" max="160" step="5" value="' + settings.size + '" id="size">' +
      '<div class="size-preview">言葉は心の使いである。</div></div>' +
      '<div class="set-row"><span class="lbl">言葉をタップしたとき<small>定義・例文の中の言葉</small></span>' +
      seg('tapMode', [['open', 'すぐ開く'], ['popup', 'ポップアップ']]) + '</div>' +
      '<div class="set-row"><span>テーマ</span>' + seg('theme', [['auto', '自動'], ['light', 'ライト'], ['dark', 'ダーク']]) + '</div>' +
      '<div class="set-row"><span class="lbl">ふりがな<small>定義・例文・語源のすべての漢字に読みを表示</small></span>' + sw('furigana') + '</div>' +
      '<div class="set-row"><span class="lbl">例文を表示<small>語義ごとの用例</small></span>' + sw('examples') + '</div></div>' +
      '<div class="set-title">データ</div><div class="set-group">' +
      '<div class="set-row"><span>単語帳を書き出す</span><button class="text-btn" data-act="export">共有</button></div>' +
      '<div class="set-row"><span>履歴を消去</span><button class="text-btn" data-act="clear-history">消去</button></div>' +
      '<div class="set-row"><span>検索履歴を消去</span><button class="text-btn" data-act="clear-recent">消去</button></div></div>' +
      '<div class="set-title">この辞書について</div><div class="set-group"><div class="about">' +
      '収録項目：' + Number(meta.entries || 0).toLocaleString() + '<br>' +
      '辞書データ：ウィクショナリー日本語版（Japanese Wiktionary）の執筆者による。kaikki.org（wiktextract）で抽出、' +
      '読みの一部は英語版ウィクショナリーで補完。ライセンス：<a href="https://creativecommons.org/licenses/by-sa/4.0/deed.ja">CC BY-SA 4.0</a>。<br>' +
      'データ作成日：' + esc(meta.built || '') + '<br>アプリ：Cinderbyte Studios · 完全オフライン動作</div></div>';
  }

  // ---------------- toast ----------------
  let toastTimer = 0;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 1600);
  }

  // ---------------- events ----------------
  qEl.addEventListener('input', () => {
    query = qEl.value;
    $('#clear').hidden = !query;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSearch, 110);
  });
  qEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { rememberQuery(qEl.value); qEl.blur(); }
  });
  $('#clear').addEventListener('click', () => { setQuery(''); qEl.focus(); });
  $$('.modes button').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode; renderSearch();
  }));
  $$('#tabs button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tab === tab && !stack.length && tab === 'search') { qEl.focus(); return; }
    setTab(b.dataset.tab);
  }));
  $('#sheet-bg').addEventListener('click', closeSheet);

  document.addEventListener('click', (e) => {
    const t = e.target;
    const act = t.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'back') back();
      else if (a === 'star') { toggleBook(Number(act.dataset.id)); render(); }
      else if (a === 'clear-recent') { recent = []; Pref.set('recent', recent); render(); toast('検索履歴を消去しました'); }
      else if (a === 'clear-history') { historyList = []; Pref.set('history', historyList); render(); toast('履歴を消去しました'); }
      else if (a === 'export') {
        if (!book.length) { toast('単語帳は空です'); return; }
        const text = book.map((b) => b.w + (b.k && L.isKana(b.w) ? '【' + b.k + '】' : (b.r && b.r !== b.w ? '（' + b.r + '）' : '')) + '\t' + b.g).join('\n');
        try { N.share('国語辞典 単語帳', text); } catch (err) { toast('共有できませんでした'); }
      }
      return;
    }
    const op = t.closest('[data-open]');
    if (op) { push({ type: 'entry', id: Number(op.dataset.open) }); return; }
    const st = t.closest('[data-star]');
    if (st) {
      const id = Number(st.dataset.star);
      toggleBook(id);
      st.textContent = isBooked(id) ? '★ 登録済み' : '☆ 単語帳';
      if (stack.length) { const s = $('.topbar .star'); if (s && Number(s.dataset.id) === id) { s.classList.toggle('on', isBooked(id)); s.textContent = isBooked(id) ? '★' : '☆'; } }
      return;
    }
    const w = t.closest('[data-w]');
    if (w) { openWord(w.dataset.w); return; }
    const q = t.closest('[data-q]');
    if (q) { mode = 'head'; setQuery(q.dataset.q); return; }
    const set = t.closest('[data-set]');
    if (set) { settings[set.dataset.set] = set.dataset.val; saveSettings(); applyTheme(); render(); return; }
    const tg = t.closest('[data-toggle]');
    if (tg) { settings[tg.dataset.toggle] = !settings[tg.dataset.toggle]; saveSettings(); applyTheme(); render(); return; }
    const zone = t.closest('.tl');
    if (zone && lookupAt(zone, e.clientX, e.clientY)) return;
    const res = t.closest('[data-id]');
    if (res && (res.classList.contains('res') || res.classList.contains('res-card'))) {
      if (tab === 'search' && !stack.length && query) rememberQuery(query);
      push({ type: 'entry', id: Number(res.dataset.id) });
    }
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'size') {
      settings.size = Number(e.target.value);
      $('#size-val').textContent = settings.size + '%';
      applyTheme();
      saveSettings();
    }
  });
  view.addEventListener('scroll', () => { if (!$('#hl').hidden && $('#sheet').hidden) hideHl(); }, { passive: true });

  // Text sent from another app (選択 → 国語辞典, or 共有).
  window.kokugoExternal = function () {
    let t = '';
    try { t = N.takePendingQuery() || ''; } catch (e) { t = ''; }
    t = t.trim().slice(0, 60);
    if (!t) return;
    tab = 'search'; stack = [];
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'search'));
    mode = 'head';
    closeSheet();
    setQuery(t);
    render();
    rememberQuery(t);
    const first = $('.res');
    if (first && runSearch(t).exact.length === 1) push({ type: 'entry', id: Number(first.dataset.id) });
  };

  // ---------------- boot ----------------
  applyTheme();
  function boot() {
    let st = 'ready|100';
    try { st = N.status(); } catch (e) { /* ignore */ }
    const [s, v] = String(st).split('|');
    if (s === 'ready') {
      $('#boot').hidden = true;
      render();
      window.kokugoExternal();
      return;
    }
    if (s === 'error') { $('#boot-msg').textContent = '辞書を開けませんでした：' + v; return; }
    $('#boot-bar').style.width = (Number(v) || 0) + '%';
    $('#boot-msg').textContent = '辞書を準備しています… ' + (Number(v) || 0) + '%';
    setTimeout(boot, 150);
  }
  boot();
})();
