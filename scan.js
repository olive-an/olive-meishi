/* 名刺の写真を読み取りやすくする部品（すべて端末の中で計算します。画像はどこにも送りません）
   ・quality(src)       明るさ・白とび・ぼやけ（ピント・手ブレ）を調べる
   ・detectQuad(src)    名刺の四隅を見つける（見つからないときは null）
   ・warp(src, quad)    四隅をまっすぐな長方形に直す（傾き・遠近のゆがみを補正し、背景を切り落とす）
   ・enhance(canvas)    明るさ・コントラストを整え、文字をくっきりさせる
   ・readQR(src)        QRコードを読む（BarcodeDetector があればそれ、なければ jsqr.js を読み込んで使う）
   ・parseQR(text)      QRコードの中身（vCard・MECARD・URL・メール・電話）を名刺の項目に分ける
   src は Image / canvas / video（width・height か videoWidth・videoHeight を持つもの） */
(function(){
  "use strict";
  function dims(src){ return [src.videoWidth||src.naturalWidth||src.width, src.videoHeight||src.naturalHeight||src.height]; }
  function small(src, max){
    var d=dims(src), r=Math.min(1, max/Math.max(d[0],d[1])), w=Math.max(8,Math.round(d[0]*r)), h=Math.max(8,Math.round(d[1]*r));
    var k=document.createElement("canvas"); k.width=w; k.height=h;
    var x=k.getContext("2d", {willReadFrequently:true}); x.drawImage(src,0,0,w,h);
    return {w:w, h:h, r:r, data:x.getImageData(0,0,w,h).data};
  }
  function grayOf(s){ var g=new Float32Array(s.w*s.h), d=s.data; for(var i=0;i<g.length;i++) g[i]=d[i*4]*0.299+d[i*4+1]*0.587+d[i*4+2]*0.114; return g; }

  /* ---- 明るさ・ぼやけ ---- */
  function quality(src){
    var s=small(src, 320), g=grayOf(s), n=g.length, sum=0, over=0, under=0, lap=0, m=0;
    for(var i=0;i<n;i++){ sum+=g[i]; if(g[i]>=254) over++; if(g[i]<25) under++; }
    for(var y=1;y<s.h-1;y++) for(var x=1;x<s.w-1;x++){
      var p=y*s.w+x, v=4*g[p]-g[p-1]-g[p+1]-g[p-s.w]-g[p+s.w]; lap+=v*v; m++;
    }
    return {luma:sum/n, over:over/n, under:under/n, sharp:Math.sqrt(lap/Math.max(1,m))};
  }

  /* ---- 四隅を見つける ----
     背景（写真のふち）の色と違うところ、または明るさのしきい値（大津の方法）で分けたところを「名刺」とみて、
     その形の四つの角（左上・右上・右下・左下）を取ります。四角形として不自然なら使いません。 */
  function otsu(g){
    var hist=new Array(256).fill(0); for(var i=0;i<g.length;i++) hist[Math.max(0,Math.min(255,g[i]|0))]++;
    var total=g.length, sum=0; for(var t=0;t<256;t++) sum+=t*hist[t];
    var sB=0, wB=0, best=0, th=128;
    for(t=0;t<256;t++){ wB+=hist[t]; if(!wB) continue; var wF=total-wB; if(!wF) break; sB+=t*hist[t];
      var mB=sB/wB, mF=(sum-sB)/wF, v=wB*wF*(mB-mF)*(mB-mF); if(v>best){best=v; th=t;} }
    return th;
  }
  function biggestBlob(mask, w, h){
    // いちばん大きいかたまりだけを残す（小さなゴミや影を無視する）
    var lab=new Int32Array(w*h), best=0, bestId=0, id=0, stack=new Int32Array(w*h);
    for(var p=0;p<w*h;p++){
      if(!mask[p]||lab[p]) continue; id++; var sp=0, cnt=0; stack[sp++]=p; lab[p]=id;
      while(sp){ var q=stack[--sp]; cnt++; var x=q%w, y=(q/w)|0;
        if(x>0&&mask[q-1]&&!lab[q-1]){lab[q-1]=id;stack[sp++]=q-1;}
        if(x<w-1&&mask[q+1]&&!lab[q+1]){lab[q+1]=id;stack[sp++]=q+1;}
        if(y>0&&mask[q-w]&&!lab[q-w]){lab[q-w]=id;stack[sp++]=q-w;}
        if(y<h-1&&mask[q+w]&&!lab[q+w]){lab[q+w]=id;stack[sp++]=q+w;} }
      if(cnt>best){best=cnt; bestId=id;}
    }
    var out=new Uint8Array(w*h); for(p=0;p<w*h;p++) out[p]=lab[p]===bestId?1:0;
    return {mask:out, count:best};
  }
  function fillRows(mask, w, h){
    // 名刺の中の文字（背景と同じ色に見えるところ）の穴を、横方向に埋める
    for(var y=0;y<h;y++){ var a=-1,b=-1; for(var x=0;x<w;x++) if(mask[y*w+x]){ if(a<0)a=x; b=x; } if(a>=0) for(x=a;x<=b;x++) mask[y*w+x]=1; }
    return mask;
  }
  function corners(mask, w, h){
    var tl=[0,0,1e9], tr=[0,0,-1e9], br=[0,0,-1e9], bl=[0,0,1e9];
    for(var y=0;y<h;y++) for(var x=0;x<w;x++){ if(!mask[y*w+x]) continue;
      var s=x+y, d=x-y;
      if(s<tl[2]) tl=[x,y,s]; if(s>br[2]) br=[x,y,s]; if(d>tr[2]) tr=[x,y,d]; if(d<bl[2]) bl=[x,y,d]; }
    return [[tl[0],tl[1]],[tr[0],tr[1]],[br[0],br[1]],[bl[0],bl[1]]];
  }
  function area(q){ var a=0; for(var i=0;i<4;i++){ var p=q[i], r=q[(i+1)%4]; a+=p[0]*r[1]-r[0]*p[1]; } return Math.abs(a)/2; }
  function dist(a,b){ return Math.hypot(a[0]-b[0], a[1]-b[1]); }
  function convex(q){ var sg=0; for(var i=0;i<4;i++){ var a=q[i],b=q[(i+1)%4],c=q[(i+2)%4], z=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]); if(Math.abs(z)<1e-9) return false; var s=z>0?1:-1; if(!sg) sg=s; else if(s!==sg) return false; } return true; }
  function okQuad(q, w, h, cnt){
    if(!convex(q)) return 0;
    var A=area(q), frac=A/(w*h); if(frac<0.12||frac>0.98) return 0;
    if(cnt/A<0.8) return 0;                                       // 四角形の中がほとんど名刺で埋まっていること
    var top=dist(q[0],q[1]), bot=dist(q[3],q[2]), lef=dist(q[0],q[3]), rig=dist(q[1],q[2]);
    if(Math.min(top,bot)/Math.max(top,bot)<0.6 || Math.min(lef,rig)/Math.max(lef,rig)<0.6) return 0;
    var a=(top+bot)/(lef+rig); if(!((a>=1.25&&a<=2.2)||(a>=0.45&&a<=0.8))) return 0;  // 名刺の縦横比（55×91mm 前後）
    return frac;
  }
  function detectQuad(src){
    var s=small(src, 220), w=s.w, h=s.h, d=s.data, g=grayOf(s), cands=[];
    // 1) ふちの色と違うところ
    var sr=0,sg=0,sb=0,n=0;
    for(var x=0;x<w;x++) for(var y=0;y<h;y++) if(x<3||y<3||x>=w-3||y>=h-3){ var p=(y*w+x)*4; sr+=d[p]; sg+=d[p+1]; sb+=d[p+2]; n++; }
    sr/=n; sg/=n; sb/=n;
    var m1=new Uint8Array(w*h); for(var i=0;i<w*h;i++){ var q=i*4; m1[i]=(Math.abs(d[q]-sr)+Math.abs(d[q+1]-sg)+Math.abs(d[q+2]-sb))>70?1:0; }
    cands.push(m1);
    // 2) 明るい（白い名刺）・暗い（黒い名刺）
    var th=otsu(g), m2=new Uint8Array(w*h), m3=new Uint8Array(w*h);
    for(i=0;i<w*h;i++){ m2[i]=g[i]>th?1:0; m3[i]=g[i]<=th?1:0; }
    cands.push(m2, m3);
    var best=null, bestScore=0;
    cands.forEach(function(m){
      var b=biggestBlob(m, w, h); if(b.count<w*h*0.08) return;
      var mk=fillRows(b.mask, w, h), cnt=0; for(var i=0;i<w*h;i++) cnt+=mk[i];
      var q=corners(mk, w, h), sc=okQuad(q, w, h, cnt);
      if(sc>bestScore){ bestScore=sc; best=q; }
    });
    if(!best) return null;
    var k=1/s.r;   // もとの大きさにもどす（半画素ずらして中心に）
    return best.map(function(p){ return [(p[0]+0.5)*k, (p[1]+0.5)*k]; });
  }

  /* ---- 遠近の補正（四隅 → 長方形） ---- */
  function solve(A, b){ // ガウスの消去法（8元）
    var n=b.length; for(var i=0;i<n;i++){ A[i]=A[i].slice(); A[i].push(b[i]); }
    for(var c=0;c<n;c++){ var piv=c; for(var r=c+1;r<n;r++) if(Math.abs(A[r][c])>Math.abs(A[piv][c])) piv=r;
      var t=A[c]; A[c]=A[piv]; A[piv]=t; var v=A[c][c]; if(Math.abs(v)<1e-12) return null;
      for(var j=c;j<=n;j++) A[c][j]/=v;
      for(r=0;r<n;r++) if(r!==c){ var f=A[r][c]; if(f) for(j=c;j<=n;j++) A[r][j]-=f*A[c][j]; } }
    return A.map(function(row){ return row[n]; });
  }
  function homography(from, to){ // to の点 → from の点 へ写す行列（出力の画素から元の画素を引くため）
    var A=[], b=[];
    for(var i=0;i<4;i++){ var X=to[i][0], Y=to[i][1], x=from[i][0], y=from[i][1];
      A.push([X,Y,1,0,0,0,-x*X,-x*Y]); b.push(x);
      A.push([0,0,0,X,Y,1,-y*X,-y*Y]); b.push(y); }
    var h=solve(A,b); return h ? h.concat([1]) : null;
  }
  function warp(src, quad, maxLong){
    maxLong=maxLong||1600;
    var top=dist(quad[0],quad[1]), bot=dist(quad[3],quad[2]), lef=dist(quad[0],quad[3]), rig=dist(quad[1],quad[2]);
    var W=Math.max(top,bot), H=Math.max(lef,rig), r=Math.min(1, maxLong/Math.max(W,H));
    W=Math.max(16,Math.round(W*r)); H=Math.max(16,Math.round(H*r));
    var M=homography(quad, [[0,0],[W,0],[W,H],[0,H]]); if(!M) return null;
    var sd=dims(src), sk=document.createElement("canvas"); sk.width=sd[0]; sk.height=sd[1];
    var sx=sk.getContext("2d", {willReadFrequently:true}); sx.drawImage(src,0,0);
    var S=sx.getImageData(0,0,sd[0],sd[1]).data, sw=sd[0], sh=sd[1];
    var out=document.createElement("canvas"); out.width=W; out.height=H;
    var ox=out.getContext("2d"), O=ox.createImageData(W,H), od=O.data;
    for(var y=0;y<H;y++){ for(var x=0;x<W;x++){
      var X=x+0.5, Y=y+0.5, z=M[6]*X+M[7]*Y+M[8], u=(M[0]*X+M[1]*Y+M[2])/z-0.5, v=(M[3]*X+M[4]*Y+M[5])/z-0.5;
      var x0=Math.floor(u), y0=Math.floor(v), fx=u-x0, fy=v-y0;
      if(x0<0){x0=0;fx=0;} if(y0<0){y0=0;fy=0;} if(x0>=sw-1){x0=sw-2;fx=1;} if(y0>=sh-1){y0=sh-2;fy=1;}
      var p00=(y0*sw+x0)*4, p10=p00+4, p01=p00+sw*4, p11=p01+4, o=(y*W+x)*4;
      for(var c=0;c<3;c++) od[o+c]=(S[p00+c]*(1-fx)+S[p10+c]*fx)*(1-fy)+(S[p01+c]*(1-fx)+S[p11+c]*fx)*fy;
      od[o+3]=255; } }
    ox.putImageData(O,0,0);
    return out;
  }

  /* ---- 明るさ・コントラストを整え、文字をくっきり ---- */
  function enhance(cv){
    var w=cv.width, h=cv.height, x=cv.getContext("2d", {willReadFrequently:true}), img=x.getImageData(0,0,w,h), d=img.data, n=w*h;
    var hist=new Array(256).fill(0), i;
    for(i=0;i<n;i++) hist[(d[i*4]*0.299+d[i*4+1]*0.587+d[i*4+2]*0.114)|0]++;
    var lo=0, hi=255, acc=0; for(i=0;i<256;i++){ acc+=hist[i]; if(acc>n*0.01){lo=i;break;} }
    acc=0; for(i=255;i>=0;i--){ acc+=hist[i]; if(acc>n*0.01){hi=i;break;} }
    if(hi-lo<40){ lo=Math.max(0,lo-20); hi=Math.min(255,hi+20); }
    var lut=new Uint8ClampedArray(256), sc=255/Math.max(1,hi-lo);
    for(i=0;i<256;i++){ var v=Math.max(0,Math.min(1,(i-lo)*sc/255)); lut[i]=Math.round(255*Math.pow(v,0.9)); }
    for(i=0;i<n*4;i+=4){ d[i]=lut[d[i]]; d[i+1]=lut[d[i+1]]; d[i+2]=lut[d[i+2]]; }
    // 軽い輪郭強調（アンシャープ）
    var src=new Uint8ClampedArray(d), k=0.6;
    for(var y=1;y<h-1;y++) for(var xx=1;xx<w-1;xx++){ var p=(y*w+xx)*4;
      for(var c=0;c<3;c++){ var b=(src[p+c-4]+src[p+c+4]+src[p+c-w*4]+src[p+c+w*4])/4; d[p+c]=src[p+c]+k*(src[p+c]-b); } }
    var out=document.createElement("canvas"); out.width=w; out.height=h; out.getContext("2d").putImageData(img,0,0);
    return out;
  }

  /* ---- QRコード ---- */
  var jsqrP=null;
  function loadJsQR(){
    if(window.jsQR) return Promise.resolve();
    if(!jsqrP) jsqrP=new Promise(function(res,rej){ var t=document.createElement("script"); t.src="./jsqr.js"; t.onload=res; t.onerror=function(){ jsqrP=null; rej(new Error("QRの部品を読めません")); }; document.head.appendChild(t); });
    return jsqrP;
  }
  function readQR(src){
    if(window.BarcodeDetector){
      try{
        var bd=new BarcodeDetector({formats:["qr_code"]});
        return bd.detect(src).then(function(a){ return a&&a[0] ? a[0].rawValue : viaJs(src); }).catch(function(){ return viaJs(src); });
      }catch(e){}
    }
    return viaJs(src);
  }
  function viaJs(src){
    return loadJsQR().then(function(){
      var s=small(src, 1200), r=window.jsQR(s.data, s.w, s.h, {inversionAttempts:"attemptBoth"});
      if(r) return r.data;
      s=small(src, 700); r=window.jsQR(s.data, s.w, s.h, {inversionAttempts:"attemptBoth"});
      return r ? r.data : null;
    }).catch(function(){ return null; });
  }
  function parseQR(t){
    var o={}; if(!t) return o; t=String(t).trim();
    var line=function(re){ var m=t.match(re); return m ? m[1].trim() : ""; };
    if(/^BEGIN:VCARD/i.test(t)){
      var un=function(s){ return s.replace(/\\n/gi," ").replace(/\\([,;\\])/g,"$1"); };
      var fn=line(/^FN[^:\n]*:(.*)$/im), nn=(t.match(/^N(?:;[^:\n]*)?:(.*)$/im)||[])[1]||"";
      o.name=un(fn || nn.split(";").slice(0,2).filter(Boolean).join("　"));
      var org=line(/^ORG[^:\n]*:(.*)$/im).split(";"); o.company=un(org[0]||""); if(org[1]) o.department=un(org[1]);
      o.title=un(line(/^TITLE[^:\n]*:(.*)$/im));
      o.email=line(/^EMAIL[^:\n]*:(.*)$/im); o.url=line(/^URL[^:\n]*:(.*)$/im);
      (t.match(/^TEL[^\n]*$/gim)||[]).forEach(function(L){ var v=L.replace(/^[^:]*:/,"").trim(), ty=L.toUpperCase();
        if(/FAX/.test(ty)){ if(!o.fax) o.fax=v; } else if(/CELL/.test(ty)||/^0[5789]0/.test(v.replace(/\D/g,""))){ if(!o.mobile) o.mobile=v; } else if(!o.tel) o.tel=v; });
      var adr=line(/^ADR[^:\n]*:(.*)$/im); if(adr){ var a=adr.split(";"); o.postal=(a[5]||"").trim(); o.address=un([a[4],a[3],a[2]].filter(Boolean).join("")); }
    }else if(/^MECARD:/i.test(t)){
      var f=function(k){ var m=t.match(new RegExp("[:;]"+k+":((?:\\\\;|[^;])*)","i")); return m ? m[1].replace(/\\;/g,";").trim() : ""; };
      o.name=f("N").replace(/,/g,"　"); o.tel=f("TEL"); o.email=f("EMAIL"); o.url=f("URL"); o.address=f("ADR"); o.company=f("ORG");
    }else if(/^https?:\/\//i.test(t)) o.url=t;
    else if(/^mailto:/i.test(t)) o.email=t.replace(/^mailto:/i,"").split("?")[0];
    else if(/^tel:/i.test(t)) o.tel=t.replace(/^tel:/i,"");
    Object.keys(o).forEach(function(k){ if(!o[k]) delete o[k]; });
    return o;
  }

  window.Scan={quality:quality, detectQuad:detectQuad, warp:warp, enhance:enhance, readQR:readQR, parseQR:parseQR};
})();
