"""Synthetic multi-style architectural floor plan generator for testing and demos."""

from __future__ import annotations

from io import BytesIO
from PIL import Image, ImageDraw


def generate_sample_floorplan(style: str = "solid_dark") -> bytes:
    """Generate a realistic 1000x820 architectural floor plan PNG for a given style."""
    w, h = 1000, 820
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # Outer white margin + thin border frame + external dimension text (tests auto-crop)
    draw.rectangle([18, 18, w - 19, h - 19], outline=(190, 190, 190), width=1)
    draw.text((430, 32), "12.00 m OVERALL", fill=(120, 120, 120))
    draw.text((32, 390), "9.60 m", fill=(120, 120, 120))

    # Main apartment footprint inside (x: 110..890, y: 100..720)
    # Segments: (x1, y1, x2, y2)
    wall_segments = [
        # Outer perimeter with entrance doorway gap on bottom
        (120, 110, 880, 110),
        (880, 110, 880, 710),
        (120, 710, 420, 710),
        (520, 710, 880, 710),
        (120, 110, 120, 710),
        # Interior vertical partition with doorway gap
        (460, 110, 460, 330),
        (460, 430, 460, 710),
        # Interior horizontal partitions (left bedroom & right kitchen/bath)
        (120, 410, 330, 410),
        (460, 390, 680, 390),
        (760, 390, 880, 390),
        # Bathroom partition
        (680, 110, 680, 290),
    ]

    thick = 16
    half = thick // 2

    if style == "solid_dark":
        for x1, y1, x2, y2 in wall_segments:
            draw.rectangle(
                [min(x1, x2) - half, min(y1, y2) - half, max(x1, x2) + half, max(y1, y2) + half],
                fill=(20, 20, 24),
            )
    elif style == "filled_grey":
        for x1, y1, x2, y2 in wall_segments:
            draw.rectangle(
                [min(x1, x2) - half, min(y1, y2) - half, max(x1, x2) + half, max(y1, y2) + half],
                fill=(155, 160, 168),
                outline=(45, 48, 54),
                width=2,
            )
    elif style == "double_line_cad":
        # Hollow parallel CAD lines (two 2px strokes separated by ~12px gap)
        for x1, y1, x2, y2 in wall_segments:
            if y1 == y2:  # Horizontal wall
                xa, xb = min(x1, x2), max(x1, x2)
                draw.line([(xa, y1 - half), (xb, y1 - half)], fill=(25, 25, 28), width=2)
                draw.line([(xa, y1 + half), (xb, y1 + half)], fill=(25, 25, 28), width=2)
                draw.line([(xa, y1 - half), (xa, y1 + half)], fill=(25, 25, 28), width=2)
                draw.line([(xb, y1 - half), (xb, y1 + half)], fill=(25, 25, 28), width=2)
            else:  # Vertical wall
                ya, yb = min(y1, y2), max(y1, y2)
                draw.line([(x1 - half, ya), (x1 - half, yb)], fill=(25, 25, 28), width=2)
                draw.line([(x1 + half, ya), (x1 + half, yb)], fill=(25, 25, 28), width=2)
                draw.line([(x1 - half, ya), (x1 + half, ya)], fill=(25, 25, 28), width=2)
                draw.line([(x1 - half, yb), (x1 + half, yb)], fill=(25, 25, 28), width=2)
    else:
        raise ValueError(f"Unknown sample style: {style}")

    # Thin furniture, door swing arcs, and room labels (must be filtered out by extractor)
    draw.rectangle([165, 155, 315, 275], outline=(90, 90, 95), width=2)  # Bed
    draw.rectangle([175, 165, 235, 200], outline=(110, 110, 115), width=1)  # Pillow 1
    draw.rectangle([245, 165, 305, 200], outline=(110, 110, 115), width=1)  # Pillow 2
    draw.rectangle([190, 500, 350, 620], outline=(90, 90, 95), width=2)  # Dining table
    draw.ellipse([540, 480, 660, 600], outline=(100, 100, 105), width=2)  # Lounge table
    draw.arc([420, 610, 520, 710], start=180, end=270, fill=(100, 100, 105), width=1)
    draw.line([(420, 710), (420, 610)], fill=(100, 100, 105), width=1)

    draw.text((210, 305), "BEDROOM", fill=(70, 70, 75))
    draw.text((230, 550), "LIVING", fill=(70, 70, 75))
    draw.text((535, 230), "BATH", fill=(70, 70, 75))
    draw.text((735, 535), "KITCHEN", fill=(70, 70, 75))

    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
