# ZeroDelay — Controller Optimizer

A zero-build, no-dependency controller tuning studio for the browser. Built for PlayStation controllers: DualSense, DualSense Edge and DualShock 4.

## What it does

- **Controller connector** — a guided, device-aware sheet for iPhone/iPad, PC/Mac and Android. If a PlayStation controller is already paired by Bluetooth, just press the PS button once and the connector picks it up automatically; first-time pairing steps are included too.
- **L3 / R3 drift & jitter monitor** — an always-on resting scan for the left (L3) and right (R3) sticks. It separates **steady drift** (a constant center offset, flagged from 2% full-scale) from **jitter** (erratic electrical noise, flagged from 3% full-scale), labels each as mild, moderate or severe, shows whether your active profile already compensates it, and links straight to the Drift Eraser. Detection uses raw axes, so compensated issues are still reported.
- **Optimizer** — live per-frame stick output, poll-rate / sample-age / jitter / render-loop telemetry, radial deadzones, outer thresholds, anti-deadzone, response curves, trigger tuning, center-bias correction, presets, local auto-save and JSON export.
- **Auto-Tune** — guided 7-second calibration: 3 s rest capture finds center drift and noise, 4 s range pass maps stick and trigger travel, then applies bias correction and the tightest safe deadzone.
- **Drift Eraser** — a 27-second vibration-assisted routine:
  1. Baseline rest reading
  2. Maximum-drive opposing resonance waves on both motors
  3. Full-range guided sweeps with light rumble
  4. Strong snap-back pulses at the true center
  5. Settle and post-measurement, followed by automatic software bias correction and deadzone calibration
- **Input Lab** — raw axes, every button, analog trigger bars and timing diagnostics.
- **Apply & Guide** — copy-ready tuning summary plus steps for PS5 and PC.

## Notes

- ZeroDelay adds no smoothing, prediction or interpolation. Input is read and shaped directly in the animation-frame loop.
- Browser pages cannot change hardware polling or inject settings into a PS5 or PC driver. Use the generated numbers in your game, Steam Input or controller tool.
- Rumble uses `Gamepad.vibrationActuator.playEffect('dual-rumble', …)`. It is best supported in Chromium-based browsers; if rumble is unavailable, the Drift Eraser still runs the guided sweep and software calibration.
- Vibration can free a sticking wiper or reseat a spring, but it cannot repair worn-out stick hardware. Software compensation covers the rest.
- Profiles are stored in `localStorage` on the device. Nothing is uploaded.

## Run

Open `index.html` directly, or serve the folder with any static server. Connect a controller, press a button to wake it, and allow the browser to see it.
