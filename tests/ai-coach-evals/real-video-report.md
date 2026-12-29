# Local CV and Jarvis HUD: public-clip evaluation

**Source:** [Drive con pelota.ogv](https://commons.wikimedia.org/wiki/File:Drive_con_pelota.ogv), Dardo 86 7,
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). The demo adds the Courtside overlay
and does not preserve the source audio. The derivative visuals use the same license.

[Overlay video](https://app.devin.ai/attachments/025bfc0d-9bb0-4d96-a9c1-bfe1da0fb387/jarvis-demo.mp4) ·
[Unit turn](https://app.devin.ai/attachments/a5fadf4f-c6f6-4c30-97b7-0a1738e15260/unit_turn.png) ·
[Contact](https://app.devin.ai/attachments/e76e3889-ba96-4d74-ac65-7a3c66b38d30/contact.png) ·
[Follow-through](https://app.devin.ai/attachments/2b1b13b1-0efc-4d6d-b8db-f44d94b62185/follow_through.png)

## Reproduce

Install the Python dependencies in `packages/ai-coach/python/requirements.txt`. Run from the repo root
and store both the source and outputs outside the checkout:

```sh
mkdir -p "$HOME/courtside-hud-eval"
out="$HOME/courtside-hud-eval"
curl -fL https://upload.wikimedia.org/wikipedia/commons/c/c2/Drive_con_pelota.ogv -o "$out/drive.ogv"
python3 packages/ai-coach/python/pose_analyzer.py --video "$out/drive.ogv" \
  --render-hud "$out/overlay.mp4" --render-screenshots "$out/keyframes" > "$out/analysis.json"
```

## Observed results

MediaPipe Pose Landmarker Lite ran at 15 samples/s on the 320×240, 30 fps, 19.00-second clip. It returned
visible pose points in **285/285 sampled frames**; mean retained-landmark confidence was **93.78%**.
The frame-synced projection contained 285 frames and 15 phase markers. The render has 570 frames.

| Stroke | Unit turn / contact / follow-through (s) | Visual contact estimate (s) | Shoulder / hip / knee / elbow / torso (°) at estimated contact | Estimated height (cm) | Estimated speed (m/s) |
| --- | --- | --- | --- | ---: | ---: |
| Forehand 1 | 1.067 / 1.333 / 1.467 | 1.33–1.37 | 11.60 / 26.67 / 23.40 / 149.75 / 13.27 | 46.84 | 16.17 |
| Forehand 2 | 4.933 / 5.067 / 5.200 | 5.10–5.13 | 8.78 / 20.72 / 46.66 / 145.39 / 16.20 | 54.64 | 16.02 |
| Forehand 3 | 8.600 / 8.867 / 9.000 | 8.90–8.93 | 13.03 / 29.93 / 44.51 / 151.52 / 24.31 | 18.78 | 14.85 |
| Forehand 4 | 12.467 / 12.733 / 12.867 | 12.73–12.77 | 7.58 / 15.92 / 27.74 / 146.49 / 21.38 | 39.19 | 13.53 |
| Forehand 5 | 16.400 / 16.667 / 16.800 | 16.67–16.70 | 18.74 / 29.07 / 43.66 / 135.76 / 16.95 | 68.24 | 12.76 |

A visual pass on the source identified five forehands; the analyzer found all five, with no extra
stroke in this clip. The contact ranges are approximate manual readings from adjacent 30 fps images,
looking for racket/ball proximity and direction change. All five estimates were within about one
15 fps sample of those ranges. The phase boundaries are speed-derived, not independently labeled.

After correcting the forward-axis sign, the weakest measured coaching cue on this clip was
follow-through duration, so the analyzer emitted `finish_swing`: “Let your swing finish smoothly
after contact.” For a stated injury the only allowed feedback is `injury_referral`.

## Limitations

This is one fixed-camera forehand clip, not a benchmark for other stroke types or filming conditions.
The pose confidence is not an accuracy estimate. Joint angles are based on model-estimated 3D body
landmarks, without motion-capture ground truth. The analyzer does not see ball or racket independently:
the contact reticle and speed can diverge from the real racket, and the body-scaled height/speed are
not calibrated physical measurements. Unit turn and follow-through labels refer to the detected motion
window, not necessarily to biomechanical onset or completion. The coaching cue has not been validated
by a coach; it is a movement prompt, not a diagnosis.
