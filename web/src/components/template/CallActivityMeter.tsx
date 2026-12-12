"use client";
import React, { useEffect, useRef } from "react";

export type MeterInput = { stream: MediaStream; gain: number };
const BINS = 20;

/** Observation only: the analysis graph never connects to an audio output and
 * never requests a new capture device. No signal samples leave this component. */
export function CallActivityMeter({ mode, sources, enabled }: {
  mode: "level" | "spectrum";
  sources: readonly MeterInput[];
  enabled: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let context: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let disposed = false;
    let removeVisibility = () => {};
    const reset = () => {
      el.dataset.signal = "false";
      el.style.setProperty("--mic-level", "0");
      for (const bar of el.children) (bar as HTMLElement).style.setProperty("--bin", "0");
    };
    reset();
    if (!enabled || !sources.some(input => input.gain > 0 && input.stream.getAudioTracks().some(track => track.readyState === "live"))) return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;

    const resume = () => {
      if (!disposed && !document.hidden && context?.state === "suspended") void context.resume().catch(() => {});
    };
    try {
      context = new AC();
      const seen = new Set<MediaStreamTrack>();
      const nodes = sources.flatMap(({ stream, gain }) => stream.getAudioTracks().flatMap(track => {
        if (gain <= 0 || !Number.isFinite(gain) || track.readyState !== "live" || seen.has(track)) return [];
        seen.add(track);
        const source = context!.createMediaStreamSource(new MediaStream([track]));
        const analyser = context!.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.65;
        source.connect(analyser);
        return [{ source, analyser, track, gain: Math.max(0, Math.min(1, gain)),
          time: new Float32Array(analyser.fftSize), freq: new Uint8Array(analyser.frequencyBinCount) }];
      }));
      const sample = () => {
        if (disposed || document.hidden || context?.state !== "running") { reset(); return; }
        let level = 0;
        const bins = new Float32Array(BINS);
        for (const { analyser, track, gain, time, freq } of nodes) {
          if (track.readyState !== "live" || !track.enabled || track.muted) continue;
          analyser.getFloatTimeDomainData(time);
          let squareSum = 0;
          for (const value of time) squareSum += value * value;
          const rms = Math.sqrt(squareSum / time.length) * gain;
          const strength = Math.max(0, Math.min(1, (rms - .012) * 5));
          level = Math.max(level, strength);
          if (mode !== "spectrum" || strength === 0) continue;
          analyser.getByteFrequencyData(freq);
          const hzPerBin = context.sampleRate / analyser.fftSize;
          for (let i = 0; i < BINS; i++) {
            // Log-spaced measured speech-frequency bands (no animated mock waveform).
            const low = Math.max(1, Math.floor(80 * Math.pow(75, i / BINS) / hzPerBin));
            const high = Math.min(freq.length, Math.max(low + 1, Math.ceil(80 * Math.pow(75, (i + 1) / BINS) / hzPerBin)));
            let peak = 0;
            for (let k = low; k < high; k++) peak = Math.max(peak, freq[k] / 255);
            bins[i] = Math.max(bins[i], peak * strength);
          }
        }
        el.style.setProperty("--mic-level", String(level));
        el.dataset.signal = String(mode === "level" ? level > .025 : bins.some(bin => bin > .025));
        if (mode === "spectrum") {
          for (let i = 0; i < el.children.length; i++) (el.children[i] as HTMLElement).style.setProperty("--bin", String(bins[i]));
        }
      };
      const startSampling = () => {
        if (document.hidden || timer !== undefined) return;
        timer = setInterval(sample, 80);
        sample();
      };
      const onVisibility = () => {
        if (document.hidden) {
          if (timer !== undefined) clearInterval(timer);
          timer = undefined;
          reset();
        } else {
          resume();
          startSampling();
        }
      };
      // The sampling timer is paused when the tab is hidden.
      document.addEventListener("visibilitychange", onVisibility);
      removeVisibility = () => document.removeEventListener("visibilitychange", onVisibility);
      startSampling();
      resume();
      document.addEventListener("pointerdown", resume, { capture: true, passive: true });
      // Touch activation is granted on pointerup; click is also the explicit
      // trusted activation path for keyboard/accessibility controls.
      document.addEventListener("click", resume, { capture: true, passive: true });
      document.addEventListener("keydown", resume, { capture: true, passive: true });
    } catch {
      reset();
    }
    return () => {
      disposed = true;
      if (timer !== undefined) clearInterval(timer);
      document.removeEventListener("pointerdown", resume, true);
      document.removeEventListener("click", resume, true);
      document.removeEventListener("keydown", resume, true);
      removeVisibility();
      if (context && context.state !== "closed") void context.close().catch(() => {});
      reset();
    };
  }, [enabled, mode, sources]);
  return <span ref={ref} className={mode === "level" ? "call-level" : "call-island-bars"} aria-hidden="true" data-signal="false" data-enabled={String(enabled)}>
    {mode === "spectrum" && Array.from({ length: BINS }, (_, i) => <i key={i}/>)}
  </span>;
}
