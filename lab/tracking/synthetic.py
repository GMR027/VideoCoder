#!/usr/bin/env python3
"""Clip sintético con verdad exacta para medir el motor de seguimiento.

Una zona con textura se traslada, gira y escala sobre un fondo con ruido.
Escribe VIDEO y VIDEO.json con las 4 esquinas reales de cada fotograma.
Uso: python3 lab/tracking/synthetic.py /tmp/vc-track/rot.mp4
"""
import numpy as np, subprocess, sys, json, math
out,W,H,N=sys.argv[1],1920,1080,150
F="30000/1001"; rng=np.random.default_rng(3)
def noise(h,w,c):
    g=rng.random((h//c+2,w//c+2)); y=np.arange(h)/c; x=np.arange(w)/c
    yi=y.astype(int);xi=x.astype(int);ay=(y-yi)[:,None];ax=(x-xi)[None]
    return (g[yi][:,xi]*(1-ay)*(1-ax)+g[yi][:,xi+1]*(1-ay)*ax+g[yi+1][:,xi]*ay*(1-ax)+g[yi+1][:,xi+1]*ay*ax)
bg=(80+60*noise(H,W,40)+30*noise(H,W,9)).astype(np.uint8)
ob=(40+110*noise(240,360,24)+90*noise(240,360,7)).astype(np.uint8)
p=subprocess.Popen(["ffmpeg","-loglevel","error","-y","-f","rawvideo","-pix_fmt","gray","-s",f"{W}x{H}","-r",F,"-i","-","-c:v","libx264","-preset","veryfast","-crf","16","-pix_fmt","yuv420p",out],stdin=subprocess.PIPE)
T=[]
for n in range(N):
    t=n*1001/30000; s=1+0.003*n; cx,cy=480+6*n,500+180*math.sin(n/25)
    a=0.3*math.sin(n/30); c,d=math.cos(a)*s,math.sin(a)*s
    R=220*s; x0,x1=max(0,int(cx-R)),min(W,int(cx+R)); y0,y1=max(0,int(cy-R)),min(H,int(cy+R))
    Y,X=np.mgrid[y0:y1,x0:x1]; X=X-cx;Y=Y-cy
    u=(X*c+Y*d)/s/s+180; v=(-X*d+Y*c)/s/s+120
    m=(u>=0)&(v>=0)&(u<359)&(v<239); ui=np.clip(u,0,358.9);vi=np.clip(v,0,238.9)
    iu=ui.astype(int);iv=vi.astype(int);fu=ui-iu;fv=vi-iv;o=ob.astype(float)
    val=(o[iv,iu]*(1-fu)+o[iv,iu+1]*fu)*(1-fv)+(o[iv+1,iu]*(1-fu)+o[iv+1,iu+1]*fu)*fv
    f=bg.copy(); r=f[y0:y1,x0:x1]; r[m]=val[m].astype(np.uint8); p.stdin.write(f.tobytes())
    q=[]
    for (px,py) in [(-160,-100),(160,-100),(160,100),(-160,100)]:
        q+=[(cx+px*c-py*d+.5)/W,(cy+px*d+py*c+.5)/H]
    T.append({"t":t,"q":q})
p.stdin.close();p.wait(); json.dump(T,open(out+".json","w"))
