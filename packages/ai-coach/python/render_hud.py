from bisect import bisect_left
from collections import defaultdict

import cv2
import numpy as np


CYAN = (255, 240, 89)
TEAL = (174, 237, 57)
WHITE = (245, 249, 237)
MUTED = (185, 168, 139)
DARK = (31, 22, 10)
AMBER = (96, 207, 255)
PHASE_LABELS = {"unit_turn": "UNIT TURN", "contact": "CONTACT", "follow_through": "FOLLOW-THROUGH"}
ANGLES = {
    "shoulderRotationDeg": "SHOULDER YAW", "hipTurnDeg": "HIP YAW", "kneeBendDeg": "KNEE FLEXION",
    "dominantElbowDeg": "ELBOW ANGLE", "torsoTiltDeg": "TORSO TILT",
}


def draw(image, frame, confidence, hud, offset, stroke, trail, nearest_contact, phases, playback_offset):
    h, w = image.shape[:2]
    u = min(w / 960, h / 540)
    px = lambda n: round(n * u)
    line = lambda a, b, color, thickness=1: cv2.line(image, a, b, color, max(1, px(thickness)), cv2.LINE_AA)

    def label(words, x, y, color=WHITE, size=0.47, thickness=1):
        cv2.putText(image, words, (x, y), cv2.FONT_HERSHEY_SIMPLEX, size * u, color,
                    max(1, px(thickness)), cv2.LINE_AA)

    def coord(point):
        return round(point["x"] * (w - 1)), round(point["y"] * (h - 1))

    def panel(x, y, width, height):
        roi = image[y:y+height, x:x+width]
        tint = np.full_like(roi, DARK)
        cv2.addWeighted(tint, 0.86, roi, 0.14, 0, roi)
        cv2.rectangle(image, (x, y), (x + width, y + height), (113, 97, 40), 1, cv2.LINE_AA)
        line((x, y), (x + px(34), y), CYAN, 2)

    points = {p["landmark"]: coord(p) for p in frame["points"]} if frame else {}
    ribbon = image.copy()
    for a, b in hud["skeletonConnections"]:
        if a in points and b in points:
            cv2.line(ribbon, points[a], points[b], TEAL, px(8), cv2.LINE_AA)
    motion = [(coord(p), p["offsetMs"]) for p in trail]
    for (a, t0), (b, t1) in zip(motion, motion[1:]):
        if t1 - t0 <= max(100, 1750 / hud["fps"]):
            cv2.line(ribbon, a, b, CYAN, px(10), cv2.LINE_AA)
    cv2.addWeighted(ribbon, 0.32, image, 0.68, 0, image)
    for a, b in hud["skeletonConnections"]:
        if a in points and b in points:
            line(points[a], points[b], TEAL, 2)
    for name in {name for connection in hud["skeletonConnections"] for name in connection}:
        if name in points:
            cv2.circle(image, points[name], px(3), CYAN, -1, cv2.LINE_AA)
    if "racket_head" in points and stroke:
        cv2.circle(image, points["racket_head"], px(5), CYAN, px(2), cv2.LINE_AA)
    for (a, t0), (b, t1) in zip(motion, motion[1:]):
        if t1 - t0 <= max(100, 1750 / hud["fps"]):
            intensity = 0.35 + 0.65 * max(0, 1 - (offset - t1) / 650)
            line(a, b, tuple(round(c * intensity) for c in CYAN), 3)
    if nearest_contact and abs(offset - nearest_contact[0]) <= 280:
        cx, cy = coord(nearest_contact[1])
        cv2.circle(image, (cx, cy), px(17), AMBER, px(2), cv2.LINE_AA)
        for dx, dy in [(1, 0), (-1, 0), (0, 1), (0, -1)]:
            line((cx+dx*px(12), cy+dy*px(12)), (cx+dx*px(23), cy+dy*px(23)), AMBER)

    m = px(16)
    panel(m, m, px(226), px(126))
    label("COURTSIDE  /  JARVIS", m + px(12), m + px(22), CYAN, 0.53)
    label(stroke["type"].upper() if stroke else "MOTION SCAN", m + px(12), m + px(51), WHITE, 0.69, 2)
    phase = "TRACKING" if frame and frame["points"] else "NO POSE"
    if stroke:
        before, contact, after = (p["atMs"] for p in stroke["phases"])
        contact_window = min(100, (contact - before) / 2, (after - contact) / 2)
        phase = "CONTACT" if abs(contact - offset) <= contact_window else (
            "UNIT TURN" if offset < contact else "FOLLOW-THROUGH"
        )
    cv2.rectangle(image, (m + px(12), m + px(62)), (m + px(169), m + px(85)), (82, 76, 24), -1)
    label(phase, m + px(18), m + px(78), TEAL, 0.44)
    label(f"POSE  {confidence:.0%}" if confidence else "POSE  --", m + px(12), m + px(110), MUTED)

    x = w - m - px(215)
    panel(x, m, px(215), px(267))
    label("LIVE BIOMECHANICS", x + px(12), m + px(22), CYAN, 0.50)
    measurements = {a["joint"]: a["degrees"] for a in frame["angles"]} if frame else {}
    for i, (key, title) in enumerate(ANGLES.items()):
        y = m + px(48 + i * 31)
        value = measurements.get(key)
        label(title, x + px(12), y, MUTED, 0.37)
        label(f"{value:.0f} deg" if value is not None else "--", x + px(146), y, WHITE, 0.40)
        line((x + px(12), y + px(7)), (x + px(202), y + px(7)), (93, 75, 32), 2)
        if value is not None:
            line((x + px(12), y + px(7)), (x + px(12 + 190 * min(value / 180, 1)), y + px(7)), TEAL, 2)
    y = m + px(211)
    speed = frame["racketHeadSpeedMps"] if frame else None
    label("RACKET EST.", x + px(12), y, MUTED, 0.37)
    label(f"{speed:.1f} m/s" if speed is not None else "--", x + px(141), y, WHITE, 0.40)
    line((x + px(12), y + px(8)), (x + px(202), y + px(8)), (93, 75, 32), 4)
    if speed is not None:
        line((x + px(12), y + px(8)), (x + px(12 + 190 * min(speed / 20, 1)), y + px(8)), CYAN, 4)
    if stroke:
        label(f"CONTACT EST.   {stroke['contactPointHeightCm']:.0f} cm", x + px(12), m + px(249), AMBER, 0.40)

    y = h - m - px(62)
    panel(m, y, w - 2 * m, px(62))
    start, span = m + px(14), w - 2 * m - px(28)
    time_x = lambda ms: start + round(span * ms / hud["durationMs"])
    label(f"{playback_offset / 1000:05.2f}s  /  {hud['durationMs'] / 1000:.2f}s", start, y + px(17), WHITE, 0.42)
    legend = " | ".join(PHASE_LABELS.values())
    label(legend, w - m - px(335), y + px(17), MUTED, 0.42)
    rail = y + px(39)
    line((start, rail), (start + span, rail), (113, 97, 40), 2)
    for marker in hud["markers"]:
        mx = time_x(marker["offsetMs"])
        color = AMBER if marker["phase"] == "contact" else TEAL
        line((mx, rail - px(6)), (mx, rail + px(6)), color, 2)
    mark = time_x(playback_offset)
    cv2.circle(image, (mark, rail), px(5), CYAN, -1, cv2.LINE_AA)
    if phases:
        label("  /  ".join(PHASE_LABELS[p] for p in phases), start, y + px(56), AMBER, 0.36)
    return image


def render_frames(source, fps, duration, screenshot_times, export_video):
    previous = None
    index = 0
    for offset, image in source:
        if export_video and previous is not None:
            while (time := index * 1000 / fps) < duration and round(time) < offset:
                yield round(time), *previous, True
                index += 1
        if offset in screenshot_times:
            yield offset, offset, image, False
        previous = offset, image
    if export_video and previous is not None:
        while (time := index * 1000 / fps) < duration:
            yield min(round(time), duration - 1), *previous, True
            index += 1


def render(path, source_fps, hud, raw_frames, output, screenshots, open_video, video_frames):
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
    offsets = [frame["offsetMs"] for frame in hud["frames"]]
    arc = hud["swingArc"]
    arc_times = [point["offsetMs"] for point in arc]
    stroke_times = [s["phases"][0]["atMs"] for s in hud["strokes"]]
    contacts = [(s["phases"][1]["atMs"], s["swingPath"]) for s in hud["strokes"]]
    contacts = [(t, next(p for p in points if p["atMs"] == t)) for t, points in contacts]
    markers = defaultdict(list)
    for marker in hud["markers"]:
        markers[marker["offsetMs"]].append(marker["phase"])
    screenshot_times = {p["atMs"]: p["name"] for p in hud["strokes"][0]["phases"]} if screenshots else {}
    capture = open_video(path)
    writer = None
    try:
        source = video_frames(capture, source_fps, hud["durationMs"])
        for playback_offset, offset, image, export_frame in render_frames(
            source, source_fps, hud["durationMs"], screenshot_times, bool(output),
        ):
            source_h, source_w = image.shape[:2]
            factor = max(960 / source_w, 540 / source_h) if source_w / source_h > 0.95 else 540 / source_h
            factor = min(factor, 1920 / max(source_w, source_h))
            width, height = (max(2, round(n * factor / 2) * 2) for n in (source_w, source_h))
            image = cv2.resize(image, (width, height), interpolation=cv2.INTER_LINEAR)
            if export_frame and writer is None:
                writer = cv2.VideoWriter(str(output), cv2.VideoWriter_fourcc(*"mp4v"), source_fps, (width, height))
                if not writer.isOpened():
                    raise OSError("could not write overlay video")
            i = bisect_left(offsets, offset)
            if i == len(offsets) or (i > 0 and offset - offsets[i - 1] <= offsets[i] - offset):
                i -= 1
            frame = hud["frames"][i]
            s = bisect_left(stroke_times, offset + 1) - 1
            stroke = hud["strokes"][s] if s >= 0 and hud["strokes"][s]["phases"][-1]["atMs"] >= offset else None
            trail_start = max(offset - 650, stroke["phases"][0]["atMs"]) if stroke else offset
            trail = arc[bisect_left(arc_times, trail_start):bisect_left(arc_times, offset + 1)] if stroke else []
            nearest = min(contacts, key=lambda item: abs(item[0] - offset))
            overlay = draw(image, frame, raw_frames[i].confidence, hud, offset, stroke, trail, nearest, markers[offset],
                           playback_offset)
            if export_frame:
                writer.write(overlay)
            else:
                if not cv2.imwrite(str(screenshots / (screenshot_times[offset] + ".png")), overlay):
                    raise OSError("could not write overlay screenshot")
    finally:
        capture.release()
        if writer is not None:
            writer.release()
