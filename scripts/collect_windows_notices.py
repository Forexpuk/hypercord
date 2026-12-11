"""Collect notices for the actual Windows publish inputs, without inferring licence grants."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

NOTICE = re.compile(r"^(licen[cs]e|copying|unlicense|notice|copyright|authors|patents|third[-_]?party(?:[-_]?notices)?|eula|redist)(?:$|[._-])", re.I)
REQUIRED_PACKS = {
    "microsoft.netcore.app.runtime.win-x64",
    "microsoft.windowsdesktop.app.runtime.win-x64",
    "microsoft.netcore.app.host.win-x64",
}
PACK_NAME = re.compile(r"^microsoft\\.[a-z0-9.]+\\.(?:runtime|host)\\.win-x64$")
SDK = "Microsoft.Web.WebView2"
INVENTORY = "WINDOWS_LICENSE_INVENTORY.json"


def safe_notice(root, path):
    if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root) or ".." in path.relative_to(root).parts:
        raise ValueError(f"unsafe or missing notice: {path}")
    data = path.read_bytes()
    if not data.strip():
        raise ValueError(f"empty notice: {path}")
    return data


def package_notices(root):
    root = root.resolve(strict=True)
    candidates = set()
    declarations = []
    for path in root.glob("*.nuspec"):
        document = ET.fromstring(safe_notice(root, path))
        for node in document.iter():
            if node.tag.rsplit("}", 1)[-1] in ("license", "licenseUrl"):
                value = (node.text or "").strip()
                if value:
                    declarations.append({"type": node.get("type") or "url", "value": value})
                    if node.get("type") == "file":
                        candidates.add(root / value)
    for path in root.rglob("*"):
        if not path.is_dir() and (NOTICE.match(path.name) or
                any(p.lower() in ("licenses", "licences") for p in path.relative_to(root).parts[:-1])):
            candidates.add(path)
    files = {}
    for path in sorted(candidates):
        data = safe_notice(root, path)
        files[path.relative_to(root).as_posix()] = data
    return sorted(declarations, key=lambda x: (x["type"], x["value"])), files


def resolve_sdk(assets, lock):
    targets = [v for k, v in assets["targets"].items() if k.endswith("/win-x64")]
    if len(targets) != 1:
        raise ValueError("expected exactly one win-x64 restore target")
    matches = [k for k in targets[0] if k.split("/")[0].lower() == SDK.lower()]
    if len(matches) != 1:
        raise ValueError("expected exactly one WebView2 package")
    key = matches[0]
    name, version = key.split("/")
    locked = [v[SDK] for k, v in lock["dependencies"].items() if k.endswith("/win-x64")]
    if len(locked) != 1 or locked[0]["resolved"] != version:
        raise ValueError("WebView2 resolved version differs from lock")
    library = assets["libraries"][key]
    expected = locked[0]["contentHash"].removeprefix("sha512-")
    if library["sha512"].removeprefix("sha512-") != expected:
        raise ValueError("WebView2 restore checksum differs from lock")
    relative = Path(library["path"])
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("unsafe NuGet package path")
    for folder in assets["packageFolders"]:
        directory = Path(folder) / relative
        if directory.is_dir():
            archive = directory / f"{name.lower()}.{version}.nupkg"
            # Signed NuGet packages have a content hash distinct from the raw ZIP hash.
            # Locked restore validates the former; cache metadata must agree with it.
            metadata = json.loads((directory / ".nupkg.metadata").read_text(encoding="utf-8-sig"))
            if metadata["contentHash"] != expected:
                raise ValueError("WebView2 cache content hash differs from lock")
            actual = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
            cached = archive.with_suffix(".nupkg.sha512").read_text(encoding="utf-8-sig").strip()
            if actual != cached:
                raise ValueError("WebView2 raw archive checksum differs from cache hash")
            return name, version, directory, expected
    raise ValueError("resolved WebView2 package not found")


def collect(assets, lock, runtime_dirs):
    name, version, sdk_dir, checksum = resolve_sdk(assets, lock)
    inputs = [(name, version, sdk_dir, checksum)]
    found = {}
    for raw in runtime_dirs:
        if not raw.strip():
            continue
        path = Path(raw.strip()).resolve(strict=True)
        if not path.is_dir():
            raise ValueError(f"runtime pack is not a directory: {path}")
        name, version = path.parent.name.lower(), path.name
        if not PACK_NAME.fullmatch(name) or not re.fullmatch(r"\d+\.\d+\.\d+(?:[-.][A-Za-z0-9.-]+)?", version):
            raise ValueError(f"unexpected Windows runtime pack: {name}/{version}")
        if name in found and found[name] != path:
            raise ValueError(f"conflicting runtime pack: {name}")
        found[name] = path
    if not REQUIRED_PACKS.issubset(found):
        raise ValueError(f"missing required runtime packs: {sorted(REQUIRED_PACKS - set(found))}")
    inputs.extend((name, path.name, path, None) for name, path in found.items())
    records, contents = [], {}
    for name, version, directory, checksum in sorted(inputs):
        declarations, files = package_notices(directory)
        notices = []
        for relative, data in sorted(files.items()):
            member = f"notices/{name}/{version}/{relative}"
            contents[member] = data
            notices.append({"path": member, "sha256": hashlib.sha256(data).hexdigest()})
        records.append({"package": name, "version": version, "locked_nuget_content_hash": checksum,
                        "declarations": declarations, "notices": notices,
                        "missing_notice": not bool(notices), "review_required": True})
    report = {"status": "publish_candidates_not_legal_clearance", "runtime": "win-x64", "packages": records}
    contents[INVENTORY] = (json.dumps(report, indent=2, sort_keys=True) + "\n").encode()
    return report, contents


def write_bundle(path, contents):
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in sorted(contents.items()):
            info = zipfile.ZipInfo(name)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data)
    with zipfile.ZipFile(path) as archive:
        if archive.namelist() != sorted(contents) or any(archive.read(k) != v for k, v in contents.items()):
            raise ValueError("notice bundle verification failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--runtime-inputs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report, contents = collect(json.loads(args.assets.read_text(encoding="utf-8-sig")),
                               json.loads(args.lock.read_text(encoding="utf-8-sig")),
                               args.runtime_inputs.read_text(encoding="utf-8-sig").splitlines())
    write_bundle(args.out, contents)
    print(f"Recorded {len(report['packages'])} Windows publish package candidates")


if __name__ == "__main__":
    main()
