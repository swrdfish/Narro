# The reference for Narro's Japanese (src/japanese-g2p.js and src/mecab.js): kittenml 0.9.9's front
# end for "ja" (phonemize_v2 over misaki 0.9.4's JAG2P, which is cutlet on fugashi and unidic-lite).
# For each text: the normalized text, the words fugashi gives cutlet, the entries of misaki's
# ja_words.txt cutlet looks up, misaki's phonemes and kittenml's (or the error the reference raises);
# plus num2kana for some numbers and the helper tables swept over the BMP. Not part of `npm test`.
#
# In a disposable environment (uv, Python 3.12):
#   uv venv --python 3.12 jaenv
#   uv pip install --python jaenv misaki==0.9.4 fugashi==1.5.2 unidic-lite==1.0.8 jaconv==0.5.0 \
#       mojimoji==0.0.13 pyopenjtalk==0.4.1 numpy
#   (kittenml 0.9.9's wheel, unzipped: its front end is kittenml/kittentts2_tiny/frontend)
#   jaenv/Scripts/python -I scripts/japanese-reference.py <frontend dir> <texts.json> <out.json>
# then: node scripts/verify-japanese.mjs <out.json>   (test/fixtures/japanese-reference.json is a
# sample of such a file).
import importlib, importlib.metadata as md, json, platform, sys, types, unicodedata

frontend, texts_path, out_path = sys.argv[1:4]
# The front end as a package, without its __init__ (English) or espeak (other languages).
package = types.ModuleType('kfront')
package.__path__ = [frontend]
sys.modules['kfront'] = package
sys.modules['kfront.espeak'] = types.ModuleType('kfront.espeak')
v2 = importlib.import_module('kfront.phonemize_v2')

import fugashi, jaconv, mojimoji
from misaki import cutlet as cutlet_module
from misaki.num2kana import Convert

g2p = v2.get_g2p('ja')
cut = g2p.cutlet
tagger = fugashi.Tagger()
JA = cutlet_module.JA_WORDS

cases = []
for t in json.load(open(texts_path, encoding='utf-8')):
    case = {'text': t}
    try:
        norm = cut._normalize_text(t) if t else ''
        ws = list(tagger(norm)) if t else []
        ct = [6 if w.char_type == 7 or not w.is_unk else w.char_type for w in ws]
        looked = set()
        for i in range(len(ws)):
            z = next((z for z in range(i + 1, len(ws)) if ct[z] != ct[i]), len(ws))
            for j in range(z, i, -1):
                s = ''.join(w.surface for w in ws[i:j])
                if s in JA: looked.add(s)
        case.update({
            'normalized': norm,
            'nodes': [[w.surface, w.feature.pron, w.feature.kana, w.char_type, bool(w.is_unk)] for w in ws],
            'words': sorted(looked),
            'misaki': g2p(t)[0] if t else '',
            'v2': v2.phonemize_lang(g2p, t, 'ja'),
        })
    except Exception as e:
        case['error'] = type(e).__name__
    cases.append(case)

numbers = {}
for n in [str(i) for i in range(0, 20001)] + [str(i) for i in range(20001, 1000000, 997)] + [str(i) for i in range(1000000, 999999999, 7654321)] \
        + ['007', '0000', '00001234', '110000000', '101000000', '100010000', '100001000', '999999999']:
    numbers[n] = Convert(n)

# jaconv.kata2hira, and mojimoji as cutlet applies it after NFKC, per character; Python's isspace.
kata2hira, moji, isspace = {}, {}, []
for i in range(0x10000):
    if 0xD800 <= i <= 0xDFFF: continue
    c = chr(i)
    if jaconv.kata2hira(c) != c: kata2hira[c] = jaconv.kata2hira(c)
    for ch in unicodedata.normalize('NFKC', c):
        m = mojimoji.han_to_zen(mojimoji.zen_to_han(ch, kana=False), digit=False, ascii=False)
        if m != ch: moji[ch] = m
    if c.isspace(): isspace.append(i)

versions = {p: md.version(p) for p in ['misaki', 'fugashi', 'unidic-lite', 'jaconv', 'mojimoji']}
json.dump({
    'provenance': {'reference': 'kittenml 0.9.9 phonemize_v2 for "ja" over misaki JAG2P (version "cutlet")', 'python': platform.python_version(), **versions,
                   'generated_by': 'scripts/japanese-reference.py'},
    'cases': cases, 'numbers': numbers, 'kata2hira': kata2hira, 'mojimoji': moji, 'isspace': isspace,
}, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
print(len(cases), 'texts,', sum('error' in c for c in cases), 'reference errors,', versions)
