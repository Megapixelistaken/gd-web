#!/usr/bin/env python3
"""Split a Geode web port image.bin into what the site may host and what comes from the player's own game.

image.bin is the runtime's guest memory: every program file loaded at a 1 MiB-aligned offset. The ones that ship
with Geometry Dash on Steam (GeometryDash.exe, libcocos2d.dll, fmod.dll, ...) must come from the player's copy, so
this writes:
  out/image-template.bin   image.bin with those modules zeroed (Geode, its mods and the MS runtime stay)
  out/image-steam.json     per module: offset, Steam file name, its SHA-256, guest base, and a patch of the bytes
                           that still differ after the browser maps and relocates the player's file
and checks that template + player's files + patch rebuilds image.bin byte for byte.

usage: geode_pack.py IMAGE.BIN "STEAM GD FOLDER" OUT_DIR
"""
import re, base64, glob, hashlib, json, os, struct, sys

GUEST = 0x10000000          # module at image offset i is loaded at GUEST + i
NOT_STEAM = {'geode.dll'}   # in the Steam folder only when Geode is installed there; the site hosts its own


def headers(b, at=0):
    e = struct.unpack_from('<I', b, at + 0x3c)[0]
    c = at + e + 4
    nsec, optsz = struct.unpack_from('<H', b, c + 2)[0], struct.unpack_from('<H', b, c + 16)[0]
    opt = c + 20
    base = struct.unpack_from('<Q', b, opt + 24)[0]
    size_img, size_hdr = struct.unpack_from('<II', b, opt + 56)
    secs = []
    for k in range(nsec):
        s = opt + optsz + 40 * k
        secs.append(struct.unpack_from('<IIII', b, s + 8))          # vsize, va, rawsize, rawptr
    exp = struct.unpack_from('<I', b, opt + 112)[0]
    rel = struct.unpack_from('<II', b, opt + 112 + 8 * 5)
    return base, size_img, size_hdr, secs, exp, rel


def map_pe(raw, new_base):
    """Same as mapPE() in gd_local.js: sections at their RVAs, base relocations applied."""
    base, size_img, size_hdr, secs, _, (rva, rsz) = headers(raw)
    img = bytearray(size_img)
    img[:size_hdr] = raw[:size_hdr]
    for vs, va, rs, ra in secs:
        n = min(rs, vs) if vs else rs
        img[va:va + n] = raw[ra:ra + n]
    delta = (new_base - base) & 0xffffffffffffffff
    o = rva
    while o < rva + rsz:
        page, bs = struct.unpack_from('<II', img, o)
        if not bs:
            break
        for j in range((bs - 8) // 2):
            e = struct.unpack_from('<H', img, o + 8 + 2 * j)[0]
            t, at = e >> 12, page + (e & 0xfff)
            if t == 10:
                struct.pack_into('<Q', img, at, (struct.unpack_from('<Q', img, at)[0] + delta) & 0xffffffffffffffff)
            elif t == 3:
                struct.pack_into('<I', img, at, (struct.unpack_from('<I', img, at)[0] + delta) & 0xffffffff)
        o += bs
    return img


def module_name(img, at):
    exp = headers(img, at)[4]
    if not exp:
        return None
    nrva = struct.unpack_from('<I', img, at + exp + 12)[0]
    return img[at + nrva:at + nrva + 128].split(b'\0')[0].decode()


def main(image_path, steam, out):
    img = bytearray(open(image_path, 'rb').read())
    steam_files = {os.path.basename(p).lower(): p for p in glob.glob(os.path.join(steam, '*'))
                   if p.lower().endswith(('.exe', '.dll'))}
    template = bytearray(img)
    modules = []
    for at in range(0, len(img), 0x100000):
        if img[at:at + 2] != b'MZ':
            continue
        name = 'GeometryDash.exe' if at == 0 else module_name(img, at)
        src = steam_files.get((name or '').lower())
        if not src or name.lower() in NOT_STEAM:
            continue
        raw = open(src, 'rb').read()
        mapped = map_pe(raw, GUEST + at)
        have = img[at:at + len(mapped)]
        runs, k = [], 0
        while k < len(mapped):
            if have[k] != mapped[k]:
                s = k
                while k < len(mapped) and (have[k] != mapped[k] or (k + 1 < len(mapped) and have[k + 1] != mapped[k + 1] and k - s < 64)):
                    k += 1
                runs.append([s, base64.b64encode(bytes(have[s:k])).decode()])
            k += 1
        template[at:at + len(mapped)] = bytes(len(mapped))
        modules.append({'offset': at, 'file': os.path.basename(src), 'size': len(raw),
                        'sha256': hashlib.sha256(raw).hexdigest(), 'base': GUEST + at,
                        'mapped': len(mapped), 'patch': runs})
        print(f'{hex(at):>10} {os.path.basename(src):24} patch runs={len(runs):6} bytes={sum(len(base64.b64decode(r[1])) for r in runs)}')
    # rebuild and compare
    check = bytearray(template)
    for m in modules:
        raw = open(steam_files[m['file'].lower()], 'rb').read()
        mapped = map_pe(raw, m['base'])
        for s, b in m['patch']:
            b = base64.b64decode(b)
            mapped[s:s + len(b)] = b
        check[m['offset']:m['offset'] + len(mapped)] = mapped
    assert check == img, 'rebuild does not match image.bin'
    os.makedirs(out, exist_ok=True)
    open(os.path.join(out, 'image-template.bin'), 'wb').write(template)
    # Geode's curl trusts only the CA bundle compiled into Geode.dll (CURLOPT_CAINFO_BLOB). Geode mode answers TLS in the
    # page with its own CA (geode/netstack.js), so the page writes that CA's PEM over the bundle's first certificate.
    marks = [m.start() for m in re.finditer(rb'-----BEGIN CERTIFICATE-----', template)]
    biggest = max(set(m >> 20 for m in marks), key=lambda mb: sum(1 for m in marks if m >> 20 == mb))
    first = min(m for m in marks if m >> 20 == biggest)
    end = template.index(b'-----END CERTIFICATE-----', first) + len(b'-----END CERTIFICATE-----')
    ca_slot = [first, end - first]
    print('CA bundle slot at', hex(first), 'length', end - first)
    json.dump({'size': len(img), 'sha256': hashlib.sha256(img).hexdigest(), 'ca_slot': ca_slot, 'modules': modules},
              open(os.path.join(out, 'image-steam.json'), 'w'), separators=(',', ':'))
    print('rebuild matches image.bin;', len(modules), 'modules come from the player')


if __name__ == '__main__':
    main(*sys.argv[1:4])
