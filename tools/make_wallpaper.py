#!/usr/bin/env python3
"""Create a deterministic, procedural alpine-lake-at-dawn wallpaper.

The scene is built entirely from numpy arrays and Pillow primitives: a
multi-stop dusk sky, a hazy low sun, thin horizon cloud bands, four seeded
mountain ridgelines, and a calm lake that mirrors the sky.  No photographs,
fonts, downloads, or external brush assets are used.

Rendering is performed at 2x and reduced with Lanczos for clean edges.  A
small amount of monochrome film grain and a gentle vignette finish the frame,
which is then saved as an optimized JPEG plus a half-size PNG preview.

Run:
    python tools/make_wallpaper.py
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

# ---------------------------------------------------------------------------
# Fixed render settings.  All randomness is derived from these constants.
# ---------------------------------------------------------------------------

SEED = 20261106
WIDTH, HEIGHT = 1600, 900
SS = 2                         # internal supersampling factor
W, H = WIDTH * SS, HEIGHT * SS

HORIZON = 540.0                # waterline, in final-output pixels
SUN_X = 0.605 * WIDTH          # a little right of centre
SUN_Y = 471.0                  # just above the distant saddle

JPEG_QUALITY = 84              # required range: 78-84
ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
JPEG_PATH = ASSETS / "wallpaper.jpg"
PREVIEW_PATH = ASSETS / "preview.png"

# Float RGB helpers ---------------------------------------------------------

def rgb(r: float, g: float, b: float) -> np.ndarray:
    """Return one 0..1 RGB colour as float32."""
    return np.array([r, g, b], dtype=np.float32) / 255.0


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    """Smooth Hermite ramp clipped to [0, 1]."""
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def smooth_1d(values: np.ndarray, sigma: float) -> np.ndarray:
    """Small Gaussian blur for one-dimensional profiles (edge padded)."""
    if sigma <= 0.0:
        return values.astype(np.float32, copy=False)
    radius = max(1, int(round(3.0 * sigma)))
    offsets = np.arange(-radius, radius + 1, dtype=np.float32)
    kernel = np.exp(-0.5 * (offsets / sigma) ** 2)
    kernel /= kernel.sum()
    padded = np.pad(values, (radius, radius), mode="edge")
    return np.convolve(padded, kernel, mode="valid").astype(np.float32)


def screen_rgb(image: np.ndarray, alpha: np.ndarray, colour: np.ndarray) -> np.ndarray:
    """Luminous screen blend with a scalar 0..1 field and a warm/cool tint."""
    a = np.clip(alpha, 0.0, 1.0)[..., None] * colour[None, None, :]
    return 1.0 - (1.0 - image) * (1.0 - a)


def blend_rgb(image: np.ndarray, alpha: np.ndarray, colour: np.ndarray) -> np.ndarray:
    """Ordinary alpha blend, used where a tint should not wash out to white."""
    a = np.clip(alpha, 0.0, 1.0)[..., None]
    return image * (1.0 - a) + colour[None, None, :] * a


def box_blur_axis(array: np.ndarray, radius: int, axis: int) -> np.ndarray:
    """Box blur via a cumulative sum; radius is measured in internal samples."""
    if radius < 1:
        return array
    pad = [(0, 0)] * array.ndim
    pad[axis] = (radius, radius)
    padded = np.pad(array, pad, mode="edge")
    moved = np.moveaxis(padded, axis, 0)
    csum = np.cumsum(moved, axis=0, dtype=np.float32)
    zero_shape = list(csum.shape)
    zero_shape[0] = 1
    csum = np.concatenate(
        [np.zeros(zero_shape, dtype=np.float32), csum], axis=0
    )
    n = array.shape[axis]
    window = 2 * radius + 1
    result = (csum[window : window + n] - csum[:n]) / float(window)
    return np.moveaxis(result, 0, axis).astype(np.float32)


# Coordinate fields ---------------------------------------------------------

x_final = ((np.arange(W, dtype=np.float32) + 0.5) / SS).reshape(1, W)
y_final = ((np.arange(H, dtype=np.float32) + 0.5) / SS).reshape(H, 1)
x_norm = x_final / float(WIDTH)
y_norm_sky = np.clip(y_final / HORIZON, 0.0, 1.0)


# ---------------------------------------------------------------------------
# Sky: a low-saturation dusk gradient
# ---------------------------------------------------------------------------

SKY_STOPS = np.array(
    [0.00, 0.14, 0.30, 0.44, 0.56, 0.68, 0.78, 0.87, 0.94, 1.00],
    dtype=np.float32,
)
SKY_COLOURS = np.array(
    [
        [30, 46, 71],       # deep dusk blue
        [36, 54, 79],
        [52, 71, 96],
        [78, 94, 115],
        [108, 121, 137],    # muted blue-grey
        [143, 147, 156],
        [179, 170, 164],    # grey-mauve transition
        [201, 176, 160],
        [219, 185, 158],    # soft peach-gold
        [231, 194, 161],
    ],
    dtype=np.float32,
) / 255.0


def build_sky() -> np.ndarray:
    """Return the full-canvas sky field, before mountains and water."""
    rows = np.empty((H, 3), dtype=np.float32)
    for channel in range(3):
        rows[:, channel] = np.interp(
            y_norm_sky[:, 0], SKY_STOPS, SKY_COLOURS[:, channel]
        )
    sky = np.broadcast_to(rows[:, None, :], (H, W, 3)).copy()

    # A nearly invisible blue-grey veil above the far shore keeps the transition
    # from the sky into the mountains soft rather than poster-like.
    veil_y = y_final[:, 0]
    veil = np.exp(-0.5 * ((veil_y - (HORIZON - 18.0)) / 80.0) ** 2)
    veil *= 0.055
    sky = screen_rgb(sky, veil[:, None], rgb(224, 214, 202))
    return sky


# Thin cloud bands ----------------------------------------------------------

# cy, thickness, x centre, x half-span, strength, colour, wave phase
CLOUD_BANDS = [
    (365.0, 21.0, 0.68, 0.30, 0.050, rgb(157, 165, 176), 4.1),
    (424.0, 10.5, 0.31, 0.36, 0.115, rgb(184, 182, 186), 0.6),
    (451.0, 7.5, 0.67, 0.30, 0.150, rgb(214, 194, 182), 1.9),
    (477.0, 6.0, 0.40, 0.36, 0.105, rgb(178, 178, 184), 3.7),
    (502.0, 5.0, 0.70, 0.28, 0.125, rgb(204, 187, 180), 5.2),
]


def add_cloud_band(
    image: np.ndarray,
    cy: float,
    thickness: float,
    cx: float,
    half_span: float,
    strength: float,
    colour: np.ndarray,
    phase: float,
) -> np.ndarray:
    """Screen one long, irregular, very soft stratus wisp into the sky."""
    # Slowly drifting centreline so the band never reads as a straight rule.
    wave = (
        3.1 * np.sin(2.0 * np.pi * 1.15 * x_norm + phase)
        + 1.6 * np.sin(2.0 * np.pi * 2.85 * x_norm + phase * 1.7 + 0.5)
        + 0.7 * np.sin(2.0 * np.pi * 6.2 * x_norm + phase * 0.6)
    )
    core = np.exp(-0.5 * ((y_final - (cy + wave)) / thickness) ** 2)

    # Soft horizontal ends; the higher power keeps the middle broad.
    relative = np.abs(x_norm - cx) / half_span
    env_x = 1.0 - smoothstep(0.48, 1.0, relative)

    # Subtle lengthwise density changes give the band a watery, wispy edge.
    lengthwise = (
        0.54
        + 0.25 * np.sin(2.0 * np.pi * 4.7 * x_norm + phase * 0.8)
        + 0.18 * np.sin(2.0 * np.pi * 11.3 * x_norm + phase * 2.1 + 0.9)
    )
    lengthwise = smoothstep(0.08, 0.92, lengthwise)
    shaped = env_x * (0.20 + 0.80 * lengthwise)

    # A quiet body gives the cloud a little local contrast.  The warmer,
    # brighter lower edge reads as light coming from the low sun beneath it.
    body = strength * core * shaped
    image = blend_rgb(image, body, colour)

    rim_core = np.exp(
        -0.5 * ((y_final - (cy + wave + thickness * 0.52)) / (thickness * 0.62)) ** 2
    )
    rim_colour = np.clip(
        0.40 * colour + 0.60 * rgb(255, 230, 202), 0.0, 1.0
    ).astype(np.float32)
    rim = strength * 1.15 * rim_core * shaped
    return screen_rgb(image, rim, rim_colour)


# Warm, hazy low sun --------------------------------------------------------

SUN_HALOS = [
    # sigma-x, sigma-y, peak alpha, warm tint.  These use a normal blend so the
    # light keeps its peach colour instead of desaturating toward white.
    (455.0, 210.0, 0.150, rgb(248, 198, 157)),
    (205.0, 116.0, 0.265, rgb(255, 204, 157)),
]


def add_sun_glow(image: np.ndarray) -> np.ndarray:
    """Layer a warm, hazy sunrise glow; no hard sun disc."""
    for sx, sy, strength, colour in SUN_HALOS:
        g = np.exp(
            -0.5
            * (((x_final - SUN_X) / sx) ** 2 + ((y_final - SUN_Y) / sy) ** 2)
        )
        image = blend_rgb(image, strength * g, colour)

    # A little luminous body, still broad enough to stay atmospheric.
    core = np.exp(
        -0.5
        * (
            ((x_final - SUN_X) / 73.0) ** 2
            + ((y_final - (SUN_Y + 2.0)) / 47.0) ** 2
        )
    )
    image = screen_rgb(image, 0.235 * core, rgb(255, 229, 185))

    # The afterglow spreads sideways along the horizon and glazes the ridge
    # feet with pale amber.
    horizon_glow = np.exp(
        -0.5 * ((x_final - (SUN_X + 10.0)) / 530.0) ** 2
        -0.5 * ((y_final - (HORIZON - 8.0)) / 44.0) ** 2
    )
    return blend_rgb(image, 0.105 * horizon_glow, rgb(248, 197, 164))


# ---------------------------------------------------------------------------
# Mountain ranges
# ---------------------------------------------------------------------------

# The anchor heights were composed by eye: three overlapping high saddles and a
# lower sun-side notch keep the glow visible.  Seeded harmonics are added on
# top, so the little crags are random but every run is identical.
RIDGE_X = np.array(
    [
        0.00, 0.06, 0.12, 0.18, 0.25, 0.32, 0.39, 0.46,
        0.53, 0.60, 0.67, 0.74, 0.81, 0.88, 0.94, 1.00,
    ],
    dtype=np.float32,
)

RIDGE_LAYERS = [
    {
        "name": "far",
        "anchors": [
            507, 474, 438, 406, 443, 466, 451, 466,
            481, 491, 482, 455, 410, 442, 474, 507,
        ],
        "top": rgb(164, 168, 174),
        "base": rgb(187, 176, 166),
        "opacity": 0.92,
        "detail": 8.0,
        "seed": SEED + 101,
    },
    {
        "name": "middle",
        "anchors": [
            521, 496, 471, 450, 466, 484, 472, 486,
            502, 511, 500, 479, 454, 466, 493, 519,
        ],
        "top": rgb(122, 135, 147),
        "base": rgb(157, 148, 143),
        "opacity": 0.95,
        "detail": 6.3,
        "seed": SEED + 211,
    },
    {
        "name": "near",
        "anchors": [
            533, 512, 495, 506, 511, 499, 487, 500,
            516, 522, 509, 495, 485, 492, 507, 530,
        ],
        "top": rgb(86, 103, 119),
        "base": rgb(124, 127, 131),
        "opacity": 0.98,
        "detail": 4.5,
        "seed": SEED + 331,
    },
    {
        "name": "shore",
        "anchors": [
            538, 528, 520, 516, 524, 526, 530, 526,
            532, 536, 531, 525, 521, 516, 525, 538,
        ],
        "top": rgb(54, 72, 89),
        "base": rgb(82, 96, 107),
        "opacity": 1.00,
        "detail": 2.8,
        "seed": SEED + 431,
    },
]


def seeded_ridge_detail(xn: np.ndarray, rng: np.random.Generator, amplitude: float) -> np.ndarray:
    """Return bounded, smooth relief from a seeded Fourier sum + random walk."""
    # Summed sine curves with seeded frequency, phase and weight.
    weights = np.array([0.30, 0.24, 0.18, 0.13, 0.09, 0.06], dtype=np.float32)
    rough = np.zeros_like(xn, dtype=np.float32)
    for weight in weights:
        cycles = rng.uniform(5.0, 36.0)
        phase = rng.uniform(0.0, 2.0 * np.pi)
        rough += weight * np.sin(2.0 * np.pi * cycles * xn + phase)
    rough /= float(weights.sum())

    # A short seeded random walk, detrended and smoothed, slowly raises and
    # lowers parts of the range without changing the hand-set large peaks.
    knot_count = 23
    walk = np.cumsum(rng.normal(0.0, 1.0, knot_count).astype(np.float32))
    walk -= np.linspace(walk[0], walk[-1], knot_count, dtype=np.float32)
    walk /= max(float(np.max(np.abs(walk))), 1e-6)
    walk = np.interp(xn, np.linspace(0.0, 1.0, knot_count), walk).astype(np.float32)
    walk = smooth_1d(walk, sigma=4.0 * SS)

    return amplitude * (0.74 * rough + 0.26 * walk)


def ridge_top(xn: np.ndarray, layer: dict) -> np.ndarray:
    """Build one antialiased-ready ridge top line in final-pixel coordinates."""
    curve = np.interp(xn, RIDGE_X, np.asarray(layer["anchors"], dtype=np.float32))
    # Round the hand-set anchors into broad shoulders and saddles.
    curve = smooth_1d(curve, sigma=4.5 * SS)
    rng = np.random.default_rng(int(layer["seed"]))
    curve = curve - seeded_ridge_detail(xn, rng, float(layer["detail"]))
    # Keep every ridge comfortably above the waterline.
    return np.clip(curve, 390.0, HORIZON - 2.5).astype(np.float32)


def add_mountains(image: np.ndarray) -> np.ndarray:
    """Composite four layered, increasingly dark and crisp silhouettes."""
    xn = x_norm[0]
    for layer in RIDGE_LAYERS:
        top = ridge_top(xn, layer)                         # (W,)
        row0 = max(0, int(np.floor(float(top.min()) * SS)) - 2)
        row1 = min(H, int(np.ceil(HORIZON * SS)) + 2)
        y_sub = y_final[row0:row1]                         # (n, 1)
        image_sub = image[row0:row1]

        # One-pixel softness at the silhouette edge; supersampling cleans it up.
        edge = y_sub - top[None, :]
        mask = np.clip(edge + 0.5, 0.0, 1.0)

        # A faint vertical gradient inside each range mimics aerial haze at its
        # foot.  The nearest range stays opaque and dark.
        depth = np.clip(edge / np.maximum(HORIZON - top[None, :], 1.0), 0.0, 1.0)
        depth = depth * depth * (3.0 - 2.0 * depth)
        top_col = np.asarray(layer["top"], dtype=np.float32)
        base_col = np.asarray(layer["base"], dtype=np.float32)
        layer_colour = (
            top_col[None, None, :] * (1.0 - depth[..., None])
            + base_col[None, None, :] * depth[..., None]
        )

        # A barely-there low-frequency tonal drift prevents the fills from
        # looking like flat paper cut-outs.  A gentle face-shading term follows
        # the ridge slope, adding a little sculptural form inside each range.
        drift = 1.0 + 0.011 * np.sin(2.0 * np.pi * 1.7 * xn + layer["seed"] * 0.01)
        slope = np.gradient(top) / 0.25
        tilt = np.tanh(slope).astype(np.float32)
        face_light = 1.0 + 0.018 * tilt[None, :] * (1.0 - 0.45 * depth)
        layer_colour *= drift[None, :, None] * face_light[..., None]

        alpha = (mask * float(layer["opacity"]))[..., None]
        image_sub[:] = image_sub * (1.0 - alpha) + layer_colour * alpha
    return image


# ---------------------------------------------------------------------------
# Lake: a vertically softened mirror of the sky, plus a broken sun path
# ---------------------------------------------------------------------------


def capture_water_source(image: np.ndarray) -> np.ndarray:
    """Capture the mirrored strip of sky that will be reflected in the lake."""
    water_top = int(round(HORIZON * SS))
    source_start = 2 * water_top - H
    return image[source_start:water_top][::-1].copy()


def build_water(
    land: np.ndarray, sky_source: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Return the lake RGB block and the final-y coordinates of its rows."""
    water_top = int(round(HORIZON * SS))
    depth_samples = H - water_top
    source_start = 2 * water_top - H
    land_source = land[source_start:water_top][::-1].copy()

    # Mostly reflect the shaded mountains, softened with a little clear sky so
    # the inverted peaks stay quiet rather than turning the lake into ink.
    source = 0.70 * land_source + 0.30 * sky_source

    # A calm lake is not a perfect mirror: soft vertical smearing and tiny
    # horizontal offsets create the long, gently wavering reflections.
    source = box_blur_axis(source, radius=9, axis=0)
    source = box_blur_axis(source, radius=3, axis=1)

    depth_px = (np.arange(depth_samples, dtype=np.float32) + 0.5) / SS
    for index, d in enumerate(depth_px):
        shift = int(
            round(
                SS
                * (
                    1.55 * np.sin(d * 0.061 + 0.4)
                    + 0.72 * np.sin(d * 0.181 + 2.1)
                )
            )
        )
        if shift:
            source[index] = np.roll(source[index], shift, axis=0)

    # Tint towards a quiet blue-green lake colour while keeping the pale sky
    # reflected near the horizon.  Desaturating a little keeps the mood calm.
    dnorm = (depth_px / float(HEIGHT - HORIZON))[:, None, None]
    tint_near = np.array([0.24, 0.31, 0.38], dtype=np.float32)
    tint_deep = np.array([0.075, 0.13, 0.20], dtype=np.float32)
    tint = tint_near * (1.0 - dnorm) + tint_deep * dnorm
    water = 0.65 * source + 0.35 * tint

    lum = (
        water[..., 0] * 0.2126
        + water[..., 1] * 0.7152
        + water[..., 2] * 0.0722
    )
    water = 0.88 * water + 0.12 * lum[..., None]

    wy = (np.arange(depth_samples, dtype=np.float32)[:, None] + 0.5) / SS + HORIZON
    wx = x_final
    depth_from_shore = wy - HORIZON
    dn = depth_from_shore / float(HEIGHT - HORIZON)

    # Fine, drifting wave shading.  Multiplicative and tiny, it gives the
    # surface a little tooth without becoming a visible pattern of stripes.
    wave_a = 0.5 + 0.5 * np.sin(
        depth_from_shore * 0.275 + 2.4 * np.sin(wx / WIDTH * 7.0 + 0.3)
    )
    wave_b = 0.5 + 0.5 * np.sin(
        depth_from_shore * 0.714 + 1.7 * np.sin(wx / WIDTH * 15.0 + 1.8)
    )
    surface = 0.5 * wave_a + 0.5 * wave_b
    water = water * (0.992 + 0.020 * surface[..., None])

    # Add the explicit vertical reflection of the low sun.  It is intentionally
    # broken into soft horizontal glints so it reads as water, not a column.
    path = (
        SUN_X
        + 7.0 * np.sin(dn * 4.1 + 0.6)
        + 2.4 * np.sin(dn * 13.0 + 1.1)
    )
    width = 27.0 + 92.0 * np.power(np.clip(dn, 0.0, 1.0), 0.72)
    column = np.exp(-0.5 * ((wx - path) / width) ** 2)
    fade = np.exp(-2.05 * dn)
    row_glints = (
        0.47
        + 0.33 * np.sin(depth_from_shore * 0.30 + 0.9)
        + 0.22 * np.sin(depth_from_shore * 0.108 + 2.2)
    )
    row_glints = np.clip(row_glints, 0.04, 1.0)
    streak = 0.385 * column * fade * row_glints

    # A soft warm pool right at the shore anchors the reflection.
    shore_pool = np.exp(
        -0.5 * ((wy - (HORIZON + 16.0)) / 24.0) ** 2
        -0.5 * ((wx - SUN_X) / 155.0) ** 2
    )
    streak = streak + 0.19 * shore_pool
    water = screen_rgb(water, streak, rgb(255, 221, 180))

    # A narrower, more broken core sits inside the broad column and gives the
    # eye a clear vertical lane of light.
    core_width = 13.0 + 46.0 * np.power(np.clip(dn, 0.0, 1.0), 0.8)
    core_column = np.exp(-0.5 * ((wx - (path + 2.0 * np.sin(dn * 9.0))) / core_width) ** 2)
    core_glints = (
        0.5 + 0.5 * np.sin(depth_from_shore * 0.51 + 0.7)
    ) ** 2
    core_glints = 0.16 + 0.84 * core_glints
    core_streak = (
        0.185
        * core_column
        * np.exp(-1.65 * dn)
        * core_glints
        * (0.75 + 0.25 * np.sin(depth_from_shore * 0.13 + 1.2))
    )
    water = screen_rgb(water, core_streak, rgb(255, 228, 178))

    # A handful of very restrained ripple highlights, each different in length,
    # thickness and warmth.  Warped centre lines keep them from looking ruled.
    ripples = [
        # y (final px), thickness, cx, half-span, alpha, warm?, phase
        (558.0, 2.00, 0.38, 0.25, 0.100, False, 0.7),
        (583.0, 2.40, 0.62, 0.18, 0.160, True, 2.2),
        (609.0, 3.20, 0.55, 0.30, 0.115, True, 4.0),
        (645.0, 2.40, 0.69, 0.15, 0.135, True, 1.4),
        (683.0, 3.40, 0.46, 0.28, 0.085, False, 3.1),
        (728.0, 2.90, 0.64, 0.21, 0.100, True, 5.0),
        (781.0, 3.30, 0.52, 0.28, 0.075, False, 0.9),
        (836.0, 2.70, 0.58, 0.19, 0.070, True, 2.8),
    ]
    for y0, thickness, cx, half_span, alpha, warm, phase in ripples:
        env = np.exp(-0.5 * ((x_norm - cx) / half_span) ** 2)
        breakup = (
            0.57
            + 0.26 * np.sin(2.0 * np.pi * 3.1 * x_norm + phase)
            + 0.14 * np.sin(2.0 * np.pi * 8.3 * x_norm + phase * 1.9)
        )
        breakup = np.clip(breakup, 0.0, 1.0)
        yline = (
            y0
            + 1.9 * np.sin(2.0 * np.pi * 2.1 * x_norm + phase)
            + 0.8 * np.sin(2.0 * np.pi * 5.4 * x_norm + phase * 0.6)
        )
        line = np.exp(-0.5 * ((wy - yline) / thickness) ** 2)
        gloss = alpha * line * env * breakup

        # A broader, faintly cooler trough below each crest gives the eye a
        # tiny wave shape to read, even at the small preview size.
        trough = np.exp(-0.5 * ((wy - (yline + thickness * 2.4)) / (thickness * 1.7)) ** 2)
        shadow = 0.020 * trough * env * breakup
        water = water * (1.0 - shadow[..., None])

        colour = rgb(255, 238, 215) if warm else rgb(206, 217, 222)
        water = screen_rgb(water, gloss, colour)

    # A final silvery band of reflected horizon light keeps the lake from
    # feeling disconnected from the sky.
    lake_sheen = np.exp(-0.5 * ((wy - (HORIZON + 68.0)) / 34.0) ** 2)
    lake_sheen = lake_sheen * (
        0.5 + 0.5 * np.exp(-0.5 * ((wx - SUN_X) / 380.0) ** 2)
    )
    water = screen_rgb(water, 0.045 * lake_sheen, rgb(221, 214, 205))

    return water.astype(np.float32), wy[:, 0]


def composite_water(image: np.ndarray, water: np.ndarray, water_y: np.ndarray) -> np.ndarray:
    """Blend the lake block in with a two-pixel feathered shoreline."""
    water_top = int(round(HORIZON * SS))
    feather = smoothstep(HORIZON - 0.35, HORIZON + 1.65, water_y)[:, None, None]
    image[water_top:] = image[water_top:] * (1.0 - feather) + water * feather
    return image


# ---------------------------------------------------------------------------
# Final atmosphere, output and preview
# ---------------------------------------------------------------------------


def add_horizon_haze(image: np.ndarray) -> np.ndarray:
    """Unify the ridge feet and waterline with a breath of warm haze."""
    yf = y_final
    thin = np.exp(-0.5 * ((yf - (HORIZON - 6.0)) / 26.0) ** 2)
    broad = np.exp(-0.5 * ((yf - (HORIZON - 72.0)) / 92.0) ** 2)
    field = 0.045 * thin + 0.016 * broad
    return screen_rgb(image, field, rgb(236, 219, 202))


def finish_and_save(image: np.ndarray) -> tuple[Image.Image, int]:
    """Downsample, vignette, grain, quantize, then write both output files."""
    base8 = Image.fromarray(
        np.clip(image * 255.0 + 0.5, 0, 255).astype(np.uint8), mode="RGB"
    )
    final = base8.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
    arr = np.asarray(final, dtype=np.float32) / 255.0

    # Gentle barrel-like vignette: only the outer corners are touched.
    px = (np.arange(WIDTH, dtype=np.float32) + 0.5) / WIDTH * 2.0 - 1.0
    py = (np.arange(HEIGHT, dtype=np.float32) + 0.5) / HEIGHT * 2.0 - 1.0
    radius = np.sqrt((px[None, :] * 0.92) ** 2 + (py[:, None] * 0.74) ** 2)
    edge = smoothstep(0.42, 1.12, radius)
    vignette = 1.0 - 0.078 * edge
    arr *= vignette[..., None]

    # Monochrome, film-like grain.  A fine layer plus a softly clumped layer
    # survives JPEG compression better than pure white noise, and dithers the
    # long sky and water gradients.  Every value stays within +/- 3 levels.
    rng = np.random.default_rng(SEED ^ 0x5F3759DF)
    noise = rng.normal(0.0, 1.0, (HEIGHT, WIDTH)).astype(np.float32)
    soft = (
        np.roll(noise, 1, axis=0)
        + np.roll(noise, -1, axis=0)
        + np.roll(noise, 1, axis=1)
        + np.roll(noise, -1, axis=1)
    ) * 0.25
    grain = np.clip(1.50 * (0.80 * noise + 0.80 * soft), -3.0, 3.0)
    arr += (grain / 255.0)[..., None]

    # Keep every pixel safely inside the no-crush range.
    final_arr = np.clip(arr * 255.0 + 0.5, 8, 248).astype(np.uint8)
    final = Image.fromarray(final_arr, mode="RGB")

    ASSETS.mkdir(parents=True, exist_ok=True)
    final.save(
        JPEG_PATH,
        format="JPEG",
        quality=JPEG_QUALITY,
        optimize=True,
        progressive=True,
        subsampling=0,
    )

    preview = final.resize((WIDTH // 2, HEIGHT // 2), Image.Resampling.LANCZOS)
    preview.save(PREVIEW_PATH, format="PNG", optimize=True)

    return final, JPEG_PATH.stat().st_size


def main() -> None:
    sky = build_sky()
    for band in CLOUD_BANDS:
        sky = add_cloud_band(sky, *band)
    sky = add_sun_glow(sky)

    # Save a clean sky reflection before the ridges are painted in.  The lake
    # blends that with a softened reflection of the finished mountains.
    sky_source = capture_water_source(sky)
    land = add_mountains(sky)
    water, water_y = build_water(land, sky_source)

    canvas = composite_water(land, water, water_y)
    canvas = add_horizon_haze(canvas)

    final, jpeg_bytes = finish_and_save(canvas)
    print(f"wrote {JPEG_PATH} ({WIDTH}x{HEIGHT}, {jpeg_bytes} bytes, quality {JPEG_QUALITY})")
    print(f"wrote {PREVIEW_PATH} ({WIDTH // 2}x{HEIGHT // 2})")
    print(f"final mode: {final.mode}")


if __name__ == "__main__":
    main()
