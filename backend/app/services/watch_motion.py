"""Conservative motion comparison for a stable, textured camera view."""

import cv2
import numpy as np


def motion_frame(data: bytes):
    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if image is None or min(image.shape) < 120:
        return None
    scale = 256 / max(image.shape)
    dimensions = (round(image.shape[1] * scale), round(image.shape[0] * scale))
    return cv2.resize(image, dimensions, interpolation=cv2.INTER_AREA)


def motion_observation(first, second) -> tuple[bool, bool]:
    if first is None or second is None or first.shape != second.shape:
        return False, False
    orb = cv2.ORB_create(nfeatures=350)
    keys_a, desc_a = orb.detectAndCompute(first, None)
    keys_b, desc_b = orb.detectAndCompute(second, None)
    if desc_a is None or desc_b is None:
        return False, False
    matches = [pair[0] for pair in cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(desc_a, desc_b, k=2)
               if len(pair) == 2 and pair[0].distance < 0.72 * pair[1].distance]
    if len(matches) < 18:
        return False, False
    points_a = np.float32([keys_a[match.queryIdx].pt for match in matches])
    points_b = np.float32([keys_b[match.trainIdx].pt for match in matches])
    transform, inliers = cv2.estimateAffinePartial2D(points_a, points_b, ransacReprojThreshold=1.5)
    if transform is None or inliers is None or inliers.mean() < 0.65:
        return False, False
    height, width = first.shape
    # Require stable features spread around the frame, not just on a moving subject.
    hull = cv2.convexHull(points_a[inliers.ravel() == 1])
    if cv2.contourArea(hull) < width * height * 0.18:
        return False, False
    corners = np.float32([[[0, 0], [width, 0], [0, height], [width, height]]])
    if np.linalg.norm(cv2.transform(corners, transform) - corners, axis=2).max() > 3:
        return False, False
    aligned = cv2.warpAffine(first, transform, (width, height), borderMode=cv2.BORDER_REPLICATE)
    delta = cv2.absdiff(cv2.GaussianBlur(aligned, (5, 5), 0), cv2.GaussianBlur(second, (5, 5), 0))
    if np.median(delta) > 12:
        return False, False
    mask = cv2.morphologyEx((delta > 26).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    if mask.mean() > 0.22:
        return False, False
    _, _, stats, _ = cv2.connectedComponentsWithStats(mask)
    return True, bool(len(stats) > 1 and stats[1:, cv2.CC_STAT_AREA].max() >= width * height * 0.004)
