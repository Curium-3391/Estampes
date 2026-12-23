# PCB photo pair

Two photos of the same motherboard, about 180° apart: `pcb1/rec1` and `pcb1/rec2` of the PCB DSLR Dataset (`cvl_pcb_dslr_1.zip`,
<https://zenodo.org/records/3886553>), licensed CC BY 4.0. Changed here: scaled to 1024 px on the long side and re-encoded as JPEG.

`sift-reference.json` holds 120 of the RANSAC inlier matches (`[ax, ay, bx, by]`, pixel centres) that OpenCV SIFT finds on these two
files, as an independent reference for `register_images` (issue #68). It was made once with `opencv-python-headless`; neither the
server nor the tests need OpenCV. The boards carry raised parts, so no single homography fits every pixel.
