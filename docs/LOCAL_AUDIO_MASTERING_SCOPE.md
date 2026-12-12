# Aetheris local mastering: current scope and limitations

## Implemented

The Producer workspace can create a separate WAV revision using local PCM processing:

- Measures whole-track RMS level in dBFS, sample peak in dBFS and crest factor.
- Targets -18 dBFS RMS by default.
- Applies a maximum +12 dB requested gain.
- Reduces gain when needed to keep the sample peak at or below -1 dBFS.
- Preserves mono/stereo layout and source sample rate.
- Does not overwrite the source; the result is saved as a new draft library version.
- Supports source audio up to 25 MiB and ten minutes, with a 100 MiB output WAV cap.

## What this is not

This is basic RMS normalisation, not standards-compliant programme loudness mastering.

- It does not calculate integrated LUFS under ITU-R BS.1770 / EBU R128.
- It does not implement K-weighting, channel weighting or gated loudness measurement.
- It does not include a compressor, look-ahead limiter, oversampled true-peak limiter or loudness-range control.
- A sample-peak ceiling is not a guarantee that reconstructed inter-sample peaks remain below the ceiling.
- It does not perform spectral correction, stereo image processing, dithering or codec quality validation.

The UI and provenance must continue to describe this accurately. Do not label this output “broadcast compliant”, “-18 LUFS” or “true-peak limited”.

## Next mastering stages

1. Implement a separately tested ITU-R BS.1770 / EBU R128 integrated loudness meter.
2. Add oversampled true-peak estimation and a look-ahead limiter with bounded latency.
3. Add a controlled compressor with threshold, ratio, attack, release and knee controls.
4. Add loudness-range and stereo correlation diagnostics.
5. Compare before/after analysis and keep every render as a non-destructive draft revision.
6. Validate decoded outputs and run physical OPPO A6x memory and playback tests before widening mobile limits.
