#!/usr/bin/env python3
"""Compose the Tauri updater's ``latest.json`` from a release's ``.sig`` assets.

Why this exists: the three desktop matrix jobs of the Release workflow
must not each write ``latest.json`` themselves. In tauri-action@v0 the
updater JSON step (``src/upload-version-json.ts``, gated by the
``includeUpdaterJson`` input in ``src/index.ts``) downloads the current
``latest.json`` from the release, merges its own platforms in, deletes
the shared asset and re-uploads it — three jobs doing that concurrently
race on the same asset (the v0.9.1 Windows job died with
``Error: Not Found`` on update-a-release-asset and its platform entries
were lost). With ``includeUpdaterJson: false`` the action never writes
the file at all — the local ``writeFileSync`` lives inside that same
gated function — but it still uploads every ``.sig`` asset. So this
script runs once, after the matrix, and rebuilds the manifest from
those signatures.

It replicates the manifest semantics of tauri-action's
``uploadVersionJSON`` with unzipped signatures and
``updaterJsonPreferNsis: false`` (the defaults this project uses):

- one ``{os}-{arch}-{bundle}`` entry per signature file, plus one
  primary ``{os}-{arch}`` entry pointing at the highest-priority
  signature of that platform;
- signature priority: ``.AppImage.sig`` -> 100, ``.msi.sig`` -> 100,
  ``.exe.sig`` (NSIS) -> 99, everything else -> 0;
- ``signature`` is the exact content of the ``.sig`` file and ``url``
  the release download URL of the asset it belongs to.

An unclassifiable ``.sig`` file, or a missing primary platform, aborts
with a non-zero exit: shipping no manifest is bad, but shipping a
silently wrong one is worse — the failed job is what tells us a new
bundle type needs a rule here.
"""

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

# Bundle suffix -> (os, bundle name used in the `{os}-{arch}-{bundle}` key).
# The order matters: the first matching suffix wins.
BUNDLE_SUFFIXES = (
    (".app.tar.gz", "darwin", "app"),
    (".AppImage", "linux", "appimage"),
    (".deb", "linux", "deb"),
    (".rpm", "linux", "rpm"),
    (".msi", "windows", "msi"),
    (".exe", "windows", "nsis"),
)

# Arch tokens as they appear in the bundle file names -> manifest arch.
ARCH_TOKENS = (
    ("aarch64", "aarch64"),
    ("arm64", "aarch64"),
    ("amd64", "x86_64"),
    ("x86_64", "x86_64"),
    ("x64", "x86_64"),
)

# Primary platforms a complete CrossedArts release must carry.
REQUIRED_PRIMARIES = ("windows-x86_64", "darwin-aarch64", "linux-x86_64")


def signature_priority(sig_name: str) -> int:
    """Mirror tauri-action's signaturePriority() (unzipped, MSI preferred)."""
    if sig_name.endswith(".AppImage.sig"):
        return 100
    if sig_name.endswith(".msi.sig"):
        return 100
    if sig_name.endswith(".exe.sig"):
        return 99
    return 0


def classify(sig_name: str) -> tuple[str, str, str, str]:
    """Map a ``.sig`` file name to (asset name, os, arch, bundle)."""
    asset_name = sig_name[: -len(".sig")]
    for suffix, os_name, bundle in BUNDLE_SUFFIXES:
        if asset_name.endswith(suffix):
            break
    else:
        raise ValueError(f"unclassifiable signature file: {sig_name}")
    for token, arch in ARCH_TOKENS:
        if token in asset_name:
            break
    else:
        raise ValueError(f"no known arch token in signature file: {sig_name}")
    return asset_name, os_name, arch, bundle


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True, help="Release tag, e.g. v0.9.2")
    parser.add_argument("--repo", required=True, help="owner/name of the repository")
    parser.add_argument("--notes", required=True, help="Release notes for the manifest")
    parser.add_argument("--assets-dir", required=True, help="Directory holding the .sig files")
    parser.add_argument("--output", default="latest.json", help="Where to write the manifest")
    args = parser.parse_args()

    assets_dir = Path(args.assets_dir)
    sig_files = sorted(assets_dir.glob("*.sig"))
    if not sig_files:
        print(f"error: no .sig files found in {assets_dir}", file=sys.stderr)
        return 1

    version = args.tag[1:] if args.tag.startswith("v") else args.tag
    download_base = f"https://github.com/{args.repo}/releases/download/{args.tag}"

    platforms: dict[str, dict[str, str]] = {}
    primaries: dict[tuple[str, str], tuple[int, str, dict[str, str]]] = {}
    for sig_path in sig_files:
        try:
            asset_name, os_name, arch, bundle = classify(sig_path.name)
        except ValueError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        entry = {
            "signature": sig_path.read_text(encoding="utf-8"),
            "url": f"{download_base}/{asset_name}",
        }
        platforms[f"{os_name}-{arch}-{bundle}"] = entry
        key = (os_name, arch)
        candidate = (signature_priority(sig_path.name), sig_path.name, entry)
        if key not in primaries or candidate[:2] > primaries[key][:2]:
            primaries[key] = candidate

    for (os_name, arch), (_, _, entry) in primaries.items():
        platforms[f"{os_name}-{arch}"] = entry

    missing = [name for name in REQUIRED_PRIMARIES if name not in platforms]
    if missing:
        print(
            f"error: manifest would miss primary platforms: {', '.join(missing)}",
            file=sys.stderr,
        )
        return 1

    now = datetime.now(timezone.utc)
    pub_date = now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
    manifest = {
        "version": version,
        "notes": args.notes,
        "pub_date": pub_date,
        "platforms": {name: platforms[name] for name in sorted(platforms)},
    }
    Path(args.output).write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"wrote {args.output}: version {version}, platforms: {', '.join(sorted(platforms))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
