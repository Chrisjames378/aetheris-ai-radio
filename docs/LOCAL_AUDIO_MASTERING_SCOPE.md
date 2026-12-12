# Aetheris local mastering: current scope and limitations

## Implemented local draft workflow

The Producer workspace creates a new WAV revision without changing the source track:

- Measures whole-track RMS level in dBFS, sample peak in dBFS and crest factor.
- Applies a linked-stereo, feed-forward soft-knee compressor before level normalisation.
- Default compressor: -24 dB threshold, 2.5:1 ratio, 10 ms attack, 120 ms release, 6 dB knee, 0 dB makeup gain.
- Records maximum and average compressor gain reduction.
- Targets -18 dBFS RMS after compression by default.
- Applies a maximum +12 dB final gain adjustment.
- Reduces final gain when needed to keep the sample peak at or below -1 dBFS.
- Preserves mono/stereo layout and source sample rate.
- Saves the result as a separate draft library version; source audio remains unchanged.
- Supports source audio up to 25 MiB and ten minutes, with a 100 MiB output WAV cap.

The compressor is a basic sample-domain envelope follower with linked stereo peak detection and a soft knee. It is not a broadcast mastering chain and has no look-ahead or oversampling.

## What this is not

- RMS dBFS is not integrated LUFS.
- It does not implement ITU-R BS.1770 / EBU R128 K-weighting, channel weighting or gating.
- The sample-peak ceiling is not an oversampled true-peak limiter and cannot guarantee inter-sample peak compliance.
- There is no look-ahead brickwall limiter, loudness-range control, spectral correction, stereo-width processing or dithering.
- It does not claim broadcast compliance or codec quality certification.

Keep all UI and provenance labels accurate. Never describe this output as “-18 LUFS”, “true-peak limited” or “broadcast compliant”.

## Next mastering stages

1. Implement a separately validated ITU-R BS.1770 / EBU R128 integrated loudness meter.
2. Add oversampled true-peak estimation and a look-ahead limiter with bounded latency.
3. Add compressor controls and visual gain-reduction metering.
4. Add loudness-range and stereo-correlation diagnostics.
5. Compare before/after analysis and keep every render as a non-destructive draft revision.
6. Validate decoded outputs and run physical OPPO A6x memory and playback tests before widening mobile limits.
