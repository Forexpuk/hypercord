#!/usr/bin/env python3
"""Publish exact accepted release assets; stable files are never overwritten."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from candidate_evidence import DIGEST, REPO, SHA, Invalid, object_json, require
from release_bundle import MANIFEST, file_identity, verify

VERSION = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
CHANNELS = {
    "android-latest": ("HyperCord Android (latest)", "HyperCord-android.apk"),
    "windows-latest": ("HyperCord Windows (WebView2, latest)", "HyperCord-win-x64.exe"),
    "linux-latest": ("HyperCord Linux (Rust / Tauri v2, latest)", "HyperCord-linux-x86_64.tar.gz"),
}


def channel_files(alias):
    filename = CHANNELS[alias][1]
    files = (filename, filename + ".sha256")
    if alias == "windows-latest":
        files += ("HyperCord-windows-notices.zip", "HyperCord-windows-notices.zip.sha256")
    return files


def version(tag):
    match = VERSION.fullmatch(tag)
    require(match is not None, "Invalid stable release version")
    return tuple(int(part) for part in match.groups())


def execute(args, *, cwd=None, data=None, timeout=120):
    result = subprocess.run(args, cwd=cwd, input=data, capture_output=True,
                            timeout=timeout, check=False)
    require(result.returncode == 0, f"Publication command failed: {args[0]} {args[1]}")
    return result.stdout


class GitRefs:
    def __init__(self, directory):
        self.directory = directory

    def git(self, *args):
        return execute(["git", *args], cwd=self.directory).decode().strip()

    def refs(self, names):
        output = self.git("ls-remote", "--refs", "origin", *names)
        result = {}
        for line in output.splitlines():
            oid, ref = line.split("\t")
            require(SHA.fullmatch(oid) and ref in names and ref not in result,
                    "Unexpected remote ref response")
            result[ref] = oid
        return result

    def commit(self, oid):
        value = self.git("rev-parse", "--verify", oid + "^{commit}")
        require(SHA.fullmatch(value), "Cannot resolve release ref to a commit")
        return value

    def preflight(self, candidate, *, rolling=True):
        target = candidate["source_sha"]
        tag = candidate["release_tag"]
        target_version = version(tag)
        stable = "refs/tags/" + tag
        channel_refs = ["refs/tags/" + alias for alias in CHANNELS]
        names = [stable, "refs/heads/main", *(channel_refs if rolling else [])]
        refs = self.refs(names)
        require(stable in refs and "refs/heads/main" in refs
                and self.commit(refs[stable]) == target, "Stable Git tag changed")
        # ls-remote identifies a snapshot but does not transfer its objects.
        # Fetch main before checking that exact observed commit; if the ref
        # was replaced and the observed object is unavailable, fail closed.
        self.git("fetch", "--no-tags", "--no-recurse-submodules", "origin", "refs/heads/main")
        self.git("merge-base", "--is-ancestor", target, refs["refs/heads/main"])
        require("v" + self.git("show", target + ":VERSION") == tag,
                "Version at candidate commit differs")
        for ref in channel_refs if rolling else []:
            if ref not in refs:
                continue
            current = self.commit(refs[ref])
            current_version = version("v" + self.git("show", current + ":VERSION"))
            require(current_version < target_version or
                    (current_version == target_version and current == target),
                    "Rolling Git tag is newer or conflicts with candidate")
            self.git("merge-base", "--is-ancestor", current, target)
        return refs

    def move_channels(self, candidate, refs):
        target = candidate["source_sha"]
        fresh = self.preflight(candidate)
        # Main may advance while a historical accepted candidate is published.
        # The stable tag and all alias refs, however, must match the preflight.
        require({k: v for k, v in fresh.items() if k != "refs/heads/main"} ==
                {k: v for k, v in refs.items() if k != "refs/heads/main"},
                "Release refs changed during publication")
        names = ["refs/tags/" + alias for alias in CHANNELS]
        self.git("push", "--atomic", *[f"--force-with-lease={ref}:{refs.get(ref, '')}" for ref in names],
                 "origin", *[f"{target}:{ref}" for ref in names])
        require(self.refs(names) == {ref: target for ref in names}, "Rolling Git ref readback mismatch")


class GitHubReleases:
    def api(self, path, *, method="GET", body=None):
        args = ["gh", "api", "--hostname", "github.com", "-H",
                "X-GitHub-Api-Version: 2022-11-28", "--method", method, f"repos/{REPO}/{path}"]
        data = None
        if body is not None:
            args += ["--input", "-"]
            data = json.dumps(body).encode()
        raw = execute(args, data=data)
        if method == "DELETE":
            require(not raw.strip(), "Unexpected asset deletion response")
            return None
        return json.loads(raw)

    def pages(self, path):
        output = []
        for page in range(1, 101):
            values = self.api(f"{path}?per_page=100&page={page}")
            require(isinstance(values, list) and len(values) <= 100, "Invalid release API page")
            output.extend(values)
            if len(values) < 100:
                return output
        raise Invalid("Release API pagination limit reached")

    def releases(self):
        return self.pages("releases")

    def release(self, release_id):
        return self.api(f"releases/{release_id}")

    def latest(self):
        return self.api("releases/latest")

    def assets(self, release_id):
        return self.pages(f"releases/{release_id}/assets")

    def delete_asset(self, asset_id):
        require(type(asset_id) is int and asset_id > 0, "Invalid release asset identity")
        self.api(f"releases/assets/{asset_id}", method="DELETE")

    def upload(self, tag, path, *, replace=False):
        args = ["gh", "release", "upload", tag, str(path), "--repo", REPO]
        if replace:
            args.append("--clobber")
        execute(args, timeout=900)

    def update(self, release_id, values):
        return self.api(f"releases/{release_id}", method="PATCH", body=values)

    def create(self, values):
        return self.api("releases", method="POST", body=values)


def releases_by_tag(items, candidate):
    target_version = version(candidate["release_tag"])
    result = {}
    for item in items:
        tag = item["tag_name"]
        if VERSION.fullmatch(tag) and item["draft"] is False and item["prerelease"] is False:
            require(version(tag) <= target_version, "A newer stable release is already published")
        if tag in (candidate["release_tag"], *CHANNELS):
            require(tag not in result and type(item["id"]) is int and item["id"] > 0,
                    "Ambiguous release identity")
            result[tag] = item
    require(candidate["release_tag"] in result, "Reserved Release Please draft is missing")
    return result


def assets_by_name(items, expected, *, rolling=False, complete=False, allow_starter=False):
    found = {}
    for item in items:
        name = item["name"]
        require(name in expected and name not in found, "Unexpected or duplicate release asset")
        if item["state"] == "starter":
            require(allow_starter and not complete and type(item.get("id")) is int
                    and item["id"] > 0 and type(item.get("size")) is int and item["size"] == 0
                    and item.get("digest") in (None, ""), "Unexpected or incomplete release asset")
            found[name] = item
            continue
        require(item["state"] == "uploaded"
                and isinstance(item["digest"], str) and DIGEST.fullmatch(item["digest"])
                and type(item["size"]) is int and item["size"] > 0,
                "Unexpected or incomplete release asset")
        found[name] = item
        if not rolling or complete:
            require(item["digest"] == expected[name]["sha256"]
                    and item["size"] == expected[name]["size"], "Existing release asset content conflicts")
    if complete:
        require(set(found) == set(expected), "Published release asset set is incomplete")
    return found


def matching(item, identity):
    return item is not None and item["digest"] == identity["sha256"] and item["size"] == identity["size"]


def stable_title(tag):
    return "HyperCord " + tag


def stable_state(api, release_id, tag, notes, expected):
    item = api.release(release_id)
    require(item["id"] == release_id and item["tag_name"] == tag
            and item["prerelease"] is False
            and (item["body"] or "").rstrip("\n") == notes.rstrip("\n"),
            "Reserved release or reviewed release notes changed")
    if item["draft"]:
        require(item["immutable"] is False, "Reserved draft is immutable")
    else:
        require(item["name"] == stable_title(tag), "Published release metadata differs")
    assets = assets_by_name(api.assets(release_id), expected, complete=not item["draft"],
                            allow_starter=item["draft"] is True)
    return item, assets


def remove_starters(api, release_id, tag, expected, assets, *, rolling=False, notes=None):
    """Recover only known empty failed uploads, never a completed stable asset.

    The publication workflow serializes publishers. Recheck release and asset
    identity immediately before deletion; concurrent external mutation is not
    supported by the GitHub asset API's unconditional DELETE operation.
    """
    for name, starter in assets.items():
        if starter["state"] != "starter":
            continue
        if rolling:
            item = api.release(release_id)
            require(item["id"] == release_id and item["tag_name"] == tag
                    and item["immutable"] is False and item["prerelease"] is False,
                    "Rolling release identity changed")
            fresh = assets_by_name(api.assets(release_id), expected, rolling=True, allow_starter=True)
        else:
            item, fresh = stable_state(api, release_id, tag, notes, expected)
            require(item["draft"] is True, "Reserved draft was published externally")
        require(fresh.get(name) == starter, "Failed upload placeholder changed; retry publication")
        require(sum(asset.get("id") == starter["id"] for asset in fresh.values()) == 1,
                "Ambiguous failed upload identity")
        api.delete_asset(starter["id"])
    return assets_by_name(api.assets(release_id), expected, rolling=rolling)


def publish(api, refs, directory, evidence):
    candidate = evidence["candidate"]
    manifest = verify(directory, candidate, evidence["client_artifacts_digest"])
    tag = candidate["release_tag"]
    notes = (directory / "RELEASE_NOTES.md").read_text()
    expected = {name: identity for name, identity in manifest["files"].items()
                if name != "RELEASE_NOTES.md"}
    expected[MANIFEST] = file_identity(directory / MANIFEST)
    snapshot = refs.preflight(candidate)
    releases = releases_by_tag(api.releases(), candidate)
    stable_id = releases[tag]["id"]
    stable, assets = stable_state(api, stable_id, tag, notes, expected)
    # Check the rolling release destinations before mutating stable state.
    for alias, (_, filename) in CHANNELS.items():
        item = releases.get(alias)
        if item is not None:
            require(item["immutable"] is False and item["prerelease"] is False,
                    "Rolling release is immutable or incompatible")
            assets_by_name(api.assets(item["id"]), {name: expected[name] for name in
                           channel_files(alias)}, rolling=True, allow_starter=True)
    if stable["draft"]:
        assets = remove_starters(api, stable_id, tag, expected, assets, notes=notes)
        for name in sorted(set(expected) - set(assets)):
            # No --clobber on the reserved version. A conflicting retry fails.
            api.upload(tag, directory / name)
        stable, assets = stable_state(api, stable_id, tag, notes, expected)
        require(stable["draft"], "Reserved draft was published externally")
        assets_by_name(api.assets(stable_id), expected, complete=True)
        require(releases_by_tag(api.releases(), candidate)[tag]["id"] == stable_id,
                "Reserved release identity changed")
        refs.preflight(candidate)
        api.update(stable_id, {"name": stable_title(tag), "body": notes, "draft": False,
                               "prerelease": False, "make_latest": "true"})
    stable, _ = stable_state(api, stable_id, tag, notes, expected)
    require(stable["draft"] is False and api.latest()["id"] == stable_id,
            "Stable release publication or latest status not confirmed")
    # Move only the known rolling tags using an atomic, exact-OID Git push.
    refs.move_channels(candidate, snapshot)
    for alias, (title, filename) in CHANNELS.items():
        allowed = {name: expected[name] for name in channel_files(alias)}
        body = f"Rolling alias for {tag}. Verify {filename}.sha256 before use."
        if alias == "windows-latest":
            body += " Third-party notices: HyperCord-windows-notices.zip (verify its checksum)."
        current = releases_by_tag(api.releases(), candidate).get(alias)
        if current is None:
            current = api.create({"tag_name": alias, "target_commitish": candidate["source_sha"],
                                  "name": title, "body": body, "draft": True,
                                  "prerelease": False, "make_latest": "false"})
        release_id = current["id"]
        require(current["tag_name"] == alias and current["immutable"] is False
                and current["prerelease"] is False, "Rolling release identity changed")
        present = assets_by_name(api.assets(release_id), allowed, rolling=True, allow_starter=True)
        present = remove_starters(api, release_id, alias, allowed, present, rolling=True)
        for name, identity in allowed.items():
            if not matching(present.get(name), identity):
                api.upload(alias, directory / name, replace=name in present)
        assets_by_name(api.assets(release_id), allowed, rolling=True, complete=True)
        if current["draft"] or current["name"] != title or current["body"] != body:
            api.update(release_id, {"name": title, "body": body, "draft": False,
                                    "prerelease": False, "make_latest": "false"})
        observed = api.release(release_id)
        require(observed["tag_name"] == alias and observed["draft"] is False
                and observed["name"] == title and observed["body"] == body,
                "Rolling release publication not confirmed")
        assets_by_name(api.assets(release_id), allowed, rolling=True, complete=True)
    require(api.latest()["id"] == stable_id, "Rolling release changed the stable latest release")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args()
    require(os.environ["GITHUB_REPOSITORY"] == REPO
            and os.environ["GITHUB_REF"] == "refs/heads/main", "Publication requires canonical main")
    evidence = object_json(args.evidence.read_bytes())["publication"]
    refs = GitRefs(Path.cwd())
    require(refs.git("remote", "get-url", "origin") in
            (f"https://github.com/{REPO}", f"https://github.com/{REPO}.git"),
            "Unexpected publication Git remote")
    if args.preflight:
        refs.preflight(evidence["candidate"], rolling=False)
        return
    require(bool(os.environ.get("GH_TOKEN")), "Missing scoped publication credential")
    execute(["gh", "auth", "setup-git", "--hostname", "github.com"])
    publish(GitHubReleases(), refs, args.directory, evidence)
    print("Verified stable and rolling release publication")


if __name__ == "__main__":
    try:
        main()
    except (Invalid, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Release publication refused: {exc if isinstance(exc, Invalid) else type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
