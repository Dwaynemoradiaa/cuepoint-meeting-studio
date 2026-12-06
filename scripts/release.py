"""Package the runnable UI and editable project, excluding local credentials and test data."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import sys

root=Path(__file__).resolve().parents[1]
output=Path(sys.argv[1]).resolve()
include_dirs=("backend","frontend","hosted","drizzle","scripts","tests","web-dist")
include_files=("README.md","Start Cuepoint.cmd","Start Cuepoint with local captions.cmd","requirements.txt","requirements-whisper.txt",".env.example",".gitignore",".dockerignore","Dockerfile","compose.yaml","render.yaml","package.json","package-lock.json","drizzle.config.ts")
files=[root/name for name in include_files]
for folder in include_dirs:
    files.extend(p for p in sorted((root/folder).rglob("*")) if p.is_file() and "__pycache__" not in p.parts and p.suffix!=".pyc" and p.name!="assets.generated.mjs")
output.parent.mkdir(parents=True,exist_ok=True)
with ZipFile(output,"w",compression=ZIP_DEFLATED,compresslevel=7) as archive:
    for f in files:
        relative=f.relative_to(root)
        archive.write(f,"Cuepoint/"+relative.as_posix())
with ZipFile(output) as archive:
    if archive.testzip():raise RuntimeError("Checksum verification failed")
    assert all("Cuepoint/"+f in archive.namelist() for f in ("Start Cuepoint.cmd","web-dist/index.html","web-dist/assets/studio.js","render.yaml","frontend/public/vision/vendor/gesture_recognizer.task"))
print(output.name,output.stat().st_size,"bytes,",len(files),"files")
