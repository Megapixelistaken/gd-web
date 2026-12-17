#!/usr/bin/env python3
"""Make geode/index.html from the Geode web port's page at a pinned commit.

Changes to the original page: the runtime, Geode and its mods load from that commit (so they always match
geode/image-template.bin.gz), gd_local.js and geode/geode_local.js load first so the game's own files come from the
player's stored copy, and image.bin is rebuilt in the browser instead of downloaded.

usage: geode_page.py COMMIT
"""
import os, re, sys, urllib.request

REPO = 'Ale7208/Geode-Webport'


def main(commit):
    src = urllib.request.urlopen(f'https://raw.githubusercontent.com/{REPO}/{commit}/index.html').read().decode()
    files = [f'https://cdn.jsdelivr.net/gh/{REPO}@{commit}/', f'https://raw.githack.com/{REPO}/{commit}/',
             f'https://raw.githubusercontent.com/{REPO}/{commit}/']

    def sub(pattern, repl, text, count=1):
        new, n = re.subn(pattern, repl, text, count=count)
        if n != count:
            raise SystemExit(f'page changed upstream, pattern not found: {pattern}')
        return new

    page = sub(r'const GD_FILES = \[[^\]]*\];', 'const GD_FILES = ' + repr(files).replace("'", '"') + ';', src)
    # the network is answered in the page (geode/netstack.js); ?server=<relay.py address> still overrides it
    page = sub(r'const GD_SERVER = \[[^\]]*\];', 'const GD_SERVER = ["net/"];', page)
    page = sub(r'(<head><meta charset="utf-8">)',
               r'\1<script src="../gd_local.js"></script><script src="netstack.js"></script><script src="geode_local.js"></script>', page)
    page = sub(r"M\.imageURL = loader\.resolveAsset\(new URL\(runtime\.image_url \|\| 'image\.bin', siteRoot\)\.href\);",
               'M.imageURL = await GDGeode.imageURL();', page)
    page = sub(r'(const splitResponse = await fetch\()', r'await GDGeode.ready();\n    \1', page)
    out = os.path.join(os.path.dirname(__file__), '..', 'geode', 'index.html')
    open(out, 'w').write(f'<!-- made by tools/geode_page.py from {REPO}@{commit} -->\n' + page)
    print('wrote', os.path.normpath(out))


if __name__ == '__main__':
    main(sys.argv[1])
