import argparse
import os
from pathlib import Path
import uvicorn
if __name__=="__main__":
    p=argparse.ArgumentParser(add_help=False)
    p.add_argument("--port",type=int,default=int(os.getenv("PORT","8000")))
    p.add_argument("--host",default="0.0.0.0")
    opts,_=p.parse_known_args()
    root=Path(__file__).resolve().parents[1]
    os.chdir(root)
    uvicorn.run("backend.cuepoint.api:app",host=opts.host,port=opts.port,app_dir=str(root))

