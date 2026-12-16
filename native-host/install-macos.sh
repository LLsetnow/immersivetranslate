#!/bin/zsh
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
manifest_dir="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
manifest_name="com.timecyber.immersivetranslate.manga_backend.json"
python_bin="$HOME/Documents/github/manga-translator-ui/.venv/bin/python"
if [[ ! -x "$python_bin" ]]; then
  python_bin="$(command -v python3)"
fi

build_dir="$(mktemp -d)"
trap 'rm -rf -- "$build_dir"' EXIT

"$python_bin" - "$build_dir" "$script_dir" "$manifest_name" "$python_bin" <<'PYTHON'
from pathlib import Path
import json
import sys

build, source = map(Path, sys.argv[1:3])
name, python = sys.argv[3:]
paths = {
    "MANGA_NATIVE_PYTHON": python,
    "MANGA_NATIVE_SCRIPT": str(source / "manga_backend_host.py"),
}
(build / "launcher-paths.h").write_text(
    "".join(f"#define {key} {json.dumps(path, ensure_ascii=False)}\n" for key, path in paths.items()),
    encoding="utf-8",
)
manifest = json.loads((source / name).read_text(encoding="utf-8"))
manifest["path"] = str(source / "manga_backend_host")
(build / name).write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PYTHON

cc -O2 -Wall -Wextra -I "$build_dir" -o "$script_dir/manga_backend_host" "$script_dir/manga_backend_host.c"
mkdir -p "$manifest_dir"
cp "$build_dir/$manifest_name" "$manifest_dir/$manifest_name"
print "已安装 Zen Native Messaging 启动器：$manifest_dir/$manifest_name"
