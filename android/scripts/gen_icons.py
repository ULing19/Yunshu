"""Generate Android launcher bitmaps, notification mark and TV banner from the app icon.

The adaptive launcher densities are generated alongside the desktop and iOS icons
with ``npx tauri icon ../assets/icon.png`` from the client directory.
Run from the repository root with ``python android/scripts/gen_icons.py``.
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "android/app/src/main/res"
ICON = ROOT / "assets/icon.png"

SIZES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}


def main() -> None:
    icon = Image.open(ICON).convert("RGBA")
    for density, pixels in SIZES.items():
        output = RES / f"mipmap-{density}"
        output.mkdir(parents=True, exist_ok=True)
        icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(output / "ic_launcher.png")

    # The Android status bar needs a monochrome alpha mask of the supplied mark.
    saturation = icon.convert("RGB").convert("HSV").getchannel("S")
    bounds = saturation.point(lambda value: 255 if value >= 50 else 0).getbbox()
    if bounds is None:
        raise ValueError("the supplied app icon has no colored mark")
    mark_saturation = saturation.crop(bounds)
    alpha = mark_saturation.point(lambda value: max(0, min(255, round((value - 30) * 2.5))))
    notification = Image.new("RGBA", mark_saturation.size, (255, 255, 255, 0))
    notification.putalpha(alpha)
    notification.thumbnail((88, 88), Image.Resampling.LANCZOS)
    notification_icon = Image.new("RGBA", (96, 96), (0, 0, 0, 0))
    position = ((96 - notification.width) // 2, (96 - notification.height) // 2)
    notification_icon.alpha_composite(notification, position)
    (RES / "drawable-nodpi").mkdir(parents=True, exist_ok=True)
    notification_icon.save(RES / "drawable-nodpi/ic_stat_airhand.png")

    # Android TV uses the supplied artwork centered on its required wide canvas.
    banner_size = (320, 180)
    banner = Image.new("RGBA", banner_size, (255, 255, 255, 255))
    fitted = icon.resize((180, 180), Image.Resampling.LANCZOS)
    banner.alpha_composite(fitted, ((banner_size[0] - fitted.width) // 2, 0))
    output = RES / "drawable-xhdpi"
    output.mkdir(parents=True, exist_ok=True)
    banner.convert("RGB").save(output / "tv_banner.png")
    print("Android icons generated from assets/icon.png")


if __name__ == "__main__":
    main()
