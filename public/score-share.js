"use strict";
/* مشاركة القيد: زر واحد لكل القيود. اللي يفتح الرابط يشوف القيد ويكمل التسجيل، وكل شي يتحدث عند الكل.
   init({kind, key, get, set, fresh}): kind نوع القيد، key مكان حفظه بالتلفون، get ترجع القيد، set تعرض قيد جاي من غيرك، fresh تبدا لعبة جديدة لما ينتهي المشترك */
const Share=(()=>{
  const get1=k=>{try{return JSON.parse(localStorage.getItem(k))}catch{return null}},put1=(k,v)=>{try{v===null?localStorage.removeItem(k):localStorage.setItem(k,JSON.stringify(v))}catch{}};
  const q=new URLSearchParams(location.search).get("q")||"";
  let o=null,id="",mine=null,ws=null,v=0,dirty=false,fly=false,n=0,dead="",wait=0,tm=0,push1=0,panel=null,busy=false;
  /* يرجع مكان الحفظ: القيد المشترك ينحفظ بروحه وما يمس قيدك الخاص */
  function key(base){
    mine=get1(base+".share"); // {id,key}: قيد أنا شاركته من هالتلفون
    id=/^[0-9a-f]{16}$/.test(q)?q:mine?mine.id:"";
    if(id&&id!==(mine&&mine.id))document.documentElement.classList.add("sh-guest");
    return id&&id!==(mine&&mine.id)?base+"."+id:base;
  }
  const meta=()=>put1("diwan.sh."+id,{v,dirty});
  const say=(m,ms=2600)=>{const t=document.createElement("div");t.className="toast";t.textContent=m;document.body.append(t);setTimeout(()=>t.remove(),ms)};
  const live=()=>ws&&ws.readyState===1;
  function init(opt){
    o=opt;
    const st=document.createElement("style");
    st.textContent=`header.hd h1{margin-inline-end:auto}.sh-b{font:600 .8rem var(--body);color:var(--paper);background:#0006;border:1px solid var(--line);border-radius:99px;min-height:36px;padding:6px 12px;cursor:pointer;white-space:nowrap}.sh-b.on{border-color:#3fae6e;color:#c9f0d8;background:#12301fcc}.sh-b.off{border-color:#d06c58;color:#ffd8cf}.sh-guest #end{display:none}.sh-p .bx{width:min(340px,92vw);display:grid;gap:10px}.sh-p svg{width:min(210px,52vw);height:auto;border-radius:12px;background:#fff;justify-self:center}.sh-p h2{margin:0;font-size:1.3rem;color:var(--brass-hi)}.sh-p p{margin:0;font-size:.9rem;line-height:1.7}.toast{width:max-content;max-width:90vw;text-align:center}`;
    document.head.append(st);
    const b=document.createElement("button");b.className="sh-b";b.id="shareBtn";b.onclick=click;
    document.querySelector("header.hd a.back").before(b);
    if(id){if(!q)history.replaceState(null,"","?q="+id);const m=get1("diwan.sh."+id);if(m){v=m.v|0;dirty=!!m.dirty}connect()}
    paint();
    try{const t=sessionStorage.getItem("diwan.sh.msg");if(t){sessionStorage.removeItem("diwan.sh.msg");say(t,4000)}}catch{}
    const back=()=>{if(id&&!dead&&document.visibilityState==="visible"&&!live()){clearTimeout(tm);wait=0;connect()}};
    addEventListener("visibilitychange",back);addEventListener("online",back);addEventListener("pageshow",back);
    setInterval(()=>{if(live())try{ws.send("ping")}catch{}},25000);
  }
  function paint(){
    const b=document.getElementById("shareBtn");if(!b)return;
    b.className="sh-b"+(id&&!dead?live()?" on":" off":"");
    b.textContent=dead==="gone"?"وقفت المشاركة":!id||dead?"مشاركة":live()?`مشترك · ${n||1}`:"يتصل…";
    if(panel){const c=panel.querySelector("[data-n]");if(c)c.textContent=live()?`متصلين الحين: ${n||1}`:"قاعد يتصل…"}
  }
  function connect(){
    if(ws)try{ws.onclose=null;ws.onmessage=null;ws.close()}catch{}
    if(fly)dirty=true;
    const w=new WebSocket(`${location.protocol==="https:"?"wss":"ws"}://${location.host}/api/score/ws?id=${id}`);ws=w;fly=false;
    w.onopen=paint;
    w.onmessage=e=>{if(e.data==="pong")return;let m;try{m=JSON.parse(e.data)}catch{return}on(m)};
    w.onclose=()=>{if(ws!==w)return;ws=null;if(fly){dirty=true;fly=false}paint();if(id&&!dead){clearTimeout(tm);tm=setTimeout(connect,Math.min(8000,700*2**wait++))}};
  }
  const same=(a,b)=>{const k=x=>x&&typeof x==="object"?Array.isArray(x)?x.map(k):Object.fromEntries(Object.keys(x).sort().map(i=>[i,k(x[i])])):x;return JSON.stringify(k(a))===JSON.stringify(k(b))};
  function take(m,msg){v=m.v;dirty=false;fly=false;clearTimeout(push1);const eq=same(m.s,o.get());if(!eq){busy=true;try{o.set(m.s)}finally{busy=false}}meta();if(msg&&!eq)say(msg)}
  function on(m){
    if(m.t==="n"){n=m.n;wait=0;paint();return}
    if(m.t==="st"){
      if(m.kind!==o.kind){location.replace(`/${m.kind}/?q=${id}`);return}
      if(fly)return; // تسجيلي بالطريق: السيرفر بيرد بالقبول أو بآخر نسخة
      if(dirty){if(m.v===v){send();return}take(m,"غيرك سجل قبلك، شيّك على القيد وسجل مرة ثانية");return}
      take(m);return;
    }
    if(m.t==="ok"){v=m.v;fly=false;meta();if(dirty)send();return}
    if(m.t==="no"){take(m,"غيرك سجل قبلك، شيّك على القيد وسجل مرة ثانية");return}
    if(dead==="end")return;
    if(m.t==="gone"||m.t==="full"){
      dead=m.t;clearTimeout(tm);
      const owner=mine&&mine.id===id,ended=m.t==="gone"&&m.why!=="stop"; // انتهى بروحه: خلصت اللعبة أو ساعة بدون تسجيل
      const txt=m.why==="over"?"خلصت اللعبة وانتهى القيد المشترك":m.why==="idle"?"ساعة بدون تسجيل، وانتهى القيد المشترك":"القيد المشترك انتهى";
      if(m.t==="gone"&&owner){
        const keep=dirty; // سجلت وأنا مقطوع: ما نمسح اللي ما وصل السيرفر
        put1(o.key+".share",null);put1("diwan.sh."+id,null);mine=null;id="";dead="";dirty=false;fly=false;clearTimeout(push1);history.replaceState(null,"",location.pathname);
        if(panel){panel.remove();panel=null}
        if(ended){if(!keep)o.fresh();say(keep?txt+"، وتسجيلك باقي عندك":txt,4000)}
      }else if(ended){put1(o.key+"."+id,null);put1("diwan.sh."+id,null);try{sessionStorage.setItem("diwan.sh.msg",txt)}catch{}location.replace(location.pathname);return}
      else say(m.t==="full"?"القيد فيه ناس واجد، جرّب بعد شوي":"المشاركة وقفت، القيد هذا ما عاد يتحدث",4000);
      paint();
    }
  }
  function send(){if(!live()||fly)return;fly=true;dirty=false;ws.send(JSON.stringify({t:"put",base:v,s:o.get()}));put1("diwan.sh."+id,{v,dirty:true})}
  /* ينادى مع كل حفظ */
  function push(){if(!id||dead||!o||busy)return;dirty=true;meta();clearTimeout(push1);push1=setTimeout(send,150)}
  async function click(){
    if(id&&!dead)return show();
    const b=document.getElementById("shareBtn");
    if(dead==="gone"){say("صاحب القيد وقف المشاركة. تقدر تكمل، بس التسجيل يبقى عندك بروحك",4000);return}
    if(dead==="full"){dead="";wait=0;connect();paint();return}
    b.disabled=true;
    try{
      const r=await fetch("/api/score/create",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({kind:o.kind,s:o.get()})}),j=await r.json();
      if(!j.id)throw Error(j.error||"ما قدرت أشارك القيد");
      mine={id:j.id,key:j.key};id=j.id;v=1;dirty=false;n=1;put1(o.key+".share",mine);meta();history.replaceState(null,"","?q="+id);connect();show();
    }catch(e){say(/[\u0600-\u06FF]/.test(e.message)?e.message:"ما فيه اتصال، جرّب مرة ثانية")}
    b.disabled=false;paint();
  }
  /* إنهاء القيد من صاحبه: توقف المشاركة عند الكل */
  function end(){if(!mine)return;if(live())try{ws.send(JSON.stringify({t:"stop",key:mine.key}))}catch{}put1(o.key+".share",null);put1("diwan.sh."+mine.id,null);dead="end"}
  const link=()=>`${location.origin}${location.pathname}?q=${id}`;
  async function show(){
    if(panel)panel.remove();
    const d=panel=document.createElement("div");d.className="win sh-p";d.setAttribute("role","dialog");
    d.innerHTML=`<div class="bx"><h2>مشاركة القيد</h2><div id="shqr" style="display:grid"></div><p>اللي يفتح الرابط أو يصور المربع يشوف القيد ويكمل التسجيل معاكم.</p><p class="muted" data-n></p><button class="btn primary" data-x="send">ارسل الرابط</button><button class="btn" data-x="close">رجوع للقيد</button>${mine&&mine.id===id?'<button class="btn sm red" data-x="stop">وقف المشاركة</button>':""}</div>`;
    const shut=()=>{d.remove();if(panel===d)panel=null};
    d.querySelector('[data-x="close"]').onclick=shut;
    d.querySelector('[data-x="send"]').onclick=async()=>{const url=link(),title=document.title;
      if(navigator.share){try{await navigator.share({title,text:`${title}: افتح الرابط وكمّل التسجيل معانا`,url});return}catch(e){if(e&&e.name==="AbortError")return}}
      try{await navigator.clipboard.writeText(url);say("نسخت الرابط، الصقه للربع")}catch{prompt("انسخ الرابط",url)}};
    const s=d.querySelector('[data-x="stop"]');let sure=false;
    if(s)s.onclick=()=>{if(!live()){say("ما فيه اتصال، جرّب بعد شوي");return}if(!sure){sure=true;s.textContent="متأكد؟ الرابط بيوقف عند الكل، والقيد يبقى عندك";return}ws.send(JSON.stringify({t:"stop",key:mine.key}));shut()};
    document.body.append(d);paint();
    try{await qr();const c=window.qrcode(0,"M");c.addData(link());c.make();d.querySelector("#shqr").innerHTML=c.createSvgTag({cellSize:6,margin:3,scalable:true,alt:"QR"})}catch{}
  }
  const qr=()=>window.qrcode?Promise.resolve():new Promise((y,x)=>{const s=document.createElement("script");s.src=QRSRC;s.onload=y;s.onerror=x;document.head.append(s)});
  const QRSRC="/mafia/theme/qr.js";
  return{key,init,push,end,guest:()=>!!id&&!(mine&&mine.id===id)};
})();
