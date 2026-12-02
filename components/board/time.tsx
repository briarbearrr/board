"use client";

import { useSyncExternalStore } from "react";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const listeners = new Set<() => void>();
let now: number | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  now = Date.now();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (timer === undefined) {
    timer = setInterval(tick, minute);
    tick();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
      now = null;
    }
  };
}

const getSnapshot = () => now;
const getServerSnapshot = () => null;

const relativeFormatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const tooltipFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

function formatRelativeTime(timestamp: number, currentTime: number) {
  // The shared clock can be up to a minute behind an edit that just completed.
  const delta = Math.min(0, timestamp - currentTime);
  const distance = Math.abs(delta);
  if (!Number.isFinite(currentTime) || timestamp - currentTime >= minute) return dateFormatter.format(timestamp);
  if (distance >= 7 * day) return dateFormatter.format(timestamp);
  if (distance >= day) return relativeFormatter.format(Math.trunc(delta / day), "day");
  if (distance >= hour) return relativeFormatter.format(Math.trunc(delta / hour), "hour");
  if (distance >= minute) return relativeFormatter.format(Math.trunc(delta / minute), "minute");
  return relativeFormatter.resolvedOptions().locale.startsWith("en")
    ? "just now"
    : relativeFormatter.format(0, "second");
}

export function BoardTime({ value, edited = false }: { value: string; edited?: boolean }) {
  const timestamp = Date.parse(value);
  const currentTime = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  if (!Number.isFinite(timestamp)) return <span>Date unavailable</span>;

  const dateTime = new Date(timestamp).toISOString();
  const prefix = edited ? "Edited " : "";
  const editTitle = edited ? `Edited ${dateTime}` : undefined;
  if (currentTime === null) {
    // Only the browser knows the viewer’s time zone.
    const fallback = dateTime.slice(0, 10);
    return <time dateTime={dateTime} title={editTitle}>{prefix}{fallback}</time>;
  }

  return <time dateTime={dateTime} title={editTitle ?? tooltipFormatter.format(timestamp)}>
    {prefix}{formatRelativeTime(timestamp, currentTime)}
  </time>;
}
