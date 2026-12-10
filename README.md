# 国語辞典 (Kokugo)

An offline Japanese–Japanese dictionary for Android by Cinderbyte Studios.

- 118,291 entries with Japanese definitions, example sentences (many from literature), etymology, synonyms/antonyms, related words and compounds
- Search by kanji, kana or romaji; conjugated forms work (食べた, 書かれて, きれいだった → dictionary form)
- 後方一致 (ends-with) search, wildcard search (`*的`, `?気`), and 意味から (search inside definitions)
- Tap any word inside a definition or example to see its meaning in a popup
- Select text in any app → **国語辞典で調べる**, or share text to the app
- Furigana over every kanji in definitions, examples and etymology (switchable)
- History, 単語帳 (bookmarks, exportable), font size, light/dark theme, furigana toggle
- Fully offline: the whole dictionary is inside the APK

## Install

Every push to `main` builds the app on GitHub. Open the newest **Release** on your phone, download `Kokugo.apk`, and install it. Later builds install over the old one, and history and bookmarks are kept.

## Rebuilding the dictionary data

```
pip install wordfreq fugashi unidic-lite
curl -O https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz
curl -O https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl
python3 tools/build_db.py ja-extract.jsonl.gz kokugo.db kaikki.org-dictionary-Japanese.jsonl
gzip -9 -c kokugo.db > app/src/main/assets/kokugo.db.gz
stat -c %s kokugo.db > app/src/main/assets/kokugo.db.size
```

Then bump `DB_VERSION` in `MainActivity.java` so phones unpack the new data.

## Data and licenses

- Definitions: [Japanese Wiktionary](https://ja.wiktionary.org/) contributors, CC BY-SA 4.0, extracted by [wiktextract](https://github.com/tatuylonen/wiktextract) / [kaikki.org](https://kaikki.org/)
- Some readings filled in from English Wiktionary (CC BY-SA 4.0), same extractor
- Word frequency ranking: [wordfreq](https://github.com/rspeer/wordfreq) (CC BY-SA 4.0)

The dictionary database is therefore distributed under CC BY-SA 4.0.
