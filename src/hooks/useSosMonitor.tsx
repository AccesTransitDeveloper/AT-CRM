import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { sosApi, SosApiError } from "../lib/sosApi";
import type { SosAlert, SosFeed } from "../lib/sosTypes";
import { SosRingtone } from "../lib/sosRingtone";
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
  const audioRef = useRef<SosRingtone | null>(null);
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

  const enableAudio = useCallback(async (test = true) => {
    if (!audioRef.current) {
      audioRef.current = new SosRingtone(
        `${import.meta.env.BASE_URL}audio/sos-alarm-236420.mp3`,
        () => { setAudioReady(false); setAudioBlocked(true); }
      );
    }
    const loop = alertsRef.current.some(alert => alert.status === "new")
      && Date.now() >= snoozeRef.current;
    // Preview the actual MP3, including when enabling before the first alert.
    const played = await audioRef.current.play(loop);
    if (played) {
      setAudioReady(true);
      setAudioBlocked(false);
      if (!loop && !test) audioRef.current.stop();
    }
  }, []);

  const snooze = useCallback(() => {
    audioRef.current?.stop();
    setSnoozeUntil(Date.now() + 30_000);
  }, []);
  const newCount = alerts.filter(alert => alert.status === "new").length;

  useEffect(() => {
    const ringtone = audioRef.current;
    if (!ringtone) return;
    if (!audioReady || newCount === 0) {
      if (ringtone.audio.loop) ringtone.stop();
      return;
    }
    const remaining = snoozeUntil - Date.now();
    if (remaining > 0) {
      ringtone.stop();
      const timer = window.setTimeout(() => {
        if (alertsRef.current.some(alert => alert.status === "new")) void ringtone.play(true);
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    void ringtone.play(true);
  }, [audioReady, newCount, snoozeUntil]);

  useEffect(() => () => { audioRef.current?.destroy(); audioRef.current = null; }, []);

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
