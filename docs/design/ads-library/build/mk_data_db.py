"""Dữ liệu mockup từ DB thật ads_library.sqlite (chỉ đọc, đọc bản copy tạm).
Concept/tag: luồng B chưa đẩy -> tạm dùng nhãn gắn tay của 66 creative cũ, phần còn lại 'Chưa gắn concept'."""
import sqlite3, json, os, io, base64, shutil, tempfile, collections, sys
from PIL import Image
sys.stdout.reconfigure(encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
AL = r'C:/Users/ADMIN/orca/workspaces/Tối ưu SEO/Meta-ads/ads-library'
W = r'C:/Users/ADMIN/orca/projects/ai-company-os/companies/handora/meta-ads/creative-by-segment/_work'
tmp = os.path.join(tempfile.gettempdir(), 'al_ro.sqlite')
shutil.copy(AL + '/data/ads_library.sqlite', tmp)
db = sqlite3.connect(tmp); db.row_factory = sqlite3.Row

src = open(os.path.join(HERE, 'mk_data.py'), encoding='utf-8').read()
ns = {}; exec(src[src.index('C = {'):src.index('def label')], ns)
C, M, season, offer = ns['C'], ns['M'], ns['season'], ns['offer']
sel = json.load(open(os.path.join(W, 'selected.json'), encoding='utf-8'))
hand = {s['key']: M[i] for i, s in enumerate(sel)}

R = {r['key']: float(r['value']) for r in db.execute('select key,value from shopify_ref')}
BE, WIN = R['breakeven_roas_meta'], R['win_roas_meta']
tot = db.execute('select sum(spend) s,sum(value) v,sum(purchases) p,sum(link_clicks) l,sum(impressions) i from metrics_daily').fetchone()
AOV = tot['v'] / tot['p']; CPA_BE = AOV / BE


def lab(sp, imp, pur, val):
    roas = val / sp if sp else 0
    if not (sp >= 50 and (imp >= 1500 or pur >= 3)): return 'nodata'
    if roas >= WIN and (sp / pur if pur else 9e9) <= CPA_BE: return 'win'
    if roas < 1.0 or (sp >= 2 * CPA_BE and pur == 0): return 'loss'
    return 'testing'


IDX = {s['key']: i for i, s in enumerate(sel)}


def thumb(key):
    h = key[2:]
    old = [f'{W}/media/{IDX[key]:02d}.jpg', f'{W}/media/{IDX[key]:02d}_thumb.jpg'] if key in IDX else []
    for p in [f'{AL}/media/img/{h}.jpg', f'{AL}/media/vid/{h}_thumb.jpg'] + old:
        if os.path.exists(p):
            im = Image.open(p).convert('RGB'); im.thumbnail((420, 525)); b = io.BytesIO(); im.save(b, 'JPEG', quality=70)
            return 'data:image/jpeg;base64,' + base64.b64encode(b.getvalue()).decode()


AGG = ("select a.adset_id, s.name adset, c.name camp, c.budget_mode bm, sum(m.spend) sp, sum(m.impressions) imp, sum(m.link_clicks) lc, "
       "sum(m.purchases) pur, sum(m.value) val, sum(m.v3s) v3, min(m.date) d0, max(m.date) d1 from metrics_daily m join ads a on a.ad_id=m.ad_id "
       "left join adsets s on s.adset_id=a.adset_id left join campaigns c on c.campaign_id=a.campaign_id where a.creative_key=? group by a.adset_id order by sp desc")
SEG = "select g.segment, sum(g.spend) sp, sum(g.value) val from metrics_segment_daily g join ads a on a.ad_id=g.ad_id where a.creative_key=? group by 1"
SUBJ = {'gtl': 'Tay đeo', 'swipe': 'Tay đeo', 'mood': 'Khay + outfit', 'poster': 'Chỉ chữ', 'model': 'Người mẫu', 'grid': 'Khay', 'lineup': 'Khay',
        'box': 'Hộp', 'review': 'Review', 'collage': 'Tay đeo', 'video': 'UGC', 'text': 'Chỉ chữ'}
TXT = {'poster': 'Nhiều (>25%)', 'text': 'Nhiều (>25%)', 'grid': 'Vừa (10–25%)', 'lineup': 'Vừa (10–25%)', 'review': 'Vừa (10–25%)'}

keys = [r[0] for r in db.execute("select creative_key from creatives where kind in ('image','video') and spend>=30 order by spend desc")]
keys = [k for k in keys if k in hand] + [k for k in keys if k not in hand]
cr = []
for k in keys:
    if len(cr) >= 90: break
    img = thumb(k)
    if not img: continue
    c = db.execute('select * from creatives where creative_key=?', (k,)).fetchone()
    ts = db.execute(AGG, (k,)).fetchall()
    sp = sum(t['sp'] or 0 for t in ts)
    if sp <= 0: continue
    imp = sum(t['imp'] or 0 for t in ts) or 1; pur = sum(t['pur'] or 0 for t in ts); val = sum(t['val'] or 0 for t in ts)
    lc = sum(t['lc'] or 0 for t in ts); v3 = sum(t['v3'] or 0 for t in ts)
    sg = {r['segment']: (r['sp'] or 0, r['val'] or 0) for r in db.execute(SEG, (k,))}
    rs = lambda s: round(sg[s][1] / sg[s][0], 2) if sg.get(s, (0, 0))[0] else 0
    ad = db.execute('select * from ads where creative_key=? order by created_time desc limit 1', (k,)).fetchone()
    txt = ((ad['headline'] or '') + ' ' + (ad['primary_text'] or '')) if ad else ''
    con = hand.get(k) or ('video' if c['kind'] == 'video' else None)
    live = db.execute("select count(*) from ads where creative_key=? and effective_status='ACTIVE'", (k,)).fetchone()[0]
    cr.append({
        'id': f'CR-{len(cr)+1:04d}', 'key': k, 'kind': c['kind'], 'concept': con or 'none', 'img': img,
        'status': 'ACTIVE' if live else 'PAUSED', 'created': c['first_date'], 'last': c['last_date'],
        'camp': ts[0]['camp'] or '', 'adset': ts[0]['adset'] or '',
        'sp': round(sp), 'pur': int(pur), 'roas': round(val / sp, 2), 'cpa': round(sp / pur, 1) if pur else None,
        'ctr': round(lc / imp * 100, 2), 'cpm': round(sp / imp * 1000, 1), 'hook': round(v3 / imp * 100, 1) if c['kind'] == 'video' and v3 else None,
        'pro_sp': round(sg.get('prospecting', (0, 0))[0]), 'eng_sp': round(sg.get('engaged', (0, 0))[0]), 'ex_sp': round(sg.get('existing', (0, 0))[0]),
        'pro': rs('prospecting'), 'eng': rs('engaged'), 'ex': rs('existing'),
        'title': (ad['headline'] or '') if ad else '', 'body': (ad['primary_text'] or '') if ad else '', 'link': (ad['link'] or '') if ad else '',
        'season': season(txt), 'offer': offer(txt), 'lb': lab(sp, imp, pur, val), 'n_adsets': len(ts),
        'tests': [{'adset': t['adset'] or '', 'camp': f"{t['camp']} · {t['bm']}", 'sp': round(t['sp']), 'pur': int(t['pur'] or 0),
                   'roas': round((t['val'] or 0) / t['sp'], 2) if t['sp'] else 0, 'ctr': round((t['lc'] or 0) / (t['imp'] or 1) * 100, 2),
                   'lb': lab(t['sp'], t['imp'] or 0, t['pur'] or 0, t['val'] or 0), 'd': f"{t['d0'][5:]} → {t['d1'][5:]}"}
                  for t in ts if (t['sp'] or 0) >= 1][:10],
        'subject': SUBJ.get(con, 'Chưa gắn'), 'ontext': TXT.get(con, 'Ít (<10%)') if con else 'Chưa gắn'})

C2 = dict(C); C2['none'] = ('Chưa gắn concept', 'Chờ luồng B gắn tag AI')
con = []
for k, (n, d) in C2.items():
    xs = [c for c in cr if c['concept'] == k]
    if not xs: continue
    t = [t for c in xs for t in c['tests'] if t['lb'] != 'nodata']; w = sum(1 for x in t if x['lb'] == 'win')
    sp = sum(c['sp'] for c in xs); val = sum(c['sp'] * c['roas'] for c in xs)
    nlb = 'nodata' if k == 'none' else ('win' if w >= 2 and t and w / len(t) >= .5 else ('ban' if len(t) >= 3 and w == 0 else ('testing' if t else 'nodata')))
    con.append({'id': k, 'name': n, 'desc': d, 'n': len(xs), 'tests': len(t), 'wins': w, 'sp': sp, 'roas': round(val / sp, 2) if sp else 0,
                'seasons': sorted({c['season'] for c in xs}), 'lb': nlb})
con.sort(key=lambda c: (c['id'] == 'none', -c['roas']))

camp = [dict(r) for r in db.execute(
    "select c.name camp, c.budget_mode bm, count(distinct a.adset_id) adsets, round(sum(m.spend)) sp, round(sum(m.value)/sum(m.spend),2) roas "
    "from metrics_daily m join ads a on a.ad_id=m.ad_id join campaigns c on c.campaign_id=a.campaign_id group by c.campaign_id having sp>2000 order by sp desc limit 10")]
bm = [dict(r) for r in db.execute(
    "select c.budget_mode bm, count(distinct c.campaign_id) n, round(sum(m.spend)) sp, round(sum(m.value)/sum(m.spend),2) roas "
    "from metrics_daily m join ads a on a.ad_id=m.ad_id join campaigns c on c.campaign_id=a.campaign_id group by 1")]
meta = {'ads': db.execute('select count(*) from ads').fetchone()[0], 'creatives': db.execute('select count(*) from creatives').fetchone()[0],
        'sp': round(tot['s']), 'roas': round(tot['v'] / tot['s'], 2),
        'd0': db.execute('select min(date) from metrics_daily').fetchone()[0], 'd1': db.execute('select max(date) from metrics_daily').fetchone()[0],
        'aov': round(AOV, 1), 'cpa_be': round(CPA_BE, 1), 'ctr_med': round(tot['l'] / tot['i'] * 100, 2), 'be': BE, 'win': WIN}
open(os.path.join(HERE, '..', 'data.js'), 'w', encoding='utf-8').write(
    'window.ADS=' + json.dumps({'cr': cr, 'con': con, 'camp': camp, 'bm': bm, 'meta': meta}, ensure_ascii=False) + ';')
db.close(); os.remove(tmp)
print(len(cr), collections.Counter(c['lb'] for c in cr), collections.Counter(c['concept'] for c in cr), meta, bm)
