from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
STORE_DIR = ROOT / "store"
STORE_DIR.mkdir(parents=True, exist_ok=True)


def make_icon() -> Image.Image:
    size = 1200
    img = Image.new("RGB", (size, size), (15, 23, 42))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([90, 90, 1110, 1110], radius=220, fill=(16, 185, 129))
    draw.rounded_rectangle([140, 140, 1060, 1060], radius=180, fill=(15, 23, 42))

    # Three stacked tier bars
    bars = [
        (260, 340, 940, 440, (16, 185, 129)),
        (260, 520, 780, 620, (52, 211, 153)),
        (260, 700, 620, 800, (167, 243, 208)),
    ]
    for x1, y1, x2, y2, col in bars:
        draw.rounded_rectangle([x1, y1, x2, y2], radius=24, fill=col)
    return img


def make_screenshot() -> Image.Image:
    w, h = 1600, 900
    img = Image.new("RGB", (w, h), (15, 23, 42))
    draw = ImageDraw.Draw(img)
    try:
        font_xl = ImageFont.truetype("segoeui.ttf", 54)
        font_lg = ImageFont.truetype("segoeui.ttf", 32)
        font_md = ImageFont.truetype("segoeui.ttf", 22)
    except OSError:
        font_xl = font_lg = font_md = ImageFont.load_default()

    draw.text((80, 80), "TierFlat — Flat-Rate Native Shopify B2B", fill=(248, 250, 252), font=font_xl)
    draw.text((80, 156), "$49/mo Growth  |  $99/mo Pro  •  Zero Theme Edits  •  Zero Variant Bloat", fill=(16, 185, 129), font=font_lg)

    cards = [
        ("1. Customer-Tag Tiers", "Silver (20% off, MOQ 6)\nGold (30% off, MOQ 12)\nRetail shoppers untouched"),
        ("2. Native Shopify Functions", "Discount + MOQ validation\nZero Liquid injection\nClean 1-click uninstall"),
        ("3. Net-15 / Net-30 Invoices", "VAT/Tax-ID ready PDFs\nDue-date status tracking\nFlat rate at any order volume"),
    ]
    cx = 80
    for title, body in cards:
        draw.rounded_rectangle([cx, 250, cx + 455, 530], radius=18, fill=(30, 41, 59), outline=(51, 65, 85), width=2)
        draw.text((cx + 28, 280), title, fill=(16, 185, 129), font=font_lg)
        draw.text((cx + 28, 345), body, fill=(226, 232, 240), font=font_md)
        cx += 490

    draw.rounded_rectangle([80, 580, 1520, 810], radius=18, fill=(30, 41, 59), outline=(16, 185, 129), width=2)
    draw.text((115, 615), "Stop Paying a Tax on Your Retail Orders", fill=(248, 250, 252), font=font_lg)
    draw.text((115, 675), "Volume-based wholesale apps charge $199-$299/mo as your retail store grows.", fill=(148, 163, 184), font=font_md)
    draw.text((115, 720), "TierFlat stays $49/mo flat — saving merchants $1,800 to $3,000+ per year.", fill=(52, 211, 153), font=font_md)
    return img


if __name__ == "__main__":
    icon = make_icon()
    icon_path = STORE_DIR / "app-icon-1200x1200.png"
    icon.save(icon_path, format="PNG")
    print(f"Wrote {icon_path} ({icon.size[0]}x{icon.size[1]})")

    shot = make_screenshot()
    shot_path = STORE_DIR / "screenshot-1600x900.png"
    shot.save(shot_path, format="PNG")
    print(f"Wrote {shot_path} ({shot.size[0]}x{shot.size[1]})")
