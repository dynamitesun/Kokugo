#!/usr/bin/env python3
"""Build kokugo.db (the app's offline dictionary) from the Japanese
Wiktionary extract published by kaikki.org (wiktextract).

Usage:
    python3 tools/build_db.py ja-extract.jsonl.gz kokugo.db [kaikki.org-dictionary-Japanese.jsonl]

The optional third file (English Wiktionary's Japanese entries, also from
kaikki.org) is used only to fill in kana readings that the Japanese
Wiktionary leaves out.

Data: Japanese Wiktionary (ja.wiktionary.org), CC BY-SA 4.0,
extracted by wiktextract / kaikki.org.
"""
import gzip
import json
import os
import re
import sqlite3
import sys
import unicodedata

SRC = sys.argv[1] if len(sys.argv) > 1 else "ja-extract.jsonl.gz"
OUT = sys.argv[2] if len(sys.argv) > 2 else "kokugo.db"

# English sense tags from wiktextract -> Japanese labels shown in the app.
TAG_JA = {
    "slang": "俗語", "informal": "口語", "dated": "古風", "literary": "文語",
    "figuratively": "比喩", "Internet": "ネット", "offensive": "侮蔑",
    "archaic": "古語", "obsolete": "廃語", "rare": "まれ", "vulgar": "卑語",
    "humorous": "おどけて", "euphemistic": "婉曲", "childish": "幼児語",
    "dialectal": "方言", "abbreviation": "略語", "initialism": "頭字語",
    "transitive": "他動詞", "intransitive": "自動詞", "onomatopoeic": "擬声語",
    "historical": "歴史", "broadly": "広義", "honorific": "尊敬語",
    "humble": "謙譲語", "polite": "丁寧語", "formal": "改まった言い方",
    "derogatory": "軽蔑", "colloquial": "口語", "jargon": "業界用語",
    "Christian": "キリスト教", "Buddhism": "仏教", "Judaism": "ユダヤ教",
    "place": "地名", "idiomatic": "慣用", "proverb": "ことわざ",
    "poetic": "詩語", "nonstandard": "非標準", "Kansai": "関西",
}
SKIP_TAGS = {"no-gloss", "form-of", "alt-of", "error-unknown-tag"}

KATA_START, KATA_END = 0x30A1, 0x30F6


def to_hira(s):
    return "".join(chr(ord(c) - 0x60) if KATA_START <= ord(c) <= KATA_END else c for c in s)


def norm(s):
    s = unicodedata.normalize("NFKC", s or "").strip().lower()
    return to_hira(s)


KANA_RE = re.compile(r"^[ぁ-ゟ゠-ヿー・]+$")


def is_kana(s):
    return bool(KANA_RE.match(s or ""))


REF_PATTERNS = [
    re.compile(r"^(?:詳細は|→)?\s*[「『［\[]?\s*([^「」『』［］\[\]\s　。、]+?)\s*[」』］\]]?\s*(?:を|の項を)?\s*参照"),
    re.compile(r"^([ぁ-ゟ゠-ヿー]+)の漢字表記"),
]


def redirect_targets(d):
    out = []
    for s in d.get("senses", []):
        for fo in s.get("form_of", []) or []:
            if fo.get("word"):
                out.append(fo["word"])
        for g in s.get("glosses", []) or []:
            for p in REF_PATTERNS:
                m = p.match(g.strip())
                if m:
                    out.append(m.group(1))
    seen, res = set(), []
    for w in out:
        if w and w not in seen:
            seen.add(w)
            res.append(w)
    return res


def words(lst, limit=80):
    seen, out = set(), []
    for it in lst or []:
        w = it.get("word") if isinstance(it, dict) else it
        if w and w not in seen:
            seen.add(w)
            out.append(w)
        if len(out) >= limit:
            break
    return out


# ---------- furigana ----------
KANJI_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff々〆ヶ]")
_tagger = None


def tagger():
    global _tagger
    if _tagger is None:
        try:
            import fugashi  # pip install fugashi unidic-lite
            _tagger = fugashi.Tagger()
        except ImportError:
            print("fugashi not installed: furigana disabled")
            _tagger = False
    return _tagger


def split_okurigana(surface, reading):
    """食べ/タベ -> [(0, 1, 'た')]: ruby only over the kanji runs of a token."""
    reading = to_hira(reading)
    parts = re.findall(r"[\u3400-\u9fff\uf900-\ufaff々〆ヶ]+|[^\u3400-\u9fff\uf900-\ufaff々〆ヶ]+", surface)
    pat = "".join("(.+?)" if KANJI_RE.match(p) else re.escape(to_hira(p)) for p in parts)
    m = re.fullmatch(pat, reading)
    if not m:
        return [(0, len(surface), reading)] if reading != to_hira(surface) else []
    out, pos, g = [], 0, 1
    for p in parts:
        if KANJI_RE.match(p):
            out.append((pos, len(p), m.group(g)))
            g += 1
        pos += len(p)
    return out


def find_standalone(text, base, start):
    """Find base, preferring a spot not inside a longer kanji run (学ぶ, not 学問)."""
    first = -1
    i = text.find(base, start)
    while i >= 0:
        if first < 0:
            first = i
        before = text[i - 1] if i > 0 else ""
        after = text[i + len(base)] if i + len(base) < len(text) else ""
        if not KANJI_RE.match(before or " ") and not KANJI_RE.match(after or " "):
            return i
        i = text.find(base, i + 1)
    return first


def furigana(text, ruby=None):
    """Flat list [start, length, reading, ...] (code-point offsets) covering
    every kanji in text. Wiktionary's own ruby wins; the rest comes from
    MeCab (fugashi + UniDic)."""
    if not text or not KANJI_RE.search(text):
        return []
    spans = []
    covered = [False] * len(text)
    pos = 0
    for pair in ruby or []:
        if len(pair) < 2 or not pair[0]:
            continue
        i = find_standalone(text, pair[0], pos)
        if i < 0:
            i = find_standalone(text, pair[0], 0)
        if i < 0 or any(covered[i:i + len(pair[0])]):
            continue
        spans.append((i, len(pair[0]), pair[1]))
        for k in range(i, i + len(pair[0])):
            covered[k] = True
        pos = i + len(pair[0])
    t = tagger()
    if t:
        cur = 0
        for w in t(text):
            surf = w.surface
            i = text.find(surf, cur)
            if i < 0:
                continue
            cur = i + len(surf)
            if not KANJI_RE.search(surf) or any(covered[i:i + len(surf)]):
                continue
            kana = w.feature.kana if len(w.feature) > 6 else None
            if not kana or kana == "*":
                continue
            for a, n, rt in split_okurigana(surf, kana):
                spans.append((i + a, n, rt))
    spans.sort()
    flat = []
    for a, n, rt in spans:
        flat += [a, n, rt]
    return flat


def ruby_reading(word, ruby):
    """Rebuild the kana reading of word from ruby pairs [[base, rt], ...]."""
    out, pos = "", 0
    for pair in ruby or []:
        if len(pair) < 2:
            return None
        base, rt = pair[0], pair[1]
        i = word.find(base, pos)
        if i < 0:
            return None
        out += word[pos:i] + rt
        pos = i + len(base)
    out += word[pos:]
    out = out.replace(" ", "").replace("　", "")
    return out if is_kana(out) else None


def load_en_readings(path):
    """word -> reading, from the English Wiktionary Japanese extract.
    Only readings are taken from it (no definitions)."""
    from collections import Counter, defaultdict
    canon = defaultdict(Counter)
    other = defaultdict(Counter)

    def scan(items):
        for it in items or []:
            if isinstance(it, dict) and it.get("ruby") and it.get("word"):
                r = ruby_reading(it["word"], it["ruby"])
                if r:
                    other[it["word"]][r] += 1

    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as f:
        for line in f:
            d = json.loads(line)
            if d.get("lang_code") != "ja":
                continue
            w = d.get("word", "")
            for fm in d.get("forms") or []:
                if "canonical" in (fm.get("tags") or []) and fm.get("ruby"):
                    form = fm.get("form", "")
                    r = ruby_reading(form, fm["ruby"])
                    if r and form == w:
                        canon[w][r] += 1
                    elif r and form.endswith("する") and form[:-2] == w and r.endswith("する"):
                        canon[w][r[:-2]] += 1
            for fld in ("derived", "related", "synonyms", "antonyms", "compounds", "coordinate_terms"):
                scan(d.get(fld))
    res = {}
    for w, c in other.items():
        res[w] = [r for r, _ in c.most_common(3)]
    for w, c in canon.items():
        res[w] = [r for r, _ in c.most_common(3)]
    return res


def load_freq():
    """Word frequency (zipf scale) from the wordfreq package (CC BY-SA 4.0).
    pip install wordfreq. Without it every word gets 0."""
    try:
        import math
        import wordfreq
        d = wordfreq.get_frequency_dict("ja")
        return lambda w: (math.log10(d[w] * 1e9) if d.get(w) else 0.0)
    except ImportError:
        print("wordfreq not installed: frequency ranking disabled")
        return lambda w: 0.0


def main():
    zipf = load_freq()
    en_readings = load_en_readings(sys.argv[3]) if len(sys.argv) > 3 else {}
    print(f"en readings: {len(en_readings)}")
    entries, redirects = [], []
    with gzip.open(SRC, "rt", encoding="utf-8") as f:
        for line in f:
            d = json.loads(line)
            if d.get("lang_code") != "ja":
                continue
            if "wago-kanji" in (d.get("tags") or []) or d.get("pos") == "character":
                redirects.append(d)
            else:
                entries.append(d)

    if os.path.exists(OUT):
        os.remove(OUT)
    db = sqlite3.connect(OUT)
    db.executescript("""
        PRAGMA page_size=4096;
        CREATE TABLE entries(
            id INTEGER PRIMARY KEY,
            word TEXT NOT NULL,
            reading TEXT NOT NULL,
            pos TEXT NOT NULL,
            pos_title TEXT NOT NULL,
            common INTEGER NOT NULL,
            kj TEXT NOT NULL,
            gloss TEXT NOT NULL,
            body TEXT NOT NULL
        );
        CREATE TABLE keys(k TEXT NOT NULL, rk TEXT NOT NULL, entry INTEGER NOT NULL, w INTEGER NOT NULL);
        CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
    """)

    keys = set()
    by_word = {}
    rows = []
    eid = 0
    for d in entries:
        senses = []
        for s in d.get("senses", []):
            gl = [g for g in (s.get("glosses") or []) if g and g.strip()]
            tags = s.get("tags") or []
            if not gl or "no-gloss" in tags:
                continue
            lab = []
            for t in tags:
                if t in SKIP_TAGS:
                    continue
                if t in TAG_JA and TAG_JA[t] not in lab:
                    lab.append(TAG_JA[t])
            for t in s.get("raw_tags") or []:
                if t not in lab:
                    lab.append(t)
            sd = {"g": gl}
            if lab:
                sd["t"] = lab
            fg = [furigana(g, s.get("ruby")) for g in gl]
            if any(fg):
                sd["fg"] = fg
            exs = []
            for e in s.get("examples") or []:
                txt = e.get("text") or e.get("translation")
                if not txt:
                    continue
                ref = e.get("ref") or ""
                bo = (e.get("bold_text_offsets") or []) if e.get("text") else []
                fu = furigana(txt, e.get("ruby"))
                ex = [txt, ref, bo, fu]
                while len(ex) > 1 and not ex[-1]:
                    ex.pop()
                exs.append(ex)
            if exs:
                sd["e"] = exs[:6]
            fo = words(s.get("form_of"))
            if fo:
                sd["f"] = fo
            senses.append(sd)
        if not senses:
            continue

        word = d["word"]
        forms = d.get("forms") or []
        kanji = [fm["form"] for fm in forms if fm.get("tags") == ["kanji"]]
        alts = [fm["form"] for fm in forms if fm.get("tags") == ["alternative"]]
        translit = [fm["form"] for fm in forms if fm.get("tags") == ["transliteration"]]
        on = [fm["form"] for fm in forms if "transliteration" in (fm.get("tags") or [])
              and any(t in fm["tags"] for t in ("go-on", "kan-on", "to-on", "kan-yo-on"))]
        kun = [fm["form"] for fm in forms if "transliteration" in (fm.get("tags") or [])
               and "kun" in fm["tags"]]
        if not translit:
            for fm in forms:
                if "canonical" in (fm.get("tags") or []):
                    # e.g. "覆 水（ふくすい）盆（ぼん）に返（かえ）らず"
                    m = re.sub(r"[㐀-鿿豈-﫿々〆ヶ]+[（(]([ぁ-ゟー]+)[）)]", r"\1", fm["form"])
                    m = m.replace(" ", "").replace("　", "")
                    if is_kana(m):
                        translit = [m]
        if not translit and not is_kana(word) and (len(word) > 1 or not (on or kun)):
            translit = list(en_readings.get(word, []))
        if is_kana(word):
            reading = word
        else:
            reading = translit[0] if translit else ""

        body = {"s": senses}
        if kanji:
            body["kj"] = list(dict.fromkeys(kanji))
        if alts:
            body["alt"] = list(dict.fromkeys(alts))
        if len(translit) > 1:
            body["rd"] = list(dict.fromkeys(translit))
        if on or kun:
            body["on"] = list(dict.fromkeys(on))
            body["kun"] = list(dict.fromkeys(kun))
        if d.get("etymology_texts"):
            body["et"] = d["etymology_texts"]
            etf = [furigana(t) for t in body["et"]]
            if any(etf):
                body["etf"] = etf
        for fld, short in (("synonyms", "syn"), ("antonyms", "ant"), ("related", "rel"),
                           ("derived", "der"), ("proverbs", "prv"), ("phrases", "phr"),
                           ("hypernyms", "hyper"), ("hyponyms", "hypo"),
                           ("collocations", "col"), ("abbreviations", "abbr")):
            w = words(d.get(fld))
            if w:
                body[short] = w
        hom = []
        for so in d.get("sounds") or []:
            hom += so.get("homophones") or []
        if hom:
            body["hom"] = list(dict.fromkeys(hom))[:30]
        if d.get("notes"):
            body["n"] = d["notes"]

        tags = d.get("tags") or []
        spell = [word] + body.get("kj", []) + body.get("alt", [])
        f = max(zipf(w) for w in spell)
        if "日本語の基本語彙" in (d.get("categories") or []):
            f = max(f, 4.5)
        common = int(round(f * 10))  # zipf x10, 0..~80
        eid += 1
        gloss_txt = "／".join(g for s in senses for g in s["g"])
        rows.append([eid, word, reading, d["pos"] + ("|vs" if "sa-row" in tags else ""),
                     d.get("pos_title", ""), common, gloss_txt, body])
        by_word.setdefault(word, []).append(eid)
        keys.add((norm(word), eid, 0))
        for k in body.get("kj", []) + body.get("alt", []):
            keys.add((norm(k), eid, 1))
        if not is_kana(word):
            for r in translit:
                keys.add((norm(r), eid, 2))
            for r in kun:
                keys.add((norm(r.split(".")[0].replace("-", "")), eid, 3))

    # Kanji spellings that Wiktionary files as redirects (食べる -> たべる).
    row_by_id = {r[0]: r for r in rows}
    unresolved = 0
    for d in redirects:
        tg = [w for w in redirect_targets(d) if w in by_word]
        if not tg:
            unresolved += 1
            continue
        for w in tg:
            for e in by_word[w]:
                keys.add((norm(d["word"]), e, 1))
                b = row_by_id[e][7]
                if d["word"] != row_by_id[e][1] and d["word"] not in b.get("kj", []):
                    b.setdefault("kj", []).append(d["word"])
                row_by_id[e][5] = max(row_by_id[e][5], int(round(zipf(d["word"]) * 10)))

    db.executemany("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?)",
                   [(r[0], r[1], r[2], r[3], r[4], r[5], "・".join(r[7].get("kj", [])[:3]), r[6],
                     json.dumps(r[7], ensure_ascii=False, separators=(",", ":"))) for r in rows])
    db.executemany("INSERT INTO keys VALUES(?,?,?,?)", [(k[0], k[0][::-1], k[1], k[2]) for k in sorted(keys) if k[0]])
    db.executescript("""
        CREATE INDEX keys_k ON keys(k);
        CREATE INDEX keys_rk ON keys(rk);
        CREATE INDEX entries_word ON entries(word);
    """)
    db.execute("INSERT INTO meta VALUES('entries', ?)", (str(len(rows)),))
    db.execute("INSERT INTO meta VALUES('source', 'Japanese Wiktionary via kaikki.org (wiktextract)')")
    db.execute("INSERT INTO meta VALUES('built', ?)", (__import__('datetime').date.today().isoformat(),))
    db.execute("INSERT INTO meta VALUES('dbversion', '2')")
    db.commit()
    db.execute("VACUUM")
    db.close()
    print(f"entries={len(rows)} keys={len(keys)} redirects={len(redirects)} unresolved={unresolved}")
    print(f"size={os.path.getsize(OUT)/1e6:.1f} MB")


if __name__ == "__main__":
    main()
