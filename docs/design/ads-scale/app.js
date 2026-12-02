/* Mockup Scale · dữ liệu mẫu, chỉ để duyệt UI */
const P={
 check:'<path d="M20 6L9 17l-5-5"/>',x:'<path d="M18 6L6 18M6 6l12 12"/>',alert:'<path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0zM12 9v4M12 17h.01"/>',
 up:'<path d="M7 17L17 7M8 7h9v9"/>',left:'<path d="M15 18l-6-6 6-6"/>',right:'<path d="M9 18l6-6-6-6"/>',
 trend:'<path d="M22 7l-8.5 8.5-5-5L2 17M16 7h6v6"/>',clock:'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 sparkle:'<path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
 cart:'<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h3l2.7 12.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6"/>',
 tag:'<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L2 12V2h10l8.6 8.6a2 2 0 010 2.8zM7 7h.01"/>',
 layers:'<path d="M12 2l10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5"/>',
 palette:'<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2a10 10 0 000 20 2 2 0 002-2c0-.6-.3-1-.6-1.4a2 2 0 011.4-3.4H17a5 5 0 005-5C22 6 17.5 2 12 2z"/>',
 snow:'<path d="M2 12h20M12 2v20M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/>',
 box:'<path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
 edit:'<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
 send:'<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
 play:'<path d="M6 3l14 9-14 9z"/>',refresh:'<path d="M23 4v6h-6M1 20v-6h6M3.5 9a9 9 0 0114.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0020.5 15"/>',
 filter:'<path d="M22 3H2l8 9.5V19l4 2v-8.5z"/>',search:'<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.3-4.3"/>',
 copy:'<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
 film:'<rect x="2" y="2" width="20" height="20" rx="2"/><path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5"/>',
 shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',calendar:'<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
 info:'<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',lock:'<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>',
 hand:'<path d="M18 11V6a2 2 0 00-4 0M14 10V4a2 2 0 00-4 0v2M10 10.5V6a2 2 0 00-4 0v8M18 8a2 2 0 014 0v6a8 8 0 01-8 8h-2c-2.5 0-4-1-5.3-2.4L3.7 16a2 2 0 013-2.5L8 15"/>',
 heart:'<path d="M20.8 4.6a5.5 5.5 0 00-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 00-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 000-7.8z"/>',
 list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',gift:'<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v9H5v-9M7.5 8a2.5 2.5 0 010-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 010 5"/>',
 link:'<path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7"/>',
 dollar:'<path d="M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>',
 grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
 users:'<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8"/>',
 undo:'<path d="M3 7v6h6M3 13a9 9 0 103-7.7L3 8"/>'
};
const I=(n,s)=>`<svg class="i"${s?` style="width:${s}px;height:${s}px"`:''} viewBox="0 0 24 24">${P[n]||''}</svg>`;
const $=s=>document.querySelector(s);

/* ── dữ liệu mẫu ── */
const ADS=[
 {id:'a3',n:'Zodiac Pisces · tay + nền biển',s:86,roas:2.31,spend:1840,tpl:'Ảnh tay + nền đời thường',prod:true,win:true},
 {id:'a1',n:'Tiger Cub · sweater Noel',s:91,roas:2.74,spend:2210,tpl:'Ảnh tay + nền đời thường',prod:true,win:true},
 {id:'a2',n:'Christmas Sale 30% · hộp',s:84,roas:2.05,spend:3120,tpl:'Sale typography',prod:false,win:true},
 {id:'a7',n:'Spooky Era · chân dung',s:58,roas:1.12,spend:640,tpl:'Chân dung + chữ',prod:true,win:false},
 {id:'a4',n:'Mask On Nails Out',s:34,roas:0.62,spend:410,tpl:'Sale typography',prod:false,win:false},
 {id:'a5',n:'Spider Web · tay thu',s:77,roas:1.88,spend:1130,tpl:'Ảnh tay + nền đời thường',prod:true,win:true},
 {id:'a9',n:'Beach Blue Tile · hộp lật',s:72,roas:1.64,spend:980,tpl:'Hộp lật + người mẫu',prod:true,win:false},
 {id:'a8',n:'Zebra Cuddle · sweater',s:49,roas:0.94,spend:520,tpl:'Ảnh tay + nền đời thường',prod:true,win:false}
];
const PRODS=[
 ['a3','Pisces Aura Cat-eye','QB_ZD26_04',64,412,'Zodiac'],['a1','Gold Foil Tiger Stripe','QB_AN26_11',58,380,'Animal'],
 ['a5','Cobweb Noir Stiletto','QB_HL26_09',52,301,'Halloween'],['a7','Fatal Blood Red','QB_HL26_14',47,288,'Halloween'],
 ['a8','Zebra Mono French','QB_AN26_17',44,276,'Animal'],['a9','Santorini Blue Tile','QB_SM26_03',41,262,'Summer'],
 ['a10','Tropical Fruit Salad','QB_SM26_08',39,250,'Summer'],['a2','Peppermint Candy 3D','QB_XM26_02',37,244,'Christmas'],
 ['a6','Pastel Faces Almond','QB_SM26_12',35,230,'Summer'],['a4','Mono Matte Black','QB_BS26_01',33,219,'Basic'],
 ['a3','Silver Frost Chrome','QB_XM26_21',31,203,'Christmas'],['a1','Cocoa Foil Swirl','QB_FL26_07',30,198,'Fall']
];
const PRESETS=[
 ['trend','Bán chạy 30 ngày','Top đơn 30 ngày gần nhất'],['clock','Mới nhất 30 ngày','SP lên web ≤30 ngày'],
 ['sparkle','Ads win','SP xuất hiện trong ad thắng'],['cart','Thêm giỏ nhiều','Tỉ lệ thêm giỏ cao'],
 ['up','Đang lên','Tăng trưởng đơn 14 ngày'],['snow','Hợp mùa hiện tại','Christmas / Winter'],
 ['layers','Cùng collection','Với SP gốc (Zodiac)'],['palette','Cùng màu/style','Với SP gốc (xanh bạc)'],
 ['box','Bán được, chưa có ad','Có đơn 30d, 0 ad 60 ngày'],['link','CUSTOM','Dán link SP']
];
const FEED=[
 {i:'c1',b:'Ersa',k:'image',t:'sale',season:'Black Friday',d:'05/11',days:28,v:6,run:true,n:'Up to 30% off · tay + lông thú'},
 {i:'c2',b:'Ersa',k:'carousel',t:'sp',season:'Fall',d:'22/10',days:42,v:5,run:true,n:'Matching Mani · hàng móng + outfit'},
 {i:'c3',b:'Ersa',k:'image',t:'sp',season:'Quanh năm',d:'30/09',days:64,v:4,run:true,n:'Tool set · dụng cụ làm móng'},
 {i:'c4',b:'Glamnetic',k:'image',t:'sale',season:'Quanh năm',d:'17/11',days:16,v:2,run:true,n:'5 Nails For $69'},
 {i:'c5',b:'Glamnetic',k:'video',t:'ugc',season:'BFCM',d:'28/10',days:36,v:7,run:true,n:'About to sell out · tay thật'},
 {i:'c6',b:'Dashing Diva',k:'dpa',t:'sp',season:'Christmas',d:'12/11',days:21,v:9,run:false,n:'Nails for every RSVP'},
 {i:'c7',b:'Dashing Diva',k:'image',t:'review',season:'Quanh năm',d:'02/10',days:61,v:3,run:true,n:'Real nails, loved by thousands'},
 {i:'c8',b:'Dashing Diva',k:'image',t:'sp',season:'Christmas',d:'25/11',days:8,v:2,run:true,n:'Deck the halls · hươu hồng'},
 {i:'c9',b:'Olive & June',k:'image',t:'sale',season:'BFCM',d:'18/11',days:15,v:1,run:false,n:'30% off Mani Systems'}
];
const KIND={image:['image','Ảnh'],video:['film','Video'],carousel:['layers','Carousel'],dpa:['grid','DPA']};
const TYPE={sale:'Sale',sp:'Sản phẩm',review:'Review',ugc:'UGC'};

/* ── trạng thái ── */
const S={view:'lib',tab:'lib',mode:'scale',step:1,hasProd:true,preset:0,qty:10,off:{},custom:false,src:null,started:false,res:{r1:'pending',r2:'ok',r3:'no',r4:'pending',r5:'pending'},ffOpen:false};
const stepsFor=()=>{
  if(S.mode==='clone'&&!S.hasProd)return [1,4,5,6];
  if(!S.hasProd)return [1,4,5,6];
  return [1,2,3,4,5,6];
};
const NAMES={1:'Loại scale',2:'Chọn tệp SP',3:'Kiểm ảnh ref',4:'Thông tin chiến dịch',5:'Tạo',6:'Kết quả'};

/* ── điều hướng ── */
function go(v,o){Object.assign(S,o||{});S.view=v;render();}
window.go=go;window.S=S;
function openWiz(ad,mode){S.mode=mode;S.src=ad;S.hasProd=ad.prod;S.step=1;S.started=false;S.res={r1:'pending',r2:'ok',r3:'no',r4:'pending',r5:'pending'};go('wiz');}
window.openWiz=openWiz;window.ADS=ADS;window.FEED=FEED;
function setStep(n){S.step=n;if(n===6){S.view='res'}else S.view='wiz';render();}
window.setStep=setStep;
function nextStep(d){const a=stepsFor(),i=a.indexOf(S.step);const n=a[i+d];if(n)setStep(n);}

/* ── khung trên ── */
function topBar(){
  const t=$('#top');
  if(S.view==='lib'||S.view==='feed'){
    t.innerHTML=`<div class="dl-top__grow"><div class="dl-top__title">Thư viện Ads</div><div class="dl-top__sub">Creative đã chạy · feed đối thủ · scale creative win</div></div>
    <div class="tabs"><button class="${S.view==='lib'?'on':''}" onclick="go('lib')">${I('grid')}Creative của Handora</button><button class="${S.view==='feed'?'on':''}" onclick="go('feed')">${I('users')}Feed đối thủ<span class="nw">Mới</span></button></div>`;
  }else{
    const cl=S.mode==='clone';
    t.innerHTML=`<button class="ibtn" aria-label="Quay lại" onclick="go('${cl?'feed':'lib'}')">${I('left',16)}</button>
    <div class="dl-top__grow"><div class="dl-top__title">${cl?'Clone ad đối thủ':'Scale creative win'}</div><div class="dl-top__sub">${S.src.n} · ${cl?'đối thủ '+S.src.b:'điểm win '+S.src.s}</div></div>
    <span class="chip chip--warn">${I('shield')}Không tạo/bật ads trên Meta</span>`;
  }
}

/* ── thư viện ── */
function viewLib(){
  const cards=ADS.map(a=>`<article class="cc"><div class="cc__img"><img src="img/${a.id}.jpg" alt=""><span class="cc__sc ${a.win?'hi':''}">Win ${a.s}</span><span class="cc__lb chip ${a.win?'chip--ok':'chip--warn'}">${a.win?'Win':'Đang test'}</span></div>
  <div class="cc__b"><div class="cc__t">${a.n}</div><div class="cc__m"><span>ROAS <b>${a.roas.toFixed(2)}</b></span><span>Chi <b>$${a.spend.toLocaleString('en')}</b></span></div>
  <div class="cc__f">${a.win?`<button class="btn btn--pri btn--blk" onclick="openWiz(ADS.find(x=>x.id==='${a.id}'),'scale')">${I('up')}Scale</button>`:`<span class="cc__none">Chưa đủ điều kiện scale</span>`}</div></div></article>`).join('');
  return `<div class="sc-body"><div class="lib-tools"><label class="search">${I('search')}<input placeholder="Tìm creative, concept, mã SP…"><kbd>/</kbd></label>
  <button class="btn">${I('filter')}Nhãn: Win</button><button class="btn">${I('calendar')}90 ngày</button></div>
  <div class="cgrid">${cards}</div></div>`;
}

/* ── feed đối thủ ── */
function viewFeed(){
  const brands=[['Ersa','412',1],['Glamnetic','286'],['Dashing Diva','198'],['KISS','164'],['Olive & June','121'],['Nailcissist','87'],['Lily Nails Art','64'],['Joyee','52'],['ohora','47']];
  const opt=(l,n,on,pin)=>`<button class="opt ${on?'on':''}"><span class="opt__box"></span><span class="opt__lb">${l}</span>${pin?'<span class="pinb">Ưu tiên</span>':''}<span class="opt__n">${n}</span></button>`;
  const f=`<aside class="card2 ff ${S.ffOpen?'open':''}">
   <div class="ff__g"><div class="ff__h">Brand</div>${brands.map((b,i)=>opt(b[0],b[1],i===0,b[2])).join('')}</div>
   <div class="ff__g"><div class="ff__h">Kiểu</div>${[['Ảnh','910',1],['Video','341'],['Carousel','98'],['DPA','54']].map(x=>opt(x[0],x[1],x[2])).join('')}</div>
   <div class="ff__g"><div class="ff__h">Loại</div>${[['Sale','402'],['Sản phẩm','588'],['Review','176'],['UGC','237']].map(x=>opt(x[0],x[1])).join('')}</div>
   <div class="ff__g"><div class="ff__h">Mùa</div>${[['Christmas','312'],['BFCM','280'],['Quanh năm','611']].map(x=>opt(x[0],x[1])).join('')}</div>
   <div class="ff__g"><div class="ff__h">Trạng thái</div><div class="seg2"><button class="on">Đang chạy</button><button>Đã dừng</button></div></div>
   <div class="ff__g"><div class="ff__h">Khoảng ngày bắt đầu</div><button class="btn btn--blk" style="justify-content:flex-start">${I('calendar')}01/10 – 03/12</button></div></aside>`;
  const cards=FEED.map((a,idx)=>{const w=a.days>=30&&a.v>=3;const k=KIND[a.k];const gfx=idx%4===2;
   return `<article class="fc ${w?'win':''}"><div class="fc__img"><img src="img/${a.i}.jpg" alt=""><span class="fc__br">${a.b}</span><span class="fc__k">${I(k[0])}${k[1]}</span></div>
   <div class="fc__b"><div class="fc__t">${a.n}</div>
   <div class="fc__d">${I('calendar')}Bắt đầu ${a.d}/2026 · đã chạy <b style="color:var(--fg-0)">&nbsp;${a.days} ngày</b></div>
   <div class="fc__m"><span class="chip">${a.v} biến thể</span><span class="chip">${TYPE[a.t]}</span>${w?`<span class="chip chip--warn">${I('trend')}Dấu hiệu win</span>`:`<span class="chip ${a.run?'chip--ok':''}">${a.run?'Đang chạy':'Đã dừng'}</span>`}</div>
   <div class="fc__f"><button class="btn btn--pri" onclick="openWiz({id:'${a.i}',n:'${a.n.replace(/'/g,'')}',b:'${a.b}',s:0,tpl:'${gfx?'Sale typography':'Moodboard hàng móng + outfit'}',prod:${!gfx}},'clone')">${I('copy')}Clone</button></div></div></article>`}).join('');
  return `<div class="sc-body"><div class="updbar">${I('refresh',15)}<span>Cập nhật lần cuối <b>06:00</b> · tự động hằng ngày</span><span class="sp"></span><button class="btn fbtn" onclick="S.ffOpen=!S.ffOpen;render()">${I('filter')}Bộ lọc</button><span class="chip chip--ind">Ersa ưu tiên · 412 ad</span></div>
  <div class="feed">${f}<div><div class="fgrid">${cards}</div></div></div></div>`;
}

/* ── wizard ── */
function stepper(){
  const a=stepsFor(),all=[1,2,3,4,5,6];let h='';
  all.forEach((n,k)=>{const sk=!a.includes(n);const cls=sk?'skip':(n===S.step?'on':(a.indexOf(n)<a.indexOf(S.step)?'done':''));
   h+=(k?'<span class="stp__sep"></span>':'')+`<span class="stp__i ${cls}"><span class="stp__n">${cls==='done'?I('check'):n}</span><span>${NAMES[n]}${sk?' (bỏ qua)':''}</span></span>`;});
  return `<div class="stp">${h}</div>`;
}
function foot(){
  const a=stepsFor(),i=a.indexOf(S.step);const last=S.step===5;
  const info={1:S.mode==='clone'?'Nguồn: '+S.src.b:'Nguồn: ad win '+S.src.s+' điểm',2:`<b>${S.qty-Object.keys(S.off).length}</b> SP được chọn`,3:'<b>9</b> đủ ref · <b>1</b> tạm · <b>1</b> thay thế',4:'AI điền sẵn · kiểm trước khi tạo',5:'10 creative · 1080×1350 · ~12–18 phút'}[S.step]||'';
  return `<div class="wz-foot"><button class="btn" ${i===0?'disabled':''} onclick="nextStep(-1)">${I('left')}Quay lại</button><div class="grow">${info}</div>
  ${last?`<button class="btn btn--pri" onclick="startGen()">${I('play')}${S.started?'Đang chạy…':'Bắt đầu tạo'}</button>`:`<button class="btn btn--pri" onclick="nextStep(1)">Tiếp tục${I('right')}</button>`}</div>`;
}
window.nextStep=nextStep;
function s1(){
  const cl=S.mode==='clone',src=S.src;
  const left=`<div class="card2 src1"><div class="src1__img"><img src="img/${src.id}.jpg" alt=""><span class="cc__sc ${cl?'':'hi'}">${cl?src.b:'Win '+src.s}</span></div>
   <div class="src1__m">${cl?`<span class="chip chip--bad">Đối thủ · chỉ tham chiếu</span>`:`<span class="chip chip--ok">ROAS ${(src.roas||2.3).toFixed(2)}</span><span class="chip">Chi $${(src.spend||1840).toLocaleString('en')}</span>`}</div>
   <div><div class="ff__h" style="margin-bottom:6px">Template nhận diện</div><div class="src1__m"><span class="chip chip--ind">${I('sparkle')}${src.tpl}</span><span class="chip chip--src">AI · tin cậy 92%</span></div></div></div>`;
  const o=(on,ic,h,p,fn)=>`<button class="opt2 ${on?'on':''}" onclick="${fn}"><div class="opt2__h">${I(ic,18)}${h}<span class="rd"></span></div><p>${p}</p></button>`;
  const right=`<div><div class="sech"><div><h2 class="h2">${cl?'Giữ bố cục/kỹ thuật, đổi sang Handora':'Loại scale'}</h2><p class="sub">${cl?'AI đã nhận diện loại ad. Có thể đổi nếu sai.':'AI tự nhận diện từ ảnh gốc. Đổi lại nếu nhận diện sai.'}</p></div></div>
   ${cl?`<div class="note info" style="margin-bottom:12px">${I('shield',16)}<span><b>Giữ bố cục/kỹ thuật, đổi SP-màu-chữ-logo sang Handora; không chép logo/tên/ảnh SP đối thủ.</b> Ảnh gốc chỉ dùng làm tham chiếu, không đưa vào creative mới.</span></div>`:''}
   <div class="opts2">${o(S.hasProd,'box','Creative có SP','Ad có ảnh móng/SP Handora. Chạy đủ 5 bước: chọn tệp SP, kiểm ảnh ref, thông tin chiến dịch, tạo.',"S.hasProd=true;render()")}
   ${o(!S.hasProd,'image','Chỉ đồ hoạ + chữ','Ad typography/sale không có SP. Bước 2 và 3 được bỏ qua, nhảy thẳng tới thông tin chiến dịch.',"S.hasProd=false;render()")}</div>
   <div class="note mt">${I('info',16)}<span>${S.hasProd?'Đã nhận diện <b>Creative có SP</b>: thấy tay đeo móng và hộp Handora. Mỗi SP trong tệp sẽ có 1 creative riêng.':'Đã nhận diện <b>Chỉ đồ hoạ + chữ</b>: không thấy SP. Chỉ đổi chữ ưu đãi, màu, bố cục theo mùa.'}</span></div>
   <div class="kp4 mt"><div class="kp"><span class="kp__l">Điểm win</span><span class="kp__v g">${cl?'—':src.s}</span><span class="kp__s">${cl?'Đối thủ chạy 42 ngày':'Top 8% thư viện'}</span></div><div class="kp"><span class="kp__l">ROAS</span><span class="kp__v">${cl?'—':(src.roas||2.3).toFixed(2)}</span><span class="kp__s">${cl?'Không có số liệu':'Hoà vốn 1.07'}</span></div><div class="kp"><span class="kp__l">Chi tiêu</span><span class="kp__v">${cl?'—':'$'+(src.spend||1840).toLocaleString('en')}</span><span class="kp__s">${cl?'Không có số liệu':'90 ngày'}</span></div><div class="kp"><span class="kp__l">Biến thể</span><span class="kp__v">${cl?'5':'4'}</span><span class="kp__s">${cl?'Cùng khuôn':'Cùng khuôn'}</span></div></div></div>`;
  return `<div class="s1">${left}${right}</div>`;
}
function s2(){
  const n=S.qty;
  const pre=PRESETS.map((p,i)=>`<button class="pre ${S.preset===i?'on':''}" onclick="S.preset=${i};S.custom=${i===9};render()"><span class="pre__ic">${I(p[0],18)}</span><span class="pre__t"><b>${p[1]}</b><span>${p[2]}</span></span><span class="rd"></span></button>`).join('');
  const list=PRODS.slice(0,n>12?12:n).map((p,i)=>{const off=S.off[i];return `<div class="pr ${off?'off':''}"><button class="cb ${off?'':'on'}" aria-label="Chọn" onclick="S.off[${i}]=!S.off[${i}];render()">${I('check')}</button><span class="th"><img src="img/${p[0]}.jpg" alt=""></span><span class="pn"><b>${p[1]}</b><span>${p[2]} · ${p[5]}</span></span><span class="num">${p[3]}</span><span class="num c-atc">${p[4]}</span><span class="num h c-rate">${(p[3]/p[4]*100).toFixed(1)}%</span></div>`}).join('');
  return `<div><div class="sech"><div><h2 class="h2">Chọn tệp SP</h2><p class="sub">Mỗi SP tạo 1 creative theo khuôn của ad gốc.</p></div><span class="sp"></span><div class="qty"><span class="sub" style="margin:0">Số lượng</span><input class="inp" type="number" value="${n}" min="1" max="12" onchange="S.qty=+this.value;render()"></div></div>
  <div class="pgrid">${pre}</div>
  ${S.custom?`<div class="mt"><div class="ff__h" style="margin-bottom:6px">Link SP (mỗi dòng 1 link)</div><textarea class="inp" rows="3" placeholder="https://handoranails.com/products/…"></textarea></div>`:''}
  <div class="sech mt"><h2 class="h2" style="font-size:14px">Xem trước · ${PRESETS[S.preset][1]}</h2><span class="sp"></span><span class="chip chip--ind">Bỏ tick để loại SP</span></div>
  <div class="card2"><div class="pr head"><span></span><span></span><span>Sản phẩm</span><span class="num">Đơn 30d</span><span class="num c-atc">Thêm giỏ</span><span class="num c-rate">Tỉ lệ</span></div>${list}</div></div>`;
}
function s3(){
  const rows=[['a3','tay đeo – xoè, nhẫn bạc','a3',96,'ok','Ảnh SP Shopify'],['a1','tay đeo – nắm, sweater','a1',91,'ok','Ảnh SP Shopify'],['a5','tay đeo – chĩa lên','a5',88,'ok','Bộ ref chính thức Phòng Ý tưởng'],['a7','tay đeo – xoè, nhẫn bạc','a7',74,'warn','Ảnh SP Shopify (tạm: tay khép)'],['a8','tay đeo – xoè, nhẫn bạc','a2',41,'bad','Thay bằng SP #11 (nối top)'],['a9','tay đeo – xoè','a9',93,'ok','Bộ ref chính thức Phòng Ý tưởng']];
  const nm=PRODS;
  const R=rows.map((r,i)=>{const p=nm[i];const cls={ok:'',warn:'w',bad:'b'}[r[4]];const chip={ok:`<span class="chip chip--ok">${I('check')}Đủ</span>`,warn:`<span class="chip chip--warn">${I('alert')}Tạm</span>`,bad:`<span class="chip chip--bad">${I('x')}Thiếu</span>`}[r[4]];
   return `<div class="rf"><div class="rfc"><span class="th"><img src="img/${p[0]}.jpg" alt=""></span><span class="t"><b>${p[1]}</b><span>${p[2]}</span></span></div>
   <div class="rfc"><span class="th"><img src="img/${S.src.id==='a3'?'a3':S.src.id}.jpg" alt="" style="object-position:${i*14}% 40%"></span><span class="t"><b>Cần ref: ${r[1]}</b><span>Từ ảnh creative gốc</span></span></div>
   <div class="rfc"><span class="th"><img src="img/${r[2]}.jpg" alt=""></span><span class="t"><b>Khớp ${r[3]}%</b><span>${r[5]}</span><div class="mt-bar ${cls}"><i style="width:${r[3]}%"></i></div></span></div>
   <div class="rf__st">${chip}</div></div>`}).join('');
  return `<div><div class="sech"><div><h2 class="h2">Kiểm ảnh ref</h2><p class="sub">Mỗi SP cần ảnh ref đúng loại tay/tư thế. Thiếu thì tự thay bằng SP kế tiếp trong top.</p></div><span class="sp"></span><div class="sumbar"><span class="chip chip--ok">${I('check')}4 đủ</span><span class="chip chip--warn">${I('alert')}1 tạm</span><span class="chip chip--bad">${I('x')}1 thay</span></div></div>
  <div class="card2"><div class="rf head"><span>Sản phẩm</span><span>Ref cần (từ creative gốc)</span><span>Ref tốt nhất tìm được</span><span>Trạng thái</span></div>${R}</div>
  <div class="note info mt">${I('info',16)}<span>Nguồn ref: <b>ảnh SP Shopify</b> và <b>bộ ref chính thức Phòng Ý tưởng</b>. Bản demo hiện 6 trên 10 SP.</span></div></div>`;
}
function s4(){
  const cl=S.mode==='clone';
  const fld=(l,body,src)=>`<div class="fld"><div class="fld__l">${l}</div><div class="fld__v">${body}<div class="fld__src"><span class="chip chip--src">${I('link',12)}${src}</span></div></div></div>`;
  return `<div><div class="sech"><div><h2 class="h2">Thông tin chiến dịch</h2><p class="sub">AI điền sẵn từ dữ liệu thật. Mỗi trường có nguồn và có thể sửa.</p></div></div>
  <div class="card2">
   ${fld('Trước mùa',`<div class="fld__row"><input class="inp" value="Christmas · hạn giao 7/12"><button class="ibtn" aria-label="Sửa">${I('edit',16)}</button></div>`,'Lịch mùa Handora')}
   ${fld('Collection chính',`<div class="fld__row"><input class="inp" value="Christmas 2026 · /collections/christmas-nails"><button class="ibtn" aria-label="Sửa">${I('edit',16)}</button></div>`,'Shopify collection')}
   ${fld('Ưu đãi đang ACTIVE',`<div class="chips"><button class="chip on">Buy 2 Get 1</button><button class="chip on">B3G2</button><button class="chip on">B5G3</button><button class="chip on">Giá gạch -10%</button><button class="chip">+ Thêm</button></div>`,'Shopify discount · active')}
   ${fld('Key bắt buộc',`<div class="chips"><span class="chip chip--ind">${I('lock',13)}BUY 2 GET 1 FREE</span><span class="chip chip--ind">${I('lock',13)}Free size exchange 30 days</span></div>`,'Quy tắc creative Handora')}
   ${fld('Headline gợi ý',`${['Christmas nails, ready by 7 Dec','Buy 2, get 1 free this Christmas','Wrong fit? Free size exchange'].map((h,i)=>`<button class="hl ${i===0?'on':''}"><span>${h}</span><span class="rd"></span></button>`).join('')}`,cl?'Claude · từ ưu đãi + key':'Claude · từ ưu đãi + key')}
  </div></div>`;
}
function s5(){
  const rows=PRODS.slice(0,6);
  const stp=['Ảnh thành phần','Tách nền','Ghép','Chữ','QA'];
  const body=rows.map((p,i)=>{const cells=stp.map((s,k)=>{let c='',t='Chờ';if(S.started){c=k<=1?'done':(k===2?'run':'');t=k<=1?'Xong':(k===2?'Đang chạy':'Chờ');if(k===1&&i%2===0){c='cache';t='Cache'}}else if(k===1){c='cache';t='Cache'}
    return `<span class="st ${c}">${c==='done'?I('check'):c==='cache'?I('refresh'):c==='run'?I('clock'):''}${t}</span>`}).join('');
   return `<div class="gt"><div class="rfc"><span class="th"><img src="img/${p[0]}.jpg" alt=""></span><span class="t"><b>${p[1]}</b><span>${p[2]}</span></span></div>${cells}</div>`}).join('');
  return `<div><div class="sech"><div><h2 class="h2">Tạo creative</h2><p class="sub">Chạy song song 6 luồng GPT Image 2.6. Tách nền Canva dùng lại cache nếu SP đã có.</p></div></div>
  <div class="kp4"><div class="kp"><span class="kp__l">Creative</span><span class="kp__v">10</span><span class="kp__s">1080×1350</span></div><div class="kp"><span class="kp__l">Thời gian ước tính</span><span class="kp__v">12–18 phút</span><span class="kp__s">6 luồng song song</span></div><div class="kp"><span class="kp__l">Chi phí ước tính</span><span class="kp__v">~$4.2</span><span class="kp__s">GPT $3.1 · Claude $1.1</span></div><div class="kp"><span class="kp__l">Cache tách nền</span><span class="kp__v g">6/10</span><span class="kp__s">Không tốn Canva</span></div></div>
  <div class="card2 mt"><div class="gt head"><span>Sản phẩm</span>${stp.map(s=>`<span>${s}</span>`).join('')}</div>${body}</div>
  <div class="mt"><div class="pbar"><i style="width:${S.started?'38%':'0'}"></i></div><p class="sub">${S.started?'Đang tạo 4/10 · còn khoảng 9 phút':'Chưa bắt đầu · sẽ không tạo hay bật ads trên Meta'}</p></div></div>`;
}
window.startGen=()=>{S.started=true;render();setTimeout(()=>{},0)};

function wiz(){
  const body={1:s1,2:s2,3:s3,4:s4,5:s5}[S.step]();
  return `${stepper()}<div class="sc-body"><div style="max-width:1120px;margin:0 auto">${body}</div></div>${foot()}`;
}

/* ── kết quả ── */
function viewRes(){
  const items=[['r1','a6',92,[['Bố cục khớp ad gốc',1],['Móng đúng SP',1],['Chữ không đè móng',1],['Key bắt buộc đủ',1]]],
   ['r2','a7',88,[['Bố cục khớp ad gốc',1],['Móng đúng SP',1],['Chữ không đè móng',1],['Key bắt buộc đủ',1]]],
   ['r3','a8',71,[['Bố cục khớp ad gốc',1],['Móng đúng SP',1],['Chữ không đè móng',1],['Key bắt buộc đủ',1]]],
   ['r4','a9',54,[['Bố cục khớp ad gốc',1],['Móng đúng SP',0,'Móng 3 sai hoạ tiết so với ảnh SP'],['Chữ không đè móng',0,'Headline chạm đầu móng ngón trỏ'],['Key bắt buộc đủ',1]]],
   ['r5','a10',90,[['Bố cục khớp ad gốc',1],['Móng đúng SP',1],['Chữ không đè móng',1],['Key bắt buộc đủ',1]]]];
  const cards=items.map(it=>{const st=S.res[it[0]];const q=it[3].map(x=>`<div class="${x[1]?'p':'f'}">${I(x[1]?'check':'x')}${x[0]}${x[2]?`<span class="why">${x[2]}</span>`:''}</div>`).join('');
   const sc=it[2]>=80;
   return `<article class="rc ${st==='ok'?'ok':st==='no'?'no':''}"><div class="rc__img"><img src="img/${it[1]}.jpg" alt=""><span class="cc__sc ${sc?'hi':''}">QA ${it[2]}</span>${st==='ok'?`<span class="chip chip--ok">${I('check')}Đã duyệt</span>`:st==='no'?`<span class="chip chip--bad">${I('x')}Từ chối</span>`:`<span class="chip chip--warn">Chờ duyệt</span>`}</div>
   <div class="rc__b"><div class="qa">${q}</div>
   ${st==='no'?`<div class="reason">${I('alert',14)}<span>Lý do: tay lệch tông da so với SP</span></div>`:''}
   <div class="rc__act">${st==='pending'?`<button class="btn btn--ok">${I('check')}Duyệt</button><button class="btn btn--bad">${I('x')}Từ chối</button>`:st==='no'?`<button class="btn btn--blk">${I('undo')}Làm lại theo lý do</button>`:`<button class="btn btn--blk" disabled>${I('check')}Đã duyệt</button>`}</div></div></article>`}).join('');
  return `<div class="sc-body"><div style="max-width:1240px;margin:0 auto">
   <div class="sech"><div><h2 class="h2">Kết quả · 5 creative mới</h2><p class="sub">1080×1350 · QA tự động chấm 4 tiêu chí. Chỉ gửi Owner khi QA đạt.</p></div><span class="sp"></span><button class="btn btn--pri">${I('send')}Gửi Owner duyệt (Tele)</button></div>
   <div class="rgrid">${cards}</div>
   <div class="sech mt"><div><h2 class="h2">Ads copy · creative đã duyệt</h2><p class="sub">Sửa được trước khi chuyển cho người dựng ads. Không tạo/bật ads trên Meta.</p></div></div>
   <div class="card2" style="padding:16px"><div class="cp3"><label class="w2">Primary text<textarea class="inp" rows="3">Christmas nails, ready by 7 Dec. Buy 2, get 1 free on every set. Wrong fit? Swap it free within 30 days.</textarea></label>
   <label>Headline<input class="inp" value="Buy 2 Get 1 FREE · Christmas Nails"></label><label>Description<input class="inp" value="Free size exchange 30 days"></label></div>
   <div class="note info mt">${I('shield',16)}<span>Handora chỉ <b>tạo creative và copy</b>. Việc đăng/bật ad trên Meta do Owner tự làm.</span></div></div></div></div>`;
}

function render(){
  topBar();
  const v=$('#views');
  v.innerHTML=S.view==='lib'?viewLib():S.view==='feed'?viewFeed():S.view==='wiz'?wiz():viewRes();
}
render();
