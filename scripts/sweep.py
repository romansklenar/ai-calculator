"""One-off collection of Apple CZ prices from the apple.com/cz configurator (output data/apple/*.json).
Serves as input for manually editing data/hardware.base.json. Usage: python3 scripts/sweep.py scripts"""
import json,sys
sys.path.insert(0,sys.argv[1])
from uc import call,state
CH="processor-dimensionChip-cpuCoreCount-gpuCoreCount"; MEM="memory-dimensionMemory"
fams={
 "MAC_MINI_2026_COLLECTION":({"processor-dimensionChip":"m6",CH:"m6-12-12"},[None],["m6-12-12","m5pro-15-16","m5pro-18-20"]),
 "MACSTUDIO_2026_COLLECTION":({"processor-dimensionChip":"m5max",CH:"m5max-18-32"},[None],["m5max-18-32","m5max-18-40","m5ultra-30-64","m5ultra-36-80"]),
 "MBP_2026_COLLECTION":({"processor-dimensionChip":"m6",CH:"m6-12-12","chassis-dimensionScreensize":"14inch","chassis-dimensionColor":"silver","display-dimensionFinish":"standard"},["14inch","16inch"],["m6-12-12","m5pro-15-16","m5pro-18-20","m5max-18-32","m5max-18-40"]),
}
res=[]
for coll,(sv0,sizes,chips) in fams.items():
  for size in sizes:
    for chip in chips:
      try:
        sv=dict(sv0); uv={CH:chip}
        if size and size!="14inch":
            b=call(coll,sv,{"chassis-dimensionScreensize":size}); sv,_,_=state(b)
        b=call(coll,sv,uv); s,p,o=state(b)
        if s.get(CH)!=chip or (size and s.get("chassis-dimensionScreensize")!=size):
            print("SKIP",coll,size,chip,s.get(CH),s.get("chassis-dimensionScreensize"),file=sys.stderr); continue
        m=o[MEM]; mems=list(m.get("compatibleOptions",{}))+list(m.get("upgradeOptions",{}))
        for mem in mems:
            if mem==s[MEM]: s2,p2=s,p
            else:
                b2=call(coll,s,{MEM:mem}); s2,p2,_=state(b2)
            r=dict(coll=coll,size=size,chip=chip,base_mem=s[MEM],base_storage=s.get("storage-dimensionCapacity"),base_price=p,mem=mem,
                   got_chip=s2.get(CH),got_mem=s2[MEM],storage=s2.get("storage-dimensionCapacity"),price=p2,mem_delta_listed=m.get("compatibleOptions",{}).get(mem,{}).get("priceDelta"))
            res.append(r); print(json.dumps(r))
      except Exception as e: print("ERR",coll,size,chip,e,file=sys.stderr)
json.dump(res,open(sys.argv[2],"w"),indent=1)
