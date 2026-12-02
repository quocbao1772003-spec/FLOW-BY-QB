// node shoot.cjs  (NODE_PATH=E:/handora-final/node_modules)
const {chromium}=require('playwright');
const path=require('path'),fs=require('fs');
const url='file:///'+path.join(__dirname,'index.html').replace(/\\/g,'/');
const out=path.join(__dirname,'shots');fs.mkdirSync(out,{recursive:true});
const screens=[
 ['00-lib',"go('lib')"],
 ['01-step1',"openWiz(ADS[1],'scale')"],
 ['02-step2',"openWiz(ADS[1],'scale');setStep(2)"],
 ['03-step3',"openWiz(ADS[1],'scale');setStep(3)"],
 ['04-step4',"openWiz(ADS[1],'scale');setStep(4)"],
 ['05-step5',"openWiz(ADS[1],'scale');setStep(5);S.started=true;render()"],
 ['06-result',"openWiz(ADS[1],'scale');setStep(6)"],
 ['07-feed',"go('feed')"],
 ['08-clone-step1',"openWiz(FEED[1]&&{id:'c2',n:'Matching Mani',b:'Ersa',s:0,tpl:'Moodboard hàng móng + outfit',prod:true},'clone')"],
 ['09-clone-gfx',"openWiz({id:'c4',n:'5 Nails For $69',b:'Glamnetic',s:0,tpl:'Sale typography',prod:false},'clone');setStep(4)"],
 ['10-scale-gfx',"openWiz(ADS[2],'scale')"]
];
(async()=>{
  const b=await chromium.launch({channel:'chrome'});
  let bad=0;
  for(const [w,h,tag] of [[1366,800,'1366'],[390,844,'390']]){
    const ctx=await b.newContext({viewport:{width:w,height:h},deviceScaleFactor:1});
    const p=await ctx.newPage();
    await p.goto(url);await p.waitForTimeout(300);
    for(const [n,js] of screens){
      await p.evaluate(js);await p.waitForTimeout(150);
      await p.screenshot({path:path.join(out,`${n}-${tag}.png`)});
      // full scroll-body screenshot
      const r=await p.evaluate(()=>{
        const iss=[];
        document.querySelectorAll('button,.chip,.btn,.st,.cc__sc,.stp__i,.opt__lb,.pre__t b').forEach(e=>{
          if(e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).textOverflow!=='ellipsis'&&e.clientWidth>0)iss.push('tràn: '+(e.innerText||'').trim().slice(0,30));
        });
        const de=document.documentElement;
        if(de.scrollWidth>innerWidth+1)iss.push('cuộn ngang trang '+de.scrollWidth);
        document.querySelectorAll('.btn,.inp,.ibtn').forEach(e=>{const r=e.getBoundingClientRect();if(r.width&&Math.abs(r.height-40)>1&&!e.matches('textarea'))iss.push('cao≠40: '+(e.innerText||e.className).trim().slice(0,20)+' '+r.height)});
        return iss;
      });
      if(r.length){bad+=r.length;console.log(tag,n,[...new Set(r)].join(' | '))}
    }
    await ctx.close();
  }
  await b.close();console.log('lint issues',bad);
})();
