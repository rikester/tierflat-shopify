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


def make_feature_image() -> Image.Image:
    """Shopify-compliant 1600x900 feature graphic (zero pricing/superlative claims)."""
    w, h = 1600, 900
    img = Image.new("RGB", (w, h), (15, 23, 42))
    draw = ImageDraw.Draw(img)
    try:
        font_xl = ImageFont.truetype("segoeui.ttf", 58)
        font_lg = ImageFont.truetype("segoeui.ttf", 32)
        font_md = ImageFont.truetype("segoeui.ttf", 23)
    except OSError:
        font_xl = font_lg = font_md = ImageFont.load_default()

    # Subtle top accent bar
    draw.rectangle([0, 0, w, 10], fill=(16, 185, 129))

    draw.text((80, 84), "TierFlat B2B Wholesale", fill=(248, 250, 252), font=font_xl)
    draw.text(
        (80, 166),
        "Native Shopify Functions  •  Zero Theme Edits  •  Zero Variant Duplication",
        fill=(16, 185, 129),
        font=font_lg,
    )

    cards = [
        (
            "1. Customer-Tag Tiers",
            "Assign percentage or fixed-unit\nwholesale pricing by customer tag.\nRetail shoppers stay unaffected.",
        ),
        (
            "2. Native MOQ Rules",
            "Enforce per-SKU quantities and\nminimum wholesale cart subtotals\nnatively at Shopify checkout.",
        ),
        (
            "3. Net-15 / Net-30 Invoices",
            "Create print-ready B2B invoices\nwith company details, VAT/Tax ID,\nand due-date payment tracking.",
        ),
    ]
    cx = 80
    for title, body in cards:
        draw.rounded_rectangle(
            [cx, 268, cx + 455, 560],
            radius=18,
            fill=(30, 41, 59),
            outline=(51, 65, 85),
            width=2,
        )
        draw.text((cx + 28, 300), title, fill=(16, 185, 129), font=font_lg)
        draw.text((cx + 28, 368), body, fill=(226, 232, 240), font=font_md)
        cx += 490

    draw.rounded_rectangle(
        [80, 610, 1520, 816],
        radius=18,
        fill=(30, 41, 59),
        outline=(16, 185, 129),
        width=2,
    )
    draw.text(
        (115, 646),
        "Built Cleanly for Shopify Merchants",
        fill=(248, 250, 252),
        font=font_lg,
    )
    draw.text(
        (115, 706),
        "Run wholesale discounts and cart validation through Shopify Functions without modifying Liquid themes,",
        fill=(148, 163, 184),
        font=font_md,
    )
    draw.text(
        (115, 748),
        "duplicating SKUs, or disrupting 3PL and POS inventory sync.",
        fill=(52, 211, 153),
        font=font_md,
    )
    return img


if __name__ == "__main__":
    icon = make_icon()
    icon_path = STORE_DIR / "app-icon-1200x1200.png"
    icon.save(icon_path, format="PNG")
    print(f"Wrote {icon_path} ({icon.size[0]}x{icon.size[1]})")

    feat = make_feature_image()
    feat_path = STORE_DIR / "feature-image-1600x900.png"
    feat.save(feat_path, format="PNG")
    print(f"Wrote {feat_path} ({feat.size[0]}x{feat.size[1]})")
