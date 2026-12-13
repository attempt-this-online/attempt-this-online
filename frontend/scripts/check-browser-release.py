#!/usr/bin/env python3
"""Inventory a candidate static export, or verify it against a reviewed release manifest."""

import argparse
import hashlib
import html
import json
from pathlib import Path, PurePosixPath
import stat
from urllib.parse import urlsplit


def load(path):
    def unique(pairs):
        data = {}
        for key, value in pairs:
            if key in data:
                raise ValueError(f"duplicate JSON key: {key}")
            data[key] = value
        return data

    return json.loads(path.read_text(), object_pairs_hook=unique)


def inventory(root):
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError(f"export root must be a real directory: {root}")
    result = {}
    pending = [root]
    while pending:
        for path in pending.pop().iterdir():
            name = path.relative_to(root).as_posix()
            mode = path.lstat().st_mode
            if stat.S_ISDIR(mode):
                pending.append(path)
            elif stat.S_ISREG(mode):
                with path.open("rb") as stream:
                    result[name] = hashlib.file_digest(stream, "sha256").hexdigest()
            else:
                raise ValueError(f"refusing symlink or special file: {name}")
    return dict(sorted(result.items()))


def link(url, files):
    if not isinstance(url, str) or not url or any(c.isspace() or ord(c) < 32 for c in url):
        raise ValueError(f"invalid release link: {url!r}")
    parsed = urlsplit(url)
    if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password:
        return html.escape(url, quote=True)
    path = PurePosixPath(url)
    if parsed.scheme or parsed.netloc or path.is_absolute() or path.as_posix() != url or url not in files:
        raise ValueError(f"release link is neither HTTPS nor an inventoried asset: {url}")
    if ".." in path.parts or any(char in url for char in "\\%?#:"):
        raise ValueError(f"invalid relative release link: {url}")
    return "../" + html.escape(url, quote=True)


def review_links(entry, files):
    if not isinstance(entry, dict) or set(entry) != {"source", "notices"}:
        raise ValueError("each review must supply source and notices")
    anchors = []
    for key in ("source", "notices"):
        links = entry[key]
        if not isinstance(links, list) or not links:
            raise ValueError(f"at least one {key} link is required")
        anchors.extend(f'<a href="{link(url, files)}">{key} {i}</a>' for i, url in enumerate(links, 1))
    return ", ".join(anchors)


def render_index(review, files):
    rows = [f'<li>ATO app: {review_links(review["app"], files)}</li>']
    rows.extend(f'<li>{html.escape(language)}: {review_links(entry, files)}</li>'
                for language, entry in sorted(review["languages"].items()))
    return ('<!doctype html>\n<html lang="en"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>Licenses &amp; Source — Attempt This Online</title>\n'
            '<h1>Licenses &amp; Source</h1>\n<p><a href="../">Back to ATO</a></p>\n<ul>\n'
            + "\n".join(rows) + '\n</ul></html>\n')


# These paths or IDs still have an explicit private-only or rights hold.
# Retire entries in a reviewed change when the exact underlying hold is closed.
PRIVATE_PREFIXES = tuple(f'wasm/assets/{name}/' for name in (
    'legacymes', 'husk-private', 'j-uby-private', 'scala3-js', 'unkernel', 'unkernel-gcc', 'dyalog-private',
    'chapel-private',
))
HELD_IDS = frozenset({
    'backhand', 'flip', 'minigolf', 'funky2', 'husk', 'j_uby', 'k_ktye',
    'charcoal', 'jelly', 'thunno2', 'vyxal', 'dyalog_apl', 'chapel',
})


def verify(root, registry, coverage, review):
    actual = inventory(root)
    private = sorted(path for path in actual if path.startswith(PRIVATE_PREFIXES)
                     or f'{path}/' in PRIVATE_PREFIXES
                     or PurePosixPath(path).name == 'PRIVATE-NO-REDISTRIBUTION.md')
    held = sorted(registry.keys() & HELD_IDS)
    if private or held:
        raise ValueError(f'private runtime files or held IDs cannot be released: files={private[:10]}, IDs={held}')
    allowed = review["files"]
    if not isinstance(allowed, dict):
        raise ValueError("files must be a path-to-SHA-256 object")
    unexpected = actual.keys() - allowed.keys()
    missing = allowed.keys() - actual.keys()
    changed = {path for path in actual.keys() & allowed.keys() if actual[path] != allowed[path]}
    if unexpected or missing or changed:
        summary = "; ".join(f"{kind}={sorted(paths)[:10]} ({len(paths)})" for kind, paths in
                            (("unexpected", unexpected), ("missing", missing), ("changed", changed)) if paths)
        raise ValueError(f"export does not match the reviewed inventory: {summary}")
    if not registry or registry.keys() != review["languages"].keys():
        raise ValueError("reviewed languages must exactly match the build registry")
    unknown = registry.keys() - set(coverage["fixtureVerified"])
    if unknown:
        raise ValueError(f"not in the verified catalog checkpoint: {sorted(unknown)}")
    for language, runtime in registry.items():
        if f'wasm/{runtime["worker"]}.js' not in actual:
            raise ValueError(f"missing inventoried worker for {language}")
    expected = render_index(review, actual)
    if "licenses/index.html" not in actual or (root / "licenses/index.html").read_bytes() != expected.encode():
        raise ValueError("licenses/index.html must match the reviewed source and notices")
    return len(registry), len(actual)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("inventory", "index", "verify"))
    parser.add_argument("export", type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--registry", type=Path)
    parser.add_argument("--coverage", type=Path, default=Path(__file__).resolve().parents[2] / "docs/browser-runtime-coverage.json")
    args = parser.parse_args()
    try:
        if args.action == "inventory":
            print(json.dumps(inventory(args.export), indent=2))
        elif args.action == "index" and args.review:
            print(render_index(load(args.review), inventory(args.export)), end="")
        elif args.action == "verify" and args.review and args.registry:
            languages, paths = verify(args.export, load(args.registry), load(args.coverage), load(args.review))
            print(f"Verified exact inventory: {languages} reviewed runtime IDs, {paths} files")
        else:
            parser.error("index needs --review; verify also needs --registry")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(1, f"release check failed: {exc}\n")


if __name__ == "__main__":
    main()
