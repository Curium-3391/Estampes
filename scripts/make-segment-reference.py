# Writes tests/fixtures/segment-reference.json: what SciPy and scikit-image answer on small synthetic masks, so that
# tests/segment-reference.test.js can compare src/image/segment.js with them (issue #117). Needs numpy, scipy and scikit-image,
# which the server and CI do not: run it by hand when the cases change.  python scripts/make-segment-reference.py
import json, pathlib
import numpy as np, scipy, skimage
from scipy import ndimage
from skimage import measure, segmentation

W, H = 72, 56
rng = np.random.default_rng(20261223)
yy, xx = np.mgrid[0:H, 0:W] + 0.5


def disc(cx, cy, r):
    return (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r


def rle(mask):
    flat = mask.astype(np.uint8).ravel()
    edges = np.flatnonzero(np.diff(flat)) + 1
    runs = np.diff(np.concatenate(([0], edges, [flat.size])))
    return ([0] if flat[0] else []) + [int(v) for v in runs]  # runs alternate, starting with background


shapes = disc(14, 14, 10) | disc(46, 18, 13) & ~disc(46, 18, 5) | ((xx > 8) & (xx < 40) & (yy > 34) & (yy < 46)) | disc(60, 44, 8)
noise = ndimage.gaussian_filter(rng.random((H, W)), 1.6)
blobs = noise > np.quantile(noise, 0.6)

cases = []
for name, mask in (("shapes", shapes), ("noise", blobs)):
    labels, count = ndimage.label(mask, structure=np.ones((3, 3)))
    regions = [{"area": int(p.area), "centroid": [p.centroid[1] + 0.5, p.centroid[0] + 0.5], "perimeter": float(p.perimeter_crofton),
                "major": float(p.axis_major_length), "minor": float(p.axis_minor_length)} for p in measure.regionprops(labels)]
    cases.append({
        "name": name, "mask": rle(mask), "filled": rle(ndimage.binary_fill_holes(mask)),
        "distance2": [int(round(v)) for v in (ndimage.distance_transform_edt(mask) ** 2).ravel()],
        "labels": [int(v) for v in labels.ravel()], "count": int(count), "regions": regions,
    })

# Marker-controlled watershed on a smooth field of dark ridges between seeds.
seeds = [(12, 12), (50, 10), (30, 30), (12, 46), (58, 42)]
near = np.sort(np.stack([np.hypot(xx - x, yy - y) for x, y in seeds]), axis=0)
level = np.clip(255 * np.exp(-((near[1] - near[0]) / 4.0) ** 2) + rng.normal(0, 6, (H, W)), 0, 255).astype(np.uint8)
markers = np.zeros((H, W), np.int32)
for i, (x, y) in enumerate(seeds):
    markers[y, x] = i + 1
water = segmentation.watershed(level, markers, connectivity=1)

out = {
    "generator": "scripts/make-segment-reference.py", "versions": {"numpy": np.__version__, "scipy": scipy.__version__, "scikit-image": skimage.__version__},
    "width": W, "height": H, "cases": cases,
    "watershed": {"level": [int(v) for v in level.ravel()], "seeds": [[x, y] for x, y in seeds], "labels": [int(v) for v in water.ravel()]},
}
path = pathlib.Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "segment-reference.json"
path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
print(path, path.stat().st_size, "bytes")
