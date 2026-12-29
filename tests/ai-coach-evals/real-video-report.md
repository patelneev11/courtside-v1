# Local CV and Jarvis HUD: public-clip evaluation

**Source:** [Drive con pelota.ogv](https://commons.wikimedia.org/wiki/File:Drive_con_pelota.ogv), Dardo 86 7,
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). The demo adds the Courtside overlay
and does not preserve the source audio. The derivative visuals use the same license.

Earlier prototype visuals (not the current `cv_v1` renderer): [Overlay video](https://app.devin.ai/attachments/025bfc0d-9bb0-4d96-a9c1-bfe1da0fb387/jarvis-demo.mp4) ·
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
COURTSIDE_POSE_MODEL_PATH=/path/to/pre-provisioned/pose_landmarker_lite.task \
  python3 packages/ai-coach/python/pose_analyzer.py --video "$out/drive.ogv" \
  --render-hud "$out/overlay.mp4" --render-screenshots "$out/keyframes" > "$out/analysis.json"
```

## Observed results

MediaPipe Pose Landmarker Lite processed every frame of the 320×240, 30 fps, 19.00-second clip.
It returned visible COCO landmarks in **570/570 decoded frames**; mean retained-landmark confidence
was **96.52%**. The `cv_v1` projection contains 570 pose frames and 15 phase events. The render has
570 frames. Contact height, toss offset, kinetic-chain timing and racket speed were unavailable.

| Predicted stroke | Unit turn / contact / follow-through (s) | Visual contact estimate (s) | Shoulder / hip / knee / elbow / torso (°) at estimated contact |
| --- | --- | --- | --- |
| Volley | 1.267 / 1.367 / 1.467 | 1.33–1.37 | 11.40 / 10.95 / 41.41 / 148.03 / 5.64 |
| Forehand | 4.967 / 5.067 / 5.167 | 5.10–5.13 | 9.09 / 20.81 / 43.56 / 145.93 / 16.68 |
| Forehand | 8.800 / 8.900 / 9.000 | 8.90–8.93 | 1.96 / 22.33 / 42.26 / 158.54 / 17.99 |
| Forehand | 12.633 / 12.767 / 12.867 | 12.73–12.77 | 13.38 / 4.57 / 52.49 / 167.92 / 15.20 |
| Volley | 16.600 / 16.700 / 16.800 | 16.67–16.70 | 3.91 / 21.80 / 35.96 / 112.62 / 14.00 |

A visual pass identified five forehands. The analyzer found all five motion windows but mislabeled
two as volleys. The contact ranges are approximate manual readings from adjacent 30 fps images.
The second estimated contact preceded its visual range by about 33 ms; the others fell within their
reported ranges. The phase boundaries are based on wrist motion, not independently labeled.

After correcting the forward-axis sign, the weakest measured coaching cue on this clip was
follow-through duration, so the analyzer emitted `finish_swing`: “Let your swing finish smoothly
after contact.” For a stated injury the only allowed feedback is `injury_referral`.

## Limitations

This is one fixed-camera forehand clip, not a benchmark for other stroke types or filming conditions.
The pose confidence is not an accuracy estimate. Joint angles are based on model-estimated 3D body
landmarks, without motion-capture ground truth. The analyzer does not independently track the ball or
racket, so the wrist path is not a calibrated racket trajectory. Unit turn and follow-through labels refer to the detected motion
window, not necessarily to biomechanical onset or completion. The coaching cue has not been validated
by a coach; it is a movement prompt, not a diagnosis.
