"""Packs the frames from render.py into one WebP sheet for each icon, in phone/assets/icons.

    uv run --with pillow scripts/phone-icons/pack.py FRAMES_DIR

A sheet has 8 columns and 6 rows and plays left to right, top to bottom. phone/app.css shows its first frame and
RookMotion.play steps through the rest.
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops

COLUMNS, ROWS, CELL = 8, 6, 160
OUT = Path(__file__).resolve().parents[2] / "phone" / "assets" / "icons"

for folder in sorted(p for p in Path(sys.argv[1]).iterdir() if p.is_dir()):
    frames = [Image.open(f).convert("RGBA") for f in sorted(folder.glob("*.png"))]
    if len(frames) != COLUMNS * ROWS:
        sys.exit(f"{folder.name} has {len(frames)} frames, not {COLUMNS * ROWS}.")
    sheet = Image.new("RGBA", (COLUMNS * CELL, ROWS * CELL))
    for i, frame in enumerate(frames):
        size = frame.width
        box = frame.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
        if min(box[0], box[1], size - box[2], size - box[3]) < 1:
            sys.exit(f"{folder.name} frame {i} touches the edge of its cell: {box}.")
        sheet.paste(frame.resize((CELL, CELL), Image.Resampling.LANCZOS), (i % COLUMNS * CELL, i // COLUMNS * CELL))
    drift = max(high for _, high in ImageChops.difference(frames[0], frames[-1]).resize((CELL, CELL)).getextrema())
    if drift > 40:
        sys.exit(f"{folder.name} does not end where it starts (a difference of {drift}).")
    OUT.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT / f"{folder.name}.webp", quality=84, alpha_quality=92, method=6)
    print(folder.name, (OUT / f"{folder.name}.webp").stat().st_size // 1024, "KiB")
