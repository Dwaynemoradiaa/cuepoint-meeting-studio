"""Windows quick start using the prebuilt web UI inside the release."""
from pathlib import Path
import hashlib
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import venv
import webbrowser

ROOT=Path(__file__).resolve().parents[1]

def main():
    os.chdir(ROOT)
    if sys.version_info<(3,10):
        raise RuntimeError("Install Python 3.11 or 3.12, then open Start Cuepoint.cmd again.")
    if not (ROOT/"web-dist/index.html").is_file():
        raise RuntimeError("Extract the entire Cuepoint release ZIP first. For a source checkout, run npm ci and npm run build:web.")
    folder=ROOT/".venv"
    exe=folder/("Scripts/python.exe" if os.name=="nt" else "bin/python")
    if not exe.is_file():venv.create(folder,with_pip=True)
    req=ROOT/("requirements-whisper.txt" if "--whisper" in sys.argv else "requirements.txt");signature=hashlib.sha256(req.read_bytes()+(ROOT/"requirements.txt").read_bytes()).hexdigest()
    flag=folder/"cuepoint-requirements.txt"
    if not flag.is_file() or flag.read_text()!=signature:
        print("Installing the meeting server for this folder…",flush=True)
        subprocess.run([str(exe),"-m","pip","install","--disable-pip-version-check","-r",str(req)],check=True)
        flag.write_text(signature)
    if "--whisper" in sys.argv:
        print("Preparing local captions. The first launch downloads the speech model.",flush=True)
        subprocess.run([str(exe),"-c","import os; from faster_whisper import WhisperModel; WhisperModel(os.environ.get('WHISPER_MODEL','tiny.en'), device='cpu', compute_type='int8')"],check=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
    url="http://127.0.0.1:"+str(port)
    # Keep the same browser origin on subsequent starts for saved memberships.
    portfile=ROOT/"data/last-port.txt";portfile.parent.mkdir(exist_ok=True)
    for preferred in [portfile.read_text().strip() if portfile.exists() else "8000",str(port)]:
        try:
            proposed=int(preferred)
            with socket.socket() as probe:probe.bind(("127.0.0.1",proposed))
            port=proposed;break
        except (ValueError,OSError):continue
    portfile.write_text(str(port));url="http://127.0.0.1:"+str(port)
    def open_when_ready():
        for _ in range(80):
            try:
                with urllib.request.urlopen(url+"/api/status",timeout=1) as r:
                    if r.status==200:webbrowser.open(url);return
            except OSError:time.sleep(.25)
    threading.Thread(target=open_when_ready,daemon=True).start()
    print("Cuepoint is opening at "+url+". Keep this window open during the meeting.",flush=True)
    subprocess.run([str(exe),"-m","uvicorn","backend.cuepoint.api:app","--host","127.0.0.1","--port",str(port)],check=True)
if __name__=="__main__":main()

