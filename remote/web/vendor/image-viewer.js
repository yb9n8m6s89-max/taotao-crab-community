// Shared by the desktop and mobile renderers. Only reuse an already displayed
// local image. Do not follow links or load remote previews.
(() => {
  'use strict';
  const selector = '.gc-art-img,.preview-image img,.user-images img,.attachment img,.tool-images img';
  function open(src, alt='') {
    if (!src || document.querySelector('.crab-viewer')) return;
    let url;
    try { url = new URL(src,document.baseURI); } catch { return; }
    if (!['data:','blob:'].includes(url.protocol) &&
        !(location.protocol==='file:' && url.protocol==='file:' && !url.hostname)) return;
    const english=document.documentElement.lang.startsWith('en');
    const label=(zh,en)=>english?en:zh;
    const previousFocus=document.activeElement;
    const dialog=document.createElement('dialog');
    dialog.className='crab-viewer lightbox';
    dialog.setAttribute('aria-label',label('图片预览','Image preview'));
    const stage=document.createElement('div'),bar=document.createElement('div'),img=new Image();
    stage.className='crab-stage';
    img.alt=alt;
    img.draggable=false;
    img.src=url.href;
    stage.append(img);
    dialog.append(stage,bar);
    const button=(text,title,action)=>{
      const b=document.createElement('button');
      b.type='button'; b.textContent=text; b.title=title;
      b.setAttribute('aria-label',title);
      b.onclick=action; bar.append(b); return b;
    };
    let scale=1,x=0,y=0;
    const clamp=(n,max)=>Math.max(-max,Math.min(n,max));
    function draw() {
      x=clamp(x,Math.max(0,(img.offsetWidth*scale-stage.clientWidth)/2));
      y=clamp(y,Math.max(0,(img.offsetHeight*scale-stage.clientHeight)/2));
      img.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
      reset.textContent=Math.round(scale*100)+'%';
      minus.disabled=scale<=0.25;
      plus.disabled=scale>=12;
      stage.style.cursor=scale>1?'grab':'zoom-in';
    }
    function zoom(factor,cx,cy) {
      const r=stage.getBoundingClientRect();
      const dx=(cx??r.left+r.width/2)-r.left-r.width/2;
      const dy=(cy??r.top+r.height/2)-r.top-r.height/2;
      const next=Math.max(.25,Math.min(12,scale*factor));
      x=dx+(x-dx)*next/scale; y=dy+(y-dy)*next/scale;
      scale=next; draw();
    }
    function fit(){ scale=1; x=y=0; draw(); }
    function cleanup(){
      window.removeEventListener('resize',draw);
      if(!dialog.isConnected)return;
      dialog.remove();
      if(previousFocus?.isConnected)previousFocus.focus?.({preventScroll:true});
    }
    dialog.addEventListener('close',cleanup,{once:true});
    function close(){dialog.close();cleanup();}
    const minus=button('−',label('缩小','Zoom out'),()=>zoom(0.8));
    const reset=button('100%',label('适应窗口','Fit to window'),fit);
    const plus=button('+',label('放大','Zoom in'),()=>zoom(1.25));
    button('1:1',label('原始尺寸','Actual size'),()=>{if(img.offsetWidth)zoom(img.naturalWidth/img.offsetWidth/scale);});
    const exit=button('×',label('关闭图片预览','Close image'),close);
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.onkeydown=e=>{
      if (['+','=','-','0','Escape'].includes(e.key)){
        e.preventDefault();e.stopPropagation();
        if(e.key==='Escape') close();
        else if(e.key==='0') fit();
        else zoom(e.key==='-' ? 0.8 : 1.25);
      }
    };
    stage.addEventListener('wheel',e=>{
      e.preventDefault();
      zoom(Math.exp(clamp(-e.deltaY*(e.deltaMode ? 0.1 : 0.003),.6)),e.clientX,e.clientY);
    },{passive:false});
    const points=new Map();
    const distance=()=>{const [a,b]=points.values();return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);};
    let moved=false;
    stage.onpointerdown=e=>{
      if(e.button!==0)return;
      if(!points.size)moved=false;
      if(points.size)moved=true;
      points.set(e.pointerId,e);
      stage.setPointerCapture(e.pointerId);
    };
    stage.onpointermove=e=>{
      const prev=points.get(e.pointerId);
      if(!prev)return;
      const before=points.size===2?distance():0;
      points.set(e.pointerId,e);
      const dx=e.clientX-prev.clientX,dy=e.clientY-prev.clientY;
      if(dx||dy)moved=true;
      if(before){
        const [a,b]=points.values();
        zoom(distance()/before,(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2);
      }else if(points.size===1){x+=dx;y+=dy;draw();}
    };
    stage.onlostpointercapture=stage.onpointerup=stage.onpointercancel=e=>points.delete(e.pointerId);
    stage.onclick=e=>{if(!moved && e.target===stage)close();};
    img.ondblclick=e=>scale>1?fit():zoom(2/scale,e.clientX,e.clientY);
    img.onload=draw;
    window.addEventListener('resize',draw);
    document.body.append(dialog);
    dialog.showModal();draw();exit.focus();
  }
  document.addEventListener('click',e=>{
    const img=e.target.closest?.(selector);
    if(!img || img.tagName!=='IMG')return;
    e.preventDefault();e.stopPropagation();open(img.currentSrc||img.src,img.alt);
  },true);
  window.CrabImageViewer={open};
})();
