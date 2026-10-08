import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { sosApi, SosApiError } from "../lib/sosApi";
import type { SosAlert, SosFeed } from "../lib/sosTypes";
import { useTranslation } from "../lib/i18n";

type ConnectionState = "connecting" | "connected" | "offline" | "error";
interface SosMonitorValue {
  alerts: SosAlert[];
  connection: ConnectionState;
  error: string | null;
  lastSuccess: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
  connect: () => Promise<void>;
  applyAlert: (alert: SosAlert) => void;
  audioReady: boolean;
  audioBlocked: boolean;
  enableAudio: (test?: boolean) => Promise<void>;
  snoozeUntil: number;
  snooze: () => void;
  newCount: number;
  authRequired: boolean;
}

const SosMonitorContext = createContext<SosMonitorValue | null>(null);

export function SosMonitorProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [alerts, setAlerts] = useState<SosAlert[]>([]);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [errorState, setErrorState] = useState<{ key: string; params?: Record<string, string | number> } | null>(null);
  const [lastSuccess, setLastSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [snoozeUntil, setSnoozeUntil] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const activeRequestRef = useRef<Promise<void> | null>(null);
  const revisionRef = useRef(new Map<string, SosAlert>());
  const audioRef = useRef<AudioContext | null>(null);
  const alertsRef = useRef(alerts);
  const snoozeRef = useRef(snoozeUntil);
  alertsRef.current = alerts;
  snoozeRef.current = snoozeUntil;

  const acceptFeed = useCallback((feed: SosFeed) => {
    const serverTime = Date.parse(feed.serverTime);
    const incomingIds = new Set(feed.alerts.map(alert => alert.id));
    const merged: SosAlert[] = [];
    for (const incoming of feed.alerts) {
      const known = revisionRef.current.get(incoming.id);
      const knownResolutionWins = known?.status === "resolved"
        && incoming.status !== "resolved"
        && known.revision >= incoming.revision;
      if (known && (known.revision > incoming.revision || knownResolutionWins)) {
        if (known.status !== "resolved") merged.push(known);
        continue;
      }
      revisionRef.current.set(incoming.id, incoming);
      if (incoming.status !== "resolved") merged.push(incoming);
    }

    // A response may have been requested before a newer alert was created or updated.
    // Keep that newer local snapshot until a feed at/after its updatedAt confirms it.
    for (const [id, latest] of revisionRef.current) {
      if (incomingIds.has(id) || latest.status === "resolved") continue;
      if (Number.isFinite(serverTime) && Date.parse(latest.updatedAt) > serverTime) merged.push(latest);
    }
    alertsRef.current = merged;
    setAlerts(merged);
    setConnection("connected");
    setAuthRequired(false);
    setErrorState(null);
    setLastSuccess(feed.serverTime);
  }, []);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setConnection("offline");
      setErrorState({ key: "sos.feedConnectionLost" });
      return;
    }
    inFlightRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const request = (async () => {
      try {
        const feed = await sosApi.list("active", controller.signal);
        acceptFeed(feed);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (typeof navigator !== "undefined" && !navigator.onLine) setConnection("offline");
        else setConnection("error");
        const status = cause instanceof SosApiError ? cause.status : 0;
        if (status === 401) {
          setAuthRequired(true);
          revisionRef.current.clear();
          alertsRef.current = [];
          setAlerts([]);
        }
        setErrorState(status === 401
          ? { key: "sos.authExpired" }
          : { key: "sos.feedFetchFailed" });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        inFlightRef.current = false;
        activeRequestRef.current = null;
      }
    })();
    activeRequestRef.current = request;
    await request;
  }, [acceptFeed]);

  const connect = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setErrorState(null);
    if (inFlightRef.current) {
      abortRef.current?.abort();
      await activeRequestRef.current;
    }
    inFlightRef.current = true;
    const request = (async () => {
      try {
        const feed = await sosApi.connect();
        acceptFeed(feed);
      } catch {
        setConnection("error");
        setErrorState({ key: "sos.connectFailed" });
      } finally {
        inFlightRef.current = false;
        activeRequestRef.current = null;
      }
    })();
    activeRequestRef.current = request;
    try {
      await request;
    } finally {
      setBusy(false);
    }
  }, [acceptFeed, busy]);

  const applyAlert = useCallback((alert: SosAlert) => {
    revisionRef.current.set(alert.id, alert);
    const next = alert.status === "resolved"
      ? alertsRef.current.filter(item => item.id !== alert.id)
      : [alert, ...alertsRef.current.filter(item => item.id !== alert.id)];
    alertsRef.current = next;
    setAlerts(next);
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    const onFocus = () => { void refresh(); };
    const onOnline = () => { setConnection("connecting"); void refresh(); };
    const onOffline = () => {
      setConnection("offline");
      setErrorState({ key: "sos.feedConnectionLost" });
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.clearInterval(timer);
      abortRef.current?.abort();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refresh]);

  const playPattern = useCallback((test = false) => {
    const context = audioRef.current;
    if (!context || context.state !== "running") {
      setAudioReady(false);
      setAudioBlocked(true);
      return;
    }
    const startAt = context.currentTime + 0.015;
    const notes = test ? [880, 660] : [880, 660, 880];
    notes.forEach((frequency, index) => {
      const start = startAt + index * 0.24;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    });
  }, []);

  const enableAudio = useCallback(async (test = true) => {
    try {
      let context = audioRef.current;
      if (!context || context.state === "closed") {
        const AudioContextConstructor = window.AudioContext
          ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextConstructor) throw new Error("Web Audio is not available in this browser.");
        context = new AudioContextConstructor();
        audioRef.current = context;
        const created = context;
        context.addEventListener("statechange", () => {
          if (audioRef.current !== created) return;
          const running = created.state === "running";
          setAudioReady(Boolean(running));
          setAudioBlocked(!running);
        });
      }
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          context.resume(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Browser audio unlock timed out")), 4000);
          })
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      if (context.state !== "running") throw new Error("Browser audio remains suspended.");
      setAudioReady(true);
      setAudioBlocked(false);
      if (test) playPattern(true);
    } catch {
      setAudioReady(false);
      setAudioBlocked(true);
    }
  }, [playPattern]);

  const snooze = useCallback(() => setSnoozeUntil(Date.now() + 30_000), []);
  const newCount = alerts.filter(alert => alert.status === "new").length;

  useEffect(() => {
    if (!audioReady || newCount === 0) return;
    if (Date.now() >= snoozeUntil) playPattern(false);
    const timer = window.setInterval(() => {
      if (Date.now() >= snoozeRef.current && alertsRef.current.some(alert => alert.status === "new")) {
        playPattern(false);
      }
    }, 2800);
    return () => window.clearInterval(timer);
  }, [audioReady, newCount, playPattern, snoozeUntil]);

  useEffect(() => () => { void audioRef.current?.close(); }, []);

  const value = useMemo(() => ({
    alerts, connection, error: errorState ? t(errorState.key, errorState.params) : null, lastSuccess, busy, refresh, connect, applyAlert,
    audioReady, audioBlocked, enableAudio, snoozeUntil, snooze, newCount, authRequired
  }), [alerts, connection, errorState, t, lastSuccess, busy, refresh, connect, applyAlert, audioReady, audioBlocked, enableAudio, snoozeUntil, snooze, newCount, authRequired]);

  return <SosMonitorContext.Provider value={value}>{children}</SosMonitorContext.Provider>;
}

export function useSosMonitor() {
  const context = useContext(SosMonitorContext);
  if (!context) throw new Error("useSosMonitor must be used inside SosMonitorProvider");
  return context;
}
