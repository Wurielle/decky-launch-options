"""Build and validate a Decky release ZIP from the current checkout."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile


BUILDER = "ghcr.io/steamdeckhomebrew/builder"
DIGEST = "sha256:e2616e391f3ae9a46c4cf906b1091220c2506e7fb1301e16a2a72409efbce7c5"
CLI = "https://github.com/SteamDeckHomebrew/cli/releases/download/0.0.8/decky-linux-x86_64"
CLI_SHA256 = "6777e356508c1ce887f8e61b0fa4954bb48b32e6d97341eef68ea4e0d6ead9a0"


def build():
    # Decky runs this local image under the runner UID, without a home directory.
    # Install the workspace pnpm in the image so it needn't switch versions on
    # startup. Keep the upstream entrypoint and its frozen-lockfile install.
    dockerfile = f"""FROM {BUILDER}@{DIGEST}
RUN npm install --global pnpm@10.34.4
ENV HOME=/tmp NX_DAEMON=false
"""
    subprocess.run(["docker", "build", "-t", BUILDER + ":latest", "-"],
                   input=dockerfile, text=True, check=True)
    with tempfile.TemporaryDirectory() as tmp:
        cli = Path(tmp) / "decky"
        subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", cli, CLI], check=True)
        if hashlib.sha256(cli.read_bytes()).hexdigest() != CLI_SHA256:
            raise ValueError("Unexpected Decky CLI checksum")
        cli.chmod(0o755)
        subprocess.run([cli, "plugin", "build", Path.cwd()], check=True)


def verify(path, version):
    with zipfile.ZipFile(path) as package:
        for item in ("package.json", "plugin.json", "main.py", "dist/index.js",
                     "runner_install.py", "run.py", "shared.py", "dlo-run.sh", "dlor-run.sh"):
            name = "Launch Options/" + item
            if package.namelist().count(name) != 1 or not package.getinfo(name).file_size:
                raise ValueError(f"Expected one nonempty {name}")
        if json.loads(package.read("Launch Options/package.json"))["version"] != version:
            raise ValueError(f"Expected plugin version {version}")
        if package.testzip() is not None:
            raise ValueError("Corrupt plugin ZIP")


if __name__ == "__main__":
    version = sys.argv[1]
    build()
    path = Path("out/Launch Options.zip")
    verify(path, version)
    suffix = "-with-store" if version.endswith("-with-store") else ""
    target = path.with_name(f"decky-launch-options{suffix}.zip")
    path.rename(target)
    print(f"Verified {target} for {version}")
