#!/usr/bin/env python3
"""Pack MicroBridge bidsys/BIDTBL00.SAY..BIDTBL48.SAY and alert.SAY for web use."""
import json
import re
from pathlib import Path

SRC_DIR = Path("/Users/admin/code/MicroBridge_SourceCode/bidsys")
OUT_DIR = Path("/Users/admin/Documents/GitHub/bridge/microbridge/assets")
PAGE_SIZE = 40960
NUM_PAGES = 49


def pack_bidtbl():
    out = bytearray()
    for i in range(NUM_PAGES):
        p = SRC_DIR / f"BIDTBL{i:02d}.SAY"
        data = p.read_bytes()
        if len(data) > PAGE_SIZE:
            raise ValueError(f"{p.name} exceeds {PAGE_SIZE} bytes ({len(data)})")
        out.extend(data)
        if len(data) < PAGE_SIZE:
            out.extend(b"\x00" * (PAGE_SIZE - len(data)))
    dest = OUT_DIR / "bidtbl.say.bin"
    dest.write_bytes(out)
    print(f"Wrote {dest} ({len(out)} bytes, {NUM_PAGES} pages x {PAGE_SIZE} bytes)")


def pack_alerts():
    raw = (SRC_DIR / "alert.SAY").read_bytes().decode("cp932", errors="replace")
    alerts: dict[str, list[str]] = {}
    for line in raw.splitlines():
        s = line.strip()
        m = re.match(r"^'(\d{2,3})\s+(\d+)\s*(.*)$", s)
        if not m:
            continue
        code = str(int(m.group(1)))
        text = m.group(3).strip()
        if not text or (code == "49" and text == "0"):
            continue
        alerts.setdefault(code, []).append(text)
    merged = {k: " ".join(v) for k, v in alerts.items()}
    dest = OUT_DIR / "alert.json"
    dest.write_text(json.dumps(merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {dest} ({len(merged)} alert entries)")


if __name__ == "__main__":
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    pack_bidtbl()
    pack_alerts()
