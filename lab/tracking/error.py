#!/usr/bin/env python3
"""Error del seguimiento frente a la verdad de synthetic.py, en px a 1080p.

Uso: vc track VIDEO --zone=... --json | python3 lab/tracking/error.py VIDEO
"""
import json,sys,math
T=json.load(open(sys.argv[1]+".json")); d=json.load(sys.stdin); e=[]
for s in d["samples"]:
    n=round(s["timeSec"]*30000/1001); q=T[n]["q"]
    e.append(sum(math.hypot((s["quad"][i]-q[i])*1920,(s["quad"][i+1]-q[i+1])*1080) for i in (0,2,4,6))/4)
print(d["stop"],round(d["stopSec"],2),len(e),"max %.2f mean %.2f px@1080p"%(max(e),sum(e)/len(e)))
