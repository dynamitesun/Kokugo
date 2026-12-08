// Text helpers: normalisation, romaji -> kana, and de-inflection
// (食べた -> 食べる, 書かれて -> 書く, 勉強しました -> 勉強する -> 勉強).
(function (root) {
  'use strict';

  function toHira(s) {
    let out = '';
    for (const ch of s) {
      const c = ch.codePointAt(0);
      out += (c >= 0x30a1 && c <= 0x30f6) ? String.fromCodePoint(c - 0x60) : ch;
    }
    return out;
  }

  // Must match norm() in tools/build_db.py
  function norm(s) {
    return toHira((s || '').normalize('NFKC').trim().toLowerCase());
  }

  const KANA_RE = /^[ぁ-ゟ゠-ヿー・]+$/;
  const isKana = (s) => KANA_RE.test(s || '');
  const JP_CHAR = /[ぁ-ゟ゠-ヿ㐀-鿿豈-﫿々〆ヶー]/;
  const isJpChar = (ch) => JP_CHAR.test(ch);

  // ---------- romaji -> hiragana ----------
  const R = {
    a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お',
    ka: 'か', ki: 'き', ku: 'く', ke: 'け', ko: 'こ', ga: 'が', gi: 'ぎ', gu: 'ぐ', ge: 'げ', go: 'ご',
    sa: 'さ', si: 'し', shi: 'し', su: 'す', se: 'せ', so: 'そ', za: 'ざ', zi: 'じ', ji: 'じ', zu: 'ず', ze: 'ぜ', zo: 'ぞ',
    ta: 'た', ti: 'ち', chi: 'ち', tu: 'つ', tsu: 'つ', te: 'て', to: 'と', da: 'だ', di: 'ぢ', du: 'づ', de: 'で', do: 'ど',
    na: 'な', ni: 'に', nu: 'ぬ', ne: 'ね', no: 'の',
    ha: 'は', hi: 'ひ', hu: 'ふ', fu: 'ふ', he: 'へ', ho: 'ほ', ba: 'ば', bi: 'び', bu: 'ぶ', be: 'べ', bo: 'ぼ',
    pa: 'ぱ', pi: 'ぴ', pu: 'ぷ', pe: 'ぺ', po: 'ぽ',
    ma: 'ま', mi: 'み', mu: 'む', me: 'め', mo: 'も', ya: 'や', yu: 'ゆ', yo: 'よ',
    ra: 'ら', ri: 'り', ru: 'る', re: 'れ', ro: 'ろ', la: 'ら', li: 'り', lu: 'る', le: 'れ', lo: 'ろ',
    wa: 'わ', wi: 'うぃ', we: 'うぇ', wo: 'を', nn: 'ん', "n'": 'ん', va: 'ゔぁ', vi: 'ゔぃ', vu: 'ゔ', ve: 'ゔぇ', vo: 'ゔぉ',
    kya: 'きゃ', kyu: 'きゅ', kyo: 'きょ', gya: 'ぎゃ', gyu: 'ぎゅ', gyo: 'ぎょ',
    sha: 'しゃ', shu: 'しゅ', sho: 'しょ', she: 'しぇ', sya: 'しゃ', syu: 'しゅ', syo: 'しょ',
    ja: 'じゃ', ju: 'じゅ', jo: 'じょ', je: 'じぇ', jya: 'じゃ', jyu: 'じゅ', jyo: 'じょ', zya: 'じゃ', zyu: 'じゅ', zyo: 'じょ',
    cha: 'ちゃ', chu: 'ちゅ', cho: 'ちょ', che: 'ちぇ', tya: 'ちゃ', tyu: 'ちゅ', tyo: 'ちょ',
    nya: 'にゃ', nyu: 'にゅ', nyo: 'にょ', hya: 'ひゃ', hyu: 'ひゅ', hyo: 'ひょ',
    bya: 'びゃ', byu: 'びゅ', byo: 'びょ', pya: 'ぴゃ', pyu: 'ぴゅ', pyo: 'ぴょ',
    mya: 'みゃ', myu: 'みゅ', myo: 'みょ', rya: 'りゃ', ryu: 'りゅ', ryo: 'りょ',
    fa: 'ふぁ', fi: 'ふぃ', fe: 'ふぇ', fo: 'ふぉ', thi: 'てぃ', dhi: 'でぃ', tsa: 'つぁ',
    xa: 'ぁ', xi: 'ぃ', xu: 'ぅ', xe: 'ぇ', xo: 'ぉ', xtu: 'っ', xtsu: 'っ', xya: 'ゃ', xyu: 'ゅ', xyo: 'ょ',
    '-': 'ー',
  };

  function romaToHira(src) {
    const s = src.toLowerCase();
    let out = '', i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === ' ') { i++; continue; }
      if (c === 'n' && s[i + 1] === 'n' && /[aiueoy]/.test(s[i + 2] || '')) { out += 'ん'; i++; continue; }
      // doubled consonant -> っ
      if (i + 1 < s.length && c === s[i + 1] && /[bcdfghjkmpqrstvwxyz]/.test(c)) { out += 'っ'; i++; continue; }
      if (c === 't' && s[i + 1] === 'c' && s[i + 2] === 'h') { out += 'っ'; i++; continue; }
      let hit = false;
      for (let len = 4; len >= 1; len--) {
        const part = s.substr(i, len);
        if (R[part] !== undefined) { out += R[part]; i += len; hit = true; break; }
      }
      if (hit) continue;
      if (c === 'n') { out += 'ん'; i++; continue; }
      return null; // not convertible
    }
    return out;
  }

  // ---------- de-inflection ----------
  const ROW = {
    u: 'うくぐすつぬぶむる', a: 'わかがさたなばまら', i: 'いきぎしちにびみり',
    e: 'えけげせてねべめれ', o: 'おこごそとのぼもろ',
  };
  const shift = (ch, from, to) => { const k = ROW[from].indexOf(ch); return k < 0 ? null : ROW[to][k]; };

  // [inflected ending, replacement(s), kind of result, reason]
  // kind: W = a full word (may inflect further), I = masu-stem, A = nai-stem
  const RULES = [];
  const add = (from, to, kind, why) => (Array.isArray(from) ? from : [from]).forEach((f) =>
    RULES.push([f, Array.isArray(to) ? to : [to], kind, why]));

  add('ませんでした', 'ます', 'W', '丁寧・否定・過去');
  add('ました', 'ます', 'W', '丁寧・過去');
  add('ません', 'ます', 'W', '丁寧・否定');
  add('ましょう', 'ます', 'W', '丁寧・意志');
  add('まして', 'ます', 'W', '丁寧');
  add('ます', '', 'I', '丁寧');
  add(['たかった', 'たくなかった', 'たくない', 'たくて', 'たければ', 'たい', 'たく', 'たがる', 'たがって'], '', 'I', '希望');
  add(['ながら'], '', 'I', '同時');
  add(['なさい'], '', 'I', '命令');
  add(['そう'], '', 'I', '様態');
  add(['すぎる', 'すぎた', 'すぎて'], '', 'I', '過度');
  add(['やすい', 'にくい', 'づらい'], '', 'I', '難易');
  add(['なかった', 'なくて', 'なければ', 'なきゃ', 'なくちゃ', 'ないで', 'ない', 'ずに', 'ず', 'ぬ'], '', 'A', '否定');
  add(['られる', 'れる'], '', 'A', '受身・可能・尊敬');
  add(['させる', 'せる', 'させられる', 'せられる', 'される'], '', 'A', '使役');

  const AUX_TE = ['いる', 'る', 'いた', 'た', 'いない', 'ない', 'います', 'ます', 'いました', 'おく', 'しまう', 'しまった',
    'ください', 'くる', 'きた', 'くれる', 'くれた', 'あげる', 'もらう', 'もらった', 'みる', 'みた', 'いく', 'いった', 'ある', 'あった', 'ほしい', 'は', 'も'];
  AUX_TE.forEach((a) => { add('て' + a, 'て', 'W', '補助'); add('で' + a, 'で', 'W', '補助'); });
  add(['とく', 'といた', 'とこう'], 'て', 'W', '補助');
  add(['どく', 'どいた'], 'で', 'W', '補助');
  add(['ちゃう', 'ちゃった', 'ちゃって', 'ちまう'], 'て', 'W', '完了');
  add(['じゃう', 'じゃった', 'じゃって'], 'で', 'W', '完了');
  add(['たら', 'たり'], 'た', 'W', '仮定・並列');
  add(['だら', 'だり'], 'だ', 'W', '仮定・並列');

  add(['って', 'った'], ['う', 'つ', 'る', 'く'], 'W', 'て形・過去');
  add(['んで', 'んだ'], ['む', 'ぶ', 'ぬ'], 'W', 'て形・過去');
  add(['いて', 'いた'], 'く', 'W', 'て形・過去');
  add(['いで', 'いだ'], 'ぐ', 'W', 'て形・過去');
  add(['して', 'した'], ['す', 'する'], 'W', 'て形・過去');
  add(['きて', 'きた'], 'くる', 'W', 'て形・過去');
  add(['て', 'た'], 'る', 'W', 'て形・過去');

  add(['かった'], 'い', 'W', '過去');
  add(['くて'], 'い', 'W', 'て形');
  add(['くなかった', 'くない'], 'い', 'W', '否定');
  add(['ければ'], 'い', 'W', '仮定');
  add(['かろう'], 'い', 'W', '推量');
  add(['く'], 'い', 'W', '連用');
  add(['さ'], 'い', 'W', '名詞化');
  add(['そう', 'すぎる', 'すぎた', 'すぎて'], 'い', 'W', '様態・過度');
  add(['れば'], 'る', 'W', '仮定');
  add(['よう'], 'る', 'W', '意志');
  add(['しよう', 'しろ', 'せよ', 'すれば'], 'する', 'W', '意志・命令・仮定');
  add(['こよう', 'こい', 'くれば'], 'くる', 'W', '意志・命令・仮定');
  add(['ろ'], 'る', 'W', '命令');
  // copula after nouns / na-adjectives (きれいだった -> きれい)
  add(['だった', 'でした', 'です', 'だ', 'じゃない', 'ではない', 'じゃなかった', 'ではなかった', 'だろう', 'でしょう', 'なら', 'であった', 'である'], '', 'N', '断定');
  add(['な', 'に'], '', 'NA', '形容動詞');

  function fromStem(stem, kind) {
    // Returns dictionary-form guesses for a masu-stem (I) or nai-stem (A).
    const out = [];
    if (!stem) return out;
    const last = stem[stem.length - 1];
    const body = stem.slice(0, -1);
    out.push(stem + 'る'); // ichidan
    const u = shift(last, kind === 'I' ? 'i' : 'a', 'u');
    if (u) out.push(body + u);
    if (kind === 'I' && last === 'し') out.push(body + 'する');
    if (kind === 'A' && (last === 'さ' || last === 'し')) out.push(body + 'する');
    if (kind === 'I' && last === 'き') out.push(body + 'くる');
    if (kind === 'A' && last === 'こ') out.push(body + 'くる');
    return out;
  }

  function special(t) {
    // Godan forms built on the e-row / o-row.
    const out = [];
    const n = t.length;
    if (n >= 2 && t[n - 1] === 'る' && ROW.e.includes(t[n - 2])) out.push([t.slice(0, -2) + shift(t[n - 2], 'e', 'u'), '可能']);
    if (n >= 2 && t[n - 1] === 'ば' && ROW.e.includes(t[n - 2])) out.push([t.slice(0, -2) + shift(t[n - 2], 'e', 'u'), '仮定']);
    if (n >= 2 && t[n - 1] === 'う' && ROW.o.includes(t[n - 2])) out.push([t.slice(0, -2) + shift(t[n - 2], 'o', 'u'), '意志']);
    if (n >= 2 && ROW.e.includes(t[n - 1])) out.push([t.slice(0, -1) + shift(t[n - 1], 'e', 'u'), '命令']);
    return out;
  }

  function deinflect(word, maxDepth = 4) {
    const seen = new Map();
    const res = [];
    const push = (t, reasons, cop) => {
      if (!t || seen.has(t)) return;
      seen.set(t, true);
      const c = { t, reasons, depth: reasons.length };
      if (cop) c.cop = cop; // only nouns / na-adjectives may match
      res.push(c);
      if (t.length > 2 && t.endsWith('する')) {
        const stem = t.slice(0, -2);
        if (!seen.has(stem)) { seen.set(stem, true); res.push({ t: stem, reasons: reasons.concat('する'), depth: reasons.length, vs: true }); }
      }
    };
    push(word, []);
    for (let i = 0; i < res.length && res.length < 300; i++) {
      const cur = res[i];
      if (cur.depth >= maxDepth || cur.vs || cur.cop) continue;
      const t = cur.t;
      for (const [from, tos, kind, why] of RULES) {
        if (t.length < from.length || !t.endsWith(from)) continue;
        const base = t.slice(0, -from.length);
        for (const to of tos) {
          if (!base && !(kind === 'W' && to.length >= 2)) continue;
          if (kind === 'W') push(base + to, cur.reasons.concat(why));
          else if (kind === 'N' || kind === 'NA') push(base, cur.reasons.concat(why), kind);
          else fromStem(base, kind).forEach((w) => push(w, cur.reasons.concat(why)));
        }
      }
      for (const [w, why] of special(t)) push(w, cur.reasons.concat(why));
    }
    return res;
  }

  // Is a de-inflected candidate allowed to match an entry of this part of speech?
  function posOk(c, pos) {
    if (c.depth === 0) return true;
    if (c.vs) return pos.indexOf('|vs') >= 0;
    if (c.cop === 'NA') return pos.startsWith('adj_noun');
    if (c.cop === 'N') return /^(adj_noun|noun|name|pron)/.test(pos);
    return /^(verb|adj|phrase|aux)/.test(pos) && !pos.startsWith('adj_noun');
  }

  root.Lang = { toHira, norm, isKana, isJpChar, romaToHira, deinflect, posOk };
  if (typeof module !== 'undefined') module.exports = root.Lang;
})(typeof window !== 'undefined' ? window : globalThis);
