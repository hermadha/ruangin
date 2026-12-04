#!/usr/bin/env python3
"""Membuat build/icon.png (512x512): kotak gradien dengan empat tile aplikasi. Tanpa dependensi luar."""
import math, struct, zlib, os

N = 512

def sd_round_rect(px, py, cx, cy, hw, hh, r):
    qx = abs(px - cx) - (hw - r)
    qy = abs(py - cy) - (hh - r)
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r

def clamp(v): return max(0.0, min(1.0, v))

tiles = [(176, 176, (255, 255, 255, 0.96)), (336, 176, (255, 255, 255, 0.70)),
         (176, 336, (255, 255, 255, 0.70)), (336, 336, (255, 255, 255, 0.96))]

rows = []
for y in range(N):
    row = bytearray([0])
    for x in range(N):
        px, py = x + 0.5, y + 0.5
        a_bg = clamp(0.5 - sd_round_rect(px, py, 256, 256, 256, 256, 112))
        t = (x + y) / (2 * N)
        r, g, b = (109 + (42 - 109) * t, 93 + (183 - 93) * t, 252 + (202 - 252) * t)
        for cx, cy, (tr, tg, tb, ta) in tiles:
            a = clamp(0.5 - sd_round_rect(px, py, cx, cy, 62, 62, 26)) * ta
            r, g, b = r * (1 - a) + tr * a, g * (1 - a) + tg * a, b * (1 - a) + tb * a
        row += bytes((int(r), int(g), int(b), int(a_bg * 255)))
    rows.append(bytes(row))

raw = b''.join(rows)
def chunk(tag, data):
    c = struct.pack('>I', len(data)) + tag + data
    return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', N, N, 8, 6, 0, 0, 0)) \
    + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'icon.png')
open(out, 'wb').write(png)
print('ditulis', out, len(png), 'byte')
