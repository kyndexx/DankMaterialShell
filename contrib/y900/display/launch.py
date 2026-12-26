#!/usr/bin/python3 -IB
"""Start the pinned Dux UI with Y900 display controls or use its embedded UI."""
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys


SERVICE = "/usr/libexec/dux-shell/dms-service"
REVISION = "9a2f8a5a00c5f636"
PACKAGE = "dux-shell-touch 1:2.2.0.r6408.g1bd3f236-1"
SOURCES = {
    "Services/RefreshRateService.qml": "e3877ba5707ae8d1818d284be594f11a4ce8be3325e7cdf4037439e9835e8897",
    "Common/OutputModel.js": "be19435d76d0b8919f96527f88e9ddba6566d94295e038625516d0a8390dbec7",
    "Modules/Settings/DisplayConfig/OutputCard.qml": "19b1f74a6923644c2e4f00271e281ef582ecdddb9f1d05127ce1a574578204b1",
    "Modules/Settings/DisplayConfig/DisplayConfigState.qml": "575cc685de66747bfaa18d782f47fc6c1e2e413f1352205d5b97faaf657fd9d2",
}


def stage():
    if Path("/etc/tb522fu/board").read_text().strip() != "lenovo-tb522fu":
        return None
    if subprocess.check_output(["/usr/bin/pacman", "-Q", "dux-shell-touch"],
                                text=True, timeout=5).strip() != PACKAGE:
        return None
    root = Path(os.environ["XDG_RUNTIME_DIR"]) / "tb522fu-dux-display"
    ui = root / "ui"
    base = Path.home() / ".cache/dms/shell" / REVISION
    overlay = Path(__file__).resolve().parent
    if root.resolve() != root or root.stat().st_uid != os.getuid() or ui.exists():
        return None
    if base.resolve() != base or (base / ".dankrev").read_text().strip() != REVISION:
        return None
    for name, source_digest in SOURCES.items():
        if hashlib.sha256((base / name).read_bytes()).hexdigest() != source_digest:
            return None
        if not (overlay / Path(name).name).is_file():
            return None
    # The packaged cache is immutable. Keep the merged view only for this service.
    ui.mkdir(mode=0o700)
    for src in base.rglob("*"):
        relative = src.relative_to(base)
        dest = ui / relative
        info = src.lstat()
        if stat.S_ISDIR(info.st_mode):
            dest.mkdir(mode=0o700)
        elif stat.S_ISREG(info.st_mode):
            path = overlay / src.name if relative.as_posix() in SOURCES else src
            shutil.copyfile(path, dest)
            dest.chmod(0o700 if info.st_mode & 0o111 else 0o600)
        else:
            raise ValueError("unsupported cache entry")
    return ui


def main():
    if os.geteuid() == 0:
        raise SystemExit("Use the graphical account")
    try:
        ui = stage()
    except (KeyError, OSError, ValueError, subprocess.SubprocessError):
        ui = None
    if sys.argv[1:] == ["--stage-only"]:
        raise SystemExit(0 if ui else 1)
    selection = ["--config", str(ui)] if ui else []
    print("Y900 display UI:", "ready" if ui else "falling back to embedded UI", flush=True)
    os.execv(SERVICE, [SERVICE, *selection, "run", "--session"])


if __name__ == "__main__":
    main()
