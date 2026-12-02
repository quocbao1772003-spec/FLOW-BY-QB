"""Dữ liệu mẫu cho mockup Thư viện Ads: 66 creative thật (creative-by-segment) + số Meta 90 ngày.
Concept gắn tay theo contact sheet (chỉ cho mockup; bản thật do Phòng Meta Ads gắn bằng AI)."""
import json, base64, io, os, sys, collections
from PIL import Image
sys.stdout.reconfigure(encoding='utf-8')
W = r'C:/Users/ADMIN/orca/projects/ai-company-os/companies/handora/meta-ads/creative-by-segment/_work'
OUT = os.path.join(os.path.dirname(__file__), '..', 'data.js')

C = {  # concept id -> (tên, mô tả)
 'gtl': ('Get the look · tay đeo + chú thích', 'Ảnh tay thật đeo móng, áo len mùa, mũi chỉ chú thích chi tiết 3D'),
 'swipe': ('Swipe for your next nails', 'Tay đeo trên nền xám nhạt, tiêu đề serif ở trên'),
 'mood': ('Moodboard 2 hàng móng + outfit', '2 hàng móng khay ghép ảnh outfit cùng hoạ tiết'),
 'poster': ('Poster chữ mùa lễ / sale', 'Chữ lớn ưu đãi hoặc dịp lễ, ít ảnh sản phẩm'),
 'model': ('Người mẫu + chữ', 'Chân dung người mẫu đeo móng, chữ serif'),
 'grid': ('Lưới mẫu + ưu đãi', 'Lưới 9–12 mẫu nhỏ, % giảm, đổi size'),
 'lineup': ('Line-up 5 móng + chú thích', 'Một hàng móng nền kem, chú thích tính năng'),
 'box': ('Hộp / binder lật mẫu', 'Hộp nhựa hoặc binder cầm tay, cận cảnh'),
 'review': ('Review khách', 'Thẻ review thật, 5 sao, ảnh khách'),
 'collage': ('Collage / Pantone vibe', 'Ảnh tay giữa, ảnh đời thường cùng tông xung quanh'),
 'video': ('Video UGC / tay', 'Video tay đeo, hook 3 giây đầu'),
 'text': ('Chỉ có chữ', 'Thông báo chữ trên nền màu'),
}
M = {0:'gtl',1:'poster',2:'swipe',3:'mood',4:'gtl',5:'gtl',6:'video',7:'model',8:'grid',9:'video',10:'swipe',11:'gtl',12:'mood',
 13:'swipe',14:'poster',15:'mood',16:'poster',17:'model',18:'video',19:'poster',20:'video',21:'swipe',22:'poster',23:'swipe',
 24:'video',25:'gtl',26:'grid',27:'mood',28:'video',29:'gtl',30:'gtl',31:'lineup',32:'collage',33:'swipe',34:'lineup',35:'model',
 36:'box',37:'mood',38:'text',39:'review',40:'collage',41:'box',42:'swipe',43:'mood',44:'box',45:'poster',46:'video',47:'review',
 48:'text',49:'collage',50:'swipe',51:'collage',52:'swipe',53:'poster',54:'gtl',55:'model',56:'poster',57:'box',58:'lineup',
 59:'model',60:'swipe',61:'swipe',62:'swipe',63:'swipe',64:'mood',65:'video'}

def season(t):
    t = t.lower()
    for k, v in [('halloween', 'Halloween'), ('spooky', 'Halloween'), ('black friday', 'BF/CM'), ('christmas', 'Giáng sinh'),
                 ('holiday', 'Giáng sinh'), ('fall', 'Thu'), ('autumn', 'Thu'), ('summer', 'Hè')]:
        if k in t: return v
    return 'Quanh năm'

def offer(t):
    t = t.lower(); o = []
    if 'buy 2' in t or 'b2g1' in t: o.append('B2G1')
    if 'buy 3' in t or 'buy 5' in t: o.append('B3G2/B5G3')
    if '30%' in t or '40%' in t or '% off' in t: o.append('% giảm')
    if 'size' in t: o.append('Đổi size 30 ngày')
    if 'giveaway' in t: o.append('Giveaway')
    return o or ['Không ưu đãi']

def label(sp, pur, roas, cpa_be=30.0):
    if sp < 50 or (pur < 3): return 'nodata'
    if roas >= 1.30 and sp / max(pur, 1) <= cpa_be * 1.6: return 'win'
    if roas < 1.0: return 'loss'
    return 'testing'

def thumb(i):
    for f in (f'{i:02d}.jpg', f'{i:02d}_thumb.jpg'):
        p = os.path.join(W, 'media', f)
        if os.path.exists(p):
            im = Image.open(p).convert('RGB'); im.thumbnail((420, 525))
            b = io.BytesIO(); im.save(b, 'JPEG', quality=72)
            return 'data:image/jpeg;base64,' + base64.b64encode(b.getvalue()).decode()

sel = json.load(open(os.path.join(W, 'selected.json'), encoding='utf-8'))
rows = [r for r in json.load(open(os.path.join(W, 'rows.json'), encoding='utf-8')) if r['period'] == 'last_90d']
byk = collections.defaultdict(list)
for r in rows: byk[r['key']].append(r)

cr = []
for i, s in enumerate(sel):
    sp = float(s['sp90']); pur = float(s['pur90']); roas = float(s['roas90'])
    tests = []
    for r in sorted(byk.get(s['key'], []), key=lambda r: -r['spend']):
        if r['spend'] < 1: continue
        tests.append({'adset': r['adset'], 'camp': r['camp'], 'sp': round(r['spend']), 'pur': r['pur'], 'roas': round(r['roas'] or 0, 2),
                      'ctr': round(r['ctr'] or 0, 2), 'lb': label(r['spend'], r['pur'], r['roas'] or 0)})
    imp = sum(r['imp'] for r in byk.get(s['key'], [])) or 1
    clk = sum(r['imp'] * (r['ctr'] or 0) / 100 for r in byk.get(s['key'], []))
    cpm = sum(r['spend'] for r in byk.get(s['key'], [])) / imp * 1000
    hooks = [r['hook'] for r in byk.get(s['key'], []) if r.get('hook')]
    txt = (s.get('title') or '') + ' ' + (s.get('body') or '')
    cr.append({
        'id': f'CR-{i+1:04d}', 'idx': i, 'name': s.get('name') or '', 'kind': s['kind'], 'concept': M[i],
        'img': thumb(i), 'status': s.get('status'), 'created': s.get('created'), 'camp': s.get('camp'), 'adset': s.get('adset'),
        'sp': round(sp), 'pur': int(pur), 'roas': round(roas, 2), 'cpa': round(sp / pur, 1) if pur else None,
        'ctr': round(clk / imp * 100, 2), 'cpm': round(cpm, 1), 'hook': round(sum(hooks) / len(hooks), 1) if hooks else None,
        'eng': round(float(s.get('eng_roas90') or 0), 2), 'ex': round(float(s.get('ex_roas90') or 0), 2),
        'eng_sp': round(float(s.get('eng_sp90') or 0)), 'ex_sp': round(float(s.get('ex_sp90') or 0)),
        'title': s.get('title') or '', 'body': s.get('body') or '', 'link': s.get('link') or '',
        'season': season(txt), 'offer': offer(txt), 'tests': tests[:8], 'lb': label(sp, pur, roas),
        'subject': {'gtl': 'Tay đeo', 'swipe': 'Tay đeo', 'mood': 'Khay + outfit', 'poster': 'Chỉ chữ', 'model': 'Người mẫu',
                    'grid': 'Khay', 'lineup': 'Khay', 'box': 'Hộp', 'review': 'Review', 'collage': 'Tay đeo', 'video': 'UGC', 'text': 'Chỉ chữ'}[M[i]],
        'ontext': {'poster': 'Nhiều (>25%)', 'text': 'Nhiều (>25%)', 'grid': 'Vừa (10–25%)', 'lineup': 'Vừa (10–25%)', 'review': 'Vừa (10–25%)'}.get(M[i], 'Ít (<10%)'),
    })

con = []
for k, (n, d) in C.items():
    xs = [c for c in cr if c['concept'] == k]
    t = [t for c in xs for t in c['tests'] if t['lb'] in ('win', 'loss', 'testing')]
    w = sum(1 for t in t if t['lb'] == 'win'); sp = sum(c['sp'] for c in xs); val = sum(c['sp'] * c['roas'] for c in xs)
    nlb = 'win' if w >= 2 and len(t) and w / len(t) >= .5 else ('ban' if len(t) >= 3 and w == 0 and (val / sp if sp else 0) < 1.1 else ('testing' if t else 'nodata'))
    con.append({'id': k, 'name': n, 'desc': d, 'n': len(xs), 'tests': len(t), 'wins': w, 'sp': sp, 'roas': round(val / sp, 2) if sp else 0,
                'seasons': sorted({c['season'] for c in xs}), 'lb': nlb})
con.sort(key=lambda c: -c['roas'])

camps = collections.defaultdict(lambda: [0, 0, set()])
for r in rows:
    c = camps[r['camp']]; c[0] += r['spend']; c[1] += r['val']; c[2].add(r['adset'])
camp = sorted([{'camp': k, 'sp': round(v[0]), 'roas': round(v[1] / v[0], 2) if v[0] else 0, 'adsets': len(v[2])}
               for k, v in camps.items() if v[0] > 300], key=lambda x: -x['sp'])[:8]

open(OUT, 'w', encoding='utf-8').write('window.ADS=' + json.dumps({'cr': cr, 'con': con, 'camp': camp}, ensure_ascii=False) + ';')
print(len(cr), 'creative', collections.Counter(c['lb'] for c in cr), [(c['id'], c['lb'], c['roas']) for c in con])
