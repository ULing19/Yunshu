from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets" / "icon.png"
OUTPUT = ROOT / "assets" / "system-icon.png"
TILE_BOX = (128, 144, 1125, 1113)
TILE_RADIUS = 248
SUPERSAMPLE = 4


def build_desktop_icon() -> None:
    source = Image.open(SOURCE).convert("RGB")
    if source.width != source.height:
        raise ValueError("the app icon artwork must be square")

    scale = SUPERSAMPLE
    high = Image.new("L", (source.width * scale, source.height * scale), 0)
    x0, y0, x1, y1 = TILE_BOX
    ImageDraw.Draw(high).rounded_rectangle(
        (x0 * scale, y0 * scale, x1 * scale, y1 * scale),
        radius=TILE_RADIUS * scale,
        fill=255,
    )
    tile = high.resize(source.size, Image.Resampling.LANCZOS)

    red, green, blue = source.split()
    white = Image.new("L", source.size, 255)
    differences = [ImageChops.difference(white, channel) for channel in (red, green, blue)]
    deviation = ImageChops.lighter(ImageChops.lighter(*differences[:2]), differences[2])
    shadow = deviation.point(lambda value: 0 if value <= 3 else value)
    alpha = ImageChops.lighter(tile, shadow.filter(ImageFilter.GaussianBlur(0.35)))

    pixels = source.load()
    alpha_pixels = alpha.load()
    output = Image.new("RGBA", source.size)
    out_pixels = output.load()
    for y in range(source.height):
        for x in range(source.width):
            a = alpha_pixels[x, y]
            rgb = pixels[x, y]
            if a == 0:
                out_pixels[x, y] = (0, 0, 0, 0)
            elif a == 255:
                out_pixels[x, y] = (*rgb, 255)
            else:
                matte = 255 - a
                foreground = tuple(
                    max(0, min(255, round((component * 255 - matte * 255) / a)))
                    for component in rgb
                )
                out_pixels[x, y] = (*foreground, a)

    output.resize((1024, 1024), Image.Resampling.LANCZOS).save(OUTPUT)
    print(f"Prepared system icon: {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    build_desktop_icon()
