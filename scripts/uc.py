"""Pomocná funkce pro sweep.py: dotaz na endpoint konfigurátoru apple.com/cz (/shop/api/cto/update-config)."""
import json,subprocess,sys,urllib.parse
BASE="https://www.apple.com/cz/shop/api/cto/update-config"
def call(coll, sv, uv):
    q=[("collection",coll),("fae","true")]+[("sv."+k,v) for k,v in sv.items()]+[("uv."+k,v) for k,v in uv.items()]
    url=BASE+"?"+urllib.parse.urlencode(q)
    out=subprocess.run(["curl","-sL","-A","Mozilla/5.0","-H","Accept: application/json",url],capture_output=True,text=True).stdout
    return json.loads(out)["body"]
def state(b):
    dims=b["selectedKits"]["dimensions"]
    sv={k:v["dimensionValue"] for k,v in dims.items()}
    return sv, b["selectedKits"]["priceData"]["amount"], b["options"]
if __name__=="__main__":
    coll=sys.argv[1]; sv=json.loads(sys.argv[2]); uv=json.loads(sys.argv[3])
    b=call(coll,sv,uv); s,p,o=state(b)
    print(json.dumps(s),p)
    m=o.get("memory-dimensionMemory",{})
    print("mem compat",{k:v.get("priceDelta") for k,v in m.get("compatibleOptions",{}).items()},"upg",list(m.get("upgradeOptions",{})))
