import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, Bell, Check, ChevronRight, Clock3, MapPin, Phone, Radio, RefreshCw, ShieldAlert, Siren, UserRound, Volume2, X } from "lucide-react";
import { sosApi, SosApiError } from "../../lib/sosApi";
import type { SosAlert, SosFeed, SosLocation, SosPosition } from "../../lib/sosTypes";
import type { UserRole } from "../../types";
import { useSosMonitor } from "../../hooks/useSosMonitor";
import { useTranslation } from "../../lib/i18n";

interface SosCenterProps {
  currentRole: UserRole;
  focused?: boolean;
  onClose?: () => void;
}

const roleTranslation: Record<UserRole, string> = {
  admin: "roles.admin.label", dispatcher: "roles.dispatcher.label", driver_manager: "roles.driver_manager.label",
  support: "roles.support.label", finance: "roles.finance.label"
};
const tripStatusTranslation: Record<string, string> = {
  active: "sos.tripStatusActive", accepted: "sos.tripStatusAccepted", cancelled: "sos.tripStatusCancelled",
  canceled: "sos.tripStatusCancelled", completed: "sos.tripStatusCompleted", in_progress: "sos.tripStatusInProgress",
  pending: "sos.tripStatusPending", requested: "sos.tripStatusRequested", scheduled: "sos.tripStatusScheduled"
};
const dateTime = (value: string | null | undefined, language: string, fallback: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString(language === "ru" ? "ru-RU" : "en-US", { dateStyle: "medium", timeStyle: "short" })
  : fallback;
const money = (amount: number | undefined, currency: string | undefined, language: string, fallback: string) => typeof amount === "number"
  ? new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en-US", { style: "currency", currency: currency || "USD" }).format(amount)
  : fallback;
const mapHref = (location: SosLocation | SosPosition) => `https://www.google.com/maps?q=${encodeURIComponent(`${location.latitude},${location.longitude}`)}`;

function GpsBlock({ userType, position, now }: { userType: string; position?: SosPosition; now: number }) {
  const { t, language } = useTranslation();
  const translatedUser = t(userType === "driver" ? "sos.driver" : "sos.passenger");
  if (!position) return <div className="rounded-lg border border-dashed border-slate-700 p-3">
    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{t("sos.liveGps", { label: translatedUser })}</p>
    <p className="mt-1 text-xs font-semibold text-amber-200">{t("sos.noLocation")}</p>
    <p className="mt-1 text-[10px] text-slate-500">{t("sos.noLocationExplanation", { userType: translatedUser })}</p>
  </div>;
  const age = Math.max(now - Date.parse(position.receivedAt), now - Date.parse(position.capturedAt));
  const stale = !Number.isFinite(age) || age > 30_000;
  return <div className="rounded-lg border border-slate-700 bg-slate-950/25 p-3">
    <div className="flex items-start justify-between gap-2">
      <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{t("sos.liveGps", { label: translatedUser })}</p>
        <p className="sos-mono mt-1 text-xs font-semibold text-slate-100">{position.latitude.toFixed(6)}, {position.longitude.toFixed(6)}</p>
      </div>
      <span className={`rounded px-1.5 py-1 text-[9px] font-bold uppercase tracking-wide ${stale ? "bg-amber-400/10 text-amber-200" : "bg-emerald-400/10 text-emerald-200"}`}>{stale ? t("sos.stale30") : t("sos.current")}</span>
    </div>
    <p className="mt-1 text-[10px] text-slate-500">{t("sos.received", { time: dateTime(position.receivedAt, language, t("sos.notRecorded")) })} · {t("sos.captured", { time: dateTime(position.capturedAt, language, t("sos.notRecorded")) })}{position.accuracyMeters !== undefined ? ` · ${t("sos.accuracy", { meters: position.accuracyMeters })}` : ""}</p>
    <a data-testid={`link-sos-${userType}-live-map`} className="sos-focus mt-2 inline-flex items-center gap-1 text-[10px] font-semibold text-[#93d7bd] hover:text-white" href={mapHref(position)} target="_blank" rel="noreferrer">
      <MapPin size={11} /> {t("sos.openReportedMap")} <ArrowUpRight size={10} />
    </a>
  </div>;
}

function Contact({ title, person, contactId }: { title: string; person: SosAlert["trip"]["passenger"]; contactId: "passenger" | "driver" }) {
  const { t } = useTranslation();
  return <div className="rounded-lg bg-slate-950/30 p-3">
    <p className="text-[9px] font-bold uppercase tracking-[.14em] text-slate-500">{title}</p>
    <p className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-slate-100"><UserRound size={12} className="text-slate-400" />{person.name || t("sos.nameNotRecorded")}</p>
    {person.phone ? <a data-testid={`link-sos-${contactId}-phone`} className="sos-focus mt-1.5 inline-flex items-center gap-1.5 text-xs text-[#93d7bd]" href={`tel:${person.phone}`}><Phone size={12} />{person.phone}</a> : <p className="mt-1.5 text-[10px] text-slate-500">{t("sos.noTelephone")}</p>}
    {person.alternatePhone && <a data-testid={`link-sos-${contactId}-alternate-phone`} className="sos-focus mt-1 block pl-5 text-[10px] text-slate-400" href={`tel:${person.alternatePhone}`}>{t("sos.alternate", { phone: person.alternatePhone })}</a>}
    {person.email && <p className="mt-1 break-all text-[10px] text-slate-500">{person.email}</p>}
  </div>;
}

function AlertDetails({ alert, currentRole, draft, onDraftChange, assignedTo, onAssignedChange, onUpdated, onConflict }: {
  alert: SosAlert;
  currentRole: UserRole;
  draft: string;
  onDraftChange: (value: string) => void;
  assignedTo: string;
  onAssignedChange: (value: string) => void;
  onUpdated: (alert: SosAlert) => void;
  onConflict: () => Promise<void>;
}) {
  const { t, language } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success" | "conflict"; key: string; params?: Record<string, string | number> } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const submit = async (status: "acknowledged" | "resolved") => {
    if (status === "resolved" && !draft.trim()) {
      setMessage({ kind: "error", key: "sos.resolvingNeedsNote" });
      return;
    }
    if (!assignedTo.trim()) {
      setMessage({ kind: "error", key: "sos.assignmentRequired" });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const updated = await sosApi.update(alert.id, {
        status,
        assignedTo: assignedTo.trim(),
        expectedRevision: alert.revision,
        ...(status === "resolved" ? { dispatcherNote: draft.trim() } : {})
      });
      onUpdated(updated);
      setMessage({ kind: "success", key: status === "acknowledged" ? "sos.acknowledgedSuccess" : "sos.resolvedSuccess" });
    } catch (cause) {
      if (cause instanceof SosApiError && cause.status === 409) {
        await onConflict();
        setMessage({ kind: "conflict", key: "sos.conflictDraftPreserved" });
      } else {
        setMessage({ kind: "error", key: "sos.updateFailed" });
      }
    } finally {
      setSaving(false);
    }
  };

  const trip = alert.trip;
  const caller = alert.callerType === "driver" ? trip.driver : trip.passenger;
  const vehicle = trip.vehicle;
  const tripStatusKey = tripStatusTranslation[trip.status.trim().toLowerCase().replace(/[\s-]+/g, "_")];
  const tripStatusText = tripStatusKey ? t(tripStatusKey) : trip.status;
  const statusText = t(alert.status === "new" ? "sos.statusNew" : alert.status === "acknowledged" ? "sos.statusAcknowledged" : "sos.statusResolved");
  const callerTypeText = t(alert.callerType === "driver" ? "sos.callerTypeDriver" : "sos.callerTypePassenger");
  const fallback = t("sos.notRecorded");
  return <article className="min-w-0 rounded-xl border border-slate-700/90 bg-[#111c22]/85">
    <header className="border-b border-slate-700/80 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[9px] font-bold uppercase tracking-wider ${alert.status === "new" ? "bg-[#ff705d]/15 text-[#ff988a]" : alert.status === "acknowledged" ? "bg-amber-300/10 text-amber-200" : "bg-slate-700 text-slate-300"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${alert.status === "new" ? "bg-[#ff705d] sos-pulse" : alert.status === "acknowledged" ? "bg-amber-300" : "bg-slate-400"}`} />{statusText}
            </span>
            <span className="sos-mono text-[10px] text-slate-500">SOS {alert.id}</span>
            <span className="sos-mono text-[10px] text-slate-600">{t("sos.revisionShort")} {alert.revision}</span>
          </div>
          <h3 className="mt-2 text-lg font-semibold leading-tight text-slate-50">{alert.reason || t("sos.emergencyRequest")}</h3>
          <p className="mt-1 text-[11px] text-slate-400">{t("sos.triggeredUpdated", { created: dateTime(alert.createdAt, language, fallback), updated: dateTime(alert.updatedAt, language, fallback) })}</p>
        </div>
        <div className="rounded-lg border border-slate-700 px-3 py-2 text-right">
          <p className="text-[9px] uppercase tracking-wider text-slate-500">{t("sos.tripReference")}</p>
          <p className="sos-mono mt-1 text-xs font-bold text-[#f2c879]">{trip.tripNumber || trip.id}</p>
        </div>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <div className="rounded-lg bg-[#ff705d]/[.08] p-3">
          <p className="text-[9px] font-bold uppercase tracking-[.14em] text-[#ff9b8f]">{t("sos.callerIdentity", { type: callerTypeText })}</p>
          <p className="mt-1 text-sm font-semibold text-slate-100">{caller.name || t("sos.nameNotRecorded")}</p>
          <p className="sos-mono mt-0.5 text-[10px] text-slate-400">{alert.callerId}</p>
          {caller.phone && <a data-testid="link-sos-caller-phone" href={`tel:${caller.phone}`} className="sos-focus mt-2 inline-flex items-center gap-1 text-xs text-[#93d7bd]"><Phone size={12} />{caller.phone}</a>}
        </div>
        <div className="rounded-lg bg-slate-950/30 p-3">
          <p className="text-[9px] font-bold uppercase tracking-[.14em] text-slate-500">{t("sos.requestRecord")}</p>
          <p className="sos-mono mt-1 break-all text-xs text-slate-200">{alert.requestId}</p>
          <p className="mt-1 text-[10px] text-slate-500">{t("sos.tripId", { id: alert.tripId })} · {tripStatusText}</p>
        </div>
      </div>
    </header>

    <div className="space-y-4 p-4 sm:p-5">
      <section>
        <h4 className="mb-2 text-[10px] font-bold uppercase tracking-[.16em] text-slate-400">{t("sos.reportedPositions")}</h4>
        <div className="grid gap-2 sm:grid-cols-2">
          <GpsBlock userType="driver" position={alert.locations.driver} now={now} />
          <GpsBlock userType="passenger" position={alert.locations.passenger} now={now} />
        </div>
      </section>

      <section>
        <h4 className="mb-2 text-[10px] font-bold uppercase tracking-[.16em] text-slate-400">{t("sos.tripSnapshot", { id: trip.id })}</h4>
        <div className="grid gap-2 sm:grid-cols-2">
          <Contact title={t("sos.passenger")} person={trip.passenger} contactId="passenger" />
          <Contact title={t("sos.driver")} person={trip.driver} contactId="driver" />
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg border-l-2 border-[#93d7bd] bg-slate-950/30 p-3">
            <p className="text-[9px] font-bold uppercase tracking-wider text-[#93d7bd]">{t("sos.pickupAddress")}</p>
            <p className="mt-1 text-xs text-slate-100">{trip.pickupAddress || fallback}</p>
            {trip.pickupLocation && <a data-testid="link-sos-pickup-map" className="sos-focus mt-2 inline-flex items-center gap-1 text-[10px] text-[#93d7bd]" target="_blank" rel="noreferrer" href={mapHref(trip.pickupLocation)}><MapPin size={11} />{t("sos.openPickupMap")}</a>}
          </div>
          <div className="rounded-lg border-l-2 border-[#ff705d] bg-slate-950/30 p-3">
            <p className="text-[9px] font-bold uppercase tracking-wider text-[#ff988a]">{t("sos.dropoffAddress")}</p>
            <p className="mt-1 text-xs text-slate-100">{trip.dropoffAddress || fallback}</p>
            {trip.dropoffLocation && <a data-testid="link-sos-dropoff-map" className="sos-focus mt-2 inline-flex items-center gap-1 text-[10px] text-[#ff988a]" target="_blank" rel="noreferrer" href={mapHref(trip.dropoffLocation)}><MapPin size={11} />{t("sos.openDropoffMap")}</a>}
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Snapshot label={t("sos.schedule")} value={dateTime(trip.scheduledAt, language, fallback)} />
          <Snapshot label={t("sos.started")} value={dateTime(trip.startedAt, language, fallback)} />
          <Snapshot label={t("sos.fare")} value={money(trip.fareAmount, trip.currency, language, fallback)} />
          <Snapshot label={t("sos.vehicle")} value={[vehicle?.makeModel, vehicle?.type, vehicle?.plate && t("sos.vehiclePlate", { plate: vehicle.plate }), vehicle?.tlcLicenseNumber && t("sos.vehicleTlc", { license: vehicle.tlcLicenseNumber })].filter(Boolean).join(" · ") || fallback} />
        </div>
        {trip.notes && <div className="mt-2 rounded-lg border border-slate-700 bg-slate-950/30 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">{t("sos.tripNotes")}</p><p className="mt-1 whitespace-pre-wrap text-xs text-slate-200">{trip.notes}</p></div>}
        {trip.details && <details className="mt-2 rounded-lg border border-slate-700 bg-slate-950/30 p-3">
          <summary className="sos-focus cursor-pointer text-[10px] font-bold uppercase tracking-wider text-slate-400">{t("sos.additionalTripDetails")}</summary>
          <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words text-[10px] leading-relaxed text-slate-300">{JSON.stringify(trip.details, null, 2)}</pre>
        </details>}
      </section>

      <section className="rounded-xl border border-slate-700 bg-[#19262d] p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h4 className="text-xs font-bold text-slate-100">{t("sos.dispatcherActions")}</h4>
            <p className="mt-1 text-[10px] text-slate-400">{t("sos.roleOnlyPresentation", { workspace: t(roleTranslation[currentRole]) })}</p>
          </div>
          <span className="rounded bg-slate-900 px-2 py-1 text-[9px] text-slate-500">{t("sos.expectedRevision", { revision: alert.revision })}</span>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-[10px] font-semibold text-slate-400">{t("sos.assignedDispatcher")}
            <input data-testid="input-sos-assigned-to" required aria-required="true" value={assignedTo} onChange={event => onAssignedChange(event.target.value)} placeholder={t("sos.dispatcherNamePlaceholder")} className="sos-focus mt-1 block min-h-10 w-full rounded-lg border border-slate-600 bg-slate-950 px-3 text-xs text-slate-100 placeholder:text-slate-600" />
          </label>
          <label className="text-[10px] font-semibold text-slate-400 sm:row-span-2">{t("sos.dispatcherNote")} {alert.status === "acknowledged" && <span className="text-amber-200">{t("sos.requiredToResolve")}</span>}
            <textarea data-testid="input-sos-dispatcher-note" value={draft} onChange={event => onDraftChange(event.target.value)} rows={3} placeholder={t("sos.notePlaceholder")} className="sos-focus mt-1 block min-h-[78px] w-full resize-y rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-600" />
          </label>
          {message && <p role={message.kind === "error" || message.kind === "conflict" ? "alert" : "status"} className={`rounded-lg p-2 text-[10px] sm:col-start-1 ${message.kind === "success" ? "bg-emerald-500/10 text-emerald-200" : message.kind === "conflict" ? "bg-amber-400/10 text-amber-100" : "bg-red-500/10 text-red-200"}`}>{t(message.key, message.params)}</p>}
          <div className="flex flex-wrap items-start gap-2 sm:col-start-1">
            {alert.status === "new" && <button data-testid="button-acknowledge-sos" type="button" disabled={saving || !assignedTo.trim()} onClick={() => void submit("acknowledged")} className="sos-focus inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f2c879] px-3.5 text-xs font-bold text-[#1c2629] hover:bg-[#f7d99d] disabled:opacity-50">
              {saving ? <RefreshCw size={13} className="animate-spin" /> : <Check size={13} />} {t("sos.acknowledgeAssign")}
            </button>}
            {alert.status === "acknowledged" && <button data-testid="button-resolve-sos" type="button" disabled={saving || !assignedTo.trim() || !draft.trim()} onClick={() => void submit("resolved")} className="sos-focus inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#93d7bd] px-3.5 text-xs font-bold text-[#152821] hover:bg-[#b1e7d1] disabled:opacity-50">
              {saving ? <RefreshCw size={13} className="animate-spin" /> : <Check size={13} />} {t("sos.resolveWithNote")}
            </button>}
            {alert.status === "resolved" && <span className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-600 px-3 text-xs text-slate-400"><Check size={13} />{t("sos.resolvedAt", { time: dateTime(alert.resolvedAt, language, fallback) })}</span>}
          </div>
        </div>
      </section>
    </div>
  </article>;
}

function Snapshot({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-lg bg-slate-950/30 p-2.5"><p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1 break-words text-[10px] leading-relaxed text-slate-200">{value}</p></div>;
}

export function SosCenter({ currentRole, focused = false, onClose }: SosCenterProps) {
  const { alerts, connection, error, lastSuccess, refresh, applyAlert, audioReady, enableAudio, authRequired } = useSosMonitor();
  const { t, language } = useTranslation();
  const [view, setView] = useState<"active" | "history">("active");
  const [history, setHistory] = useState<SosAlert[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<{ key: string; params?: Record<string, string | number> } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const historyAbortRef = useRef<AbortController | null>(null);
  const historyLatestRef = useRef(new Map<string, SosAlert>());
  useEffect(() => {
    if (!authRequired) return;
    historyAbortRef.current?.abort();
    historyLatestRef.current.clear();
    setHistory([]);
    setDrafts({});
    setAssignments({});
    setSelectedId(null);
    setView("active");
  }, [authRequired]);
  const activeAlerts = useMemo(() => alerts.filter(alert => alert.status !== "resolved"), [alerts]);
  const list = view === "active" ? activeAlerts : history;
  const selected = list.find(alert => alert.id === selectedId)
    || (view === "active" ? activeAlerts[0] : history[0])
    || null;

  useEffect(() => {
    if (!selected && selectedId) setSelectedId(null);
  }, [selected, selectedId]);

  const loadHistory = async () => {
    historyAbortRef.current?.abort();
    setHistoryBusy(true);
    setHistoryError(null);
    const controller = new AbortController();
    historyAbortRef.current = controller;
    try {
      const feed: SosFeed = await sosApi.list("all", controller.signal);
      const serverTime = Date.parse(feed.serverTime);
      const incomingIds = new Set(feed.alerts.map(alert => alert.id));
      const merged: SosAlert[] = [];
      for (const incoming of feed.alerts) {
        const known = historyLatestRef.current.get(incoming.id);
        const knownResolutionWins = known?.status === "resolved"
          && incoming.status !== "resolved"
          && known.revision >= incoming.revision;
        if (known && (known.revision > incoming.revision || knownResolutionWins)) {
          merged.push(known);
          continue;
        }
        historyLatestRef.current.set(incoming.id, incoming);
        merged.push(incoming);
      }
      for (const [id, known] of historyLatestRef.current) {
        if (!incomingIds.has(id) && Number.isFinite(serverTime) && Date.parse(known.updatedAt) > serverTime) merged.push(known);
      }
      setHistory(merged);
      if (merged.length && !selectedId) setSelectedId(merged[0].id);
    } catch {
      if (!controller.signal.aborted) setHistoryError({ key: "sos.historyLoadFailed" });
    } finally {
      if (historyAbortRef.current === controller) {
        historyAbortRef.current = null;
        setHistoryBusy(false);
      }
    }
  };
  useEffect(() => () => historyAbortRef.current?.abort(), []);

  const chooseView = (next: "active" | "history") => {
    setView(next);
    if (next === "history" && history.length === 0) void loadHistory();
    if (next === "active") setSelectedId(null);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    if (view === "history") await loadHistory();
    await refresh();
    setRefreshing(false);
  };
  const handleUpdated = (updated: SosAlert) => {
    applyAlert(updated);
    historyLatestRef.current.set(updated.id, updated);
    setHistory(current => current.map(alert => alert.id === updated.id ? updated : alert));
    if (updated.status === "acknowledged") {
      setAssignments(current => ({ ...current, [updated.id]: updated.assignedTo }));
      setDrafts(current => ({ ...current, [updated.id]: current[updated.id] ?? updated.dispatcherNote ?? "" }));
    }
    if (updated.status === "resolved" && view === "active") setSelectedId(null);
  };
  const fallback = t("sos.notRecorded");
  const connectionLabel = connection === "connected" ? t("sos.receiving") : connection === "connecting" ? t("sos.connecting") : connection === "offline" ? t("sos.networkOffline") : t("sos.feedError");

  return <section className="sos-shell overflow-hidden rounded-2xl" aria-label={t("sos.centerAria")}>
    <header className="flex flex-col gap-3 border-b border-slate-700/80 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-xl border border-[#ff705d]/30 bg-[#ff705d]/10 text-[#ff8e80]">
          <Siren size={19} />
        </div>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold tracking-tight text-slate-50">{t("sos.responseDesk")}</h2>
            <span className="rounded bg-[#ff705d]/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[#ff9b8f]">SOS</span>
          </div>
          <p className="mt-0.5 text-[10px] text-slate-400">{t("sos.callerLiveHandoff")}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onClose && <button type="button" onClick={onClose}
          aria-label={t("sos.closePanel")} title={t("sos.closePanel")}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700">
          <X size={16} />{t("sos.closePanel")}
        </button>}
        <button data-testid="button-test-sos-sound-center" type="button" onClick={() => void enableAudio(true)} className="sos-focus inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#f2c879]/40 px-2.5 text-[10px] font-semibold text-[#f2c879] hover:bg-[#f2c879]/10"><Volume2 size={13} />{audioReady ? t("sos.testSound") : t("sos.enableTestRingtone")}</button>
        <button data-testid="button-refresh-sos-center" type="button" onClick={() => void handleRefresh()} disabled={refreshing} className="sos-focus inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-600 px-2.5 text-[10px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"><RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />{t("sos.refresh")}</button>
        <span className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[10px] ${connection === "connected" ? "border-emerald-400/20 bg-emerald-400/[.06] text-emerald-200" : "border-amber-300/25 bg-amber-300/[.06] text-amber-100"}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${connection === "connected" ? "bg-emerald-300" : "bg-amber-300"}`} />{connectionLabel}
        </span>
      </div>
    </header>

    <div className="border-b border-[#ff705d]/20 bg-[#ff705d]/[.055] px-4 py-2.5 sm:px-5">
      <p className="flex items-start gap-2 text-[10px] leading-relaxed text-[#f2c9be]"><ShieldAlert size={14} className="mt-0.5 shrink-0 text-[#ff8e80]" /><span><strong className="text-[#ffd1c7]">{t("sos.dispatchNot911Title")}</strong> {t("sos.dispatchNot911")}</span></p>
    </div>

    {(error || historyError) && <div role="alert" className="border-b border-amber-300/20 bg-amber-300/[.07] px-4 py-2.5 text-[11px] text-amber-100 sm:px-5">
      <span>{view === "history" && historyError ? t(historyError.key, historyError.params) : error}</span>
      {connection === "error" && <button type="button" data-testid="button-retry-sos-feed" onClick={() => void refresh()} className="ml-2 underline underline-offset-2">{t("sos.retryFeed")}</button>}
      {lastSuccess && <span className="ml-1 text-amber-100/60">{t("sos.lastSuccessfulFeed", { time: dateTime(lastSuccess, language, fallback) })}</span>}
    </div>}

    <div className="grid min-h-[360px] lg:grid-cols-[minmax(235px,0.72fr)_minmax(0,1.8fr)]">
      <aside className="border-b border-slate-700/80 lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between border-b border-slate-700/70 px-3 py-2.5 sm:px-4">
          <div className="flex rounded-lg bg-slate-950/50 p-0.5">
          <button data-testid="tab-sos-active" type="button" onClick={() => chooseView("active")} aria-pressed={view === "active"} className={`sos-focus min-h-8 rounded-md px-2.5 text-[10px] font-semibold ${view === "active" ? "bg-[#f2c879] text-[#1b2527]" : "text-slate-400 hover:text-white"}`}>{t("sos.active")} <span className="ml-1 sos-mono">{activeAlerts.length}</span></button>
            <button data-testid="tab-sos-history" type="button" onClick={() => chooseView("history")} aria-pressed={view === "history"} className={`sos-focus min-h-8 rounded-md px-2.5 text-[10px] font-semibold ${view === "history" ? "bg-[#f2c879] text-[#1b2527]" : "text-slate-400 hover:text-white"}`}>{t("sos.history")}</button>
          </div>
          {view === "history" && <button type="button" data-testid="button-reload-sos-history" onClick={() => void loadHistory()} className="sos-focus rounded p-2 text-slate-400 hover:text-white" aria-label={t("sos.reloadHistory")}><RefreshCw size={13} /></button>}
        </div>
        <div className="max-h-[520px] overflow-y-auto p-2">
          {view === "active" && connection === "connecting" && activeAlerts.length === 0 && <div className="space-y-2 p-2" aria-label={t("sos.loadingAlerts")}><div className="h-16 animate-pulse rounded-lg bg-slate-700/40" /><div className="h-16 animate-pulse rounded-lg bg-slate-700/30" /></div>}
          {view === "history" && historyBusy && <div className="space-y-2 p-2" aria-label={t("sos.loadingHistory")}><div className="h-16 animate-pulse rounded-lg bg-slate-700/40" /><div className="h-16 animate-pulse rounded-lg bg-slate-700/30" /></div>}
          {view === "active" && connection !== "connected" && activeAlerts.length === 0 && connection !== "connecting" && <div className="p-4 text-center">
            <AlertTriangle size={18} className="mx-auto text-amber-300" /><p className="mt-2 text-xs font-semibold text-slate-200">{t("sos.liveFeedUnavailable")}</p><p className="mt-1 text-[10px] text-slate-500">{t("sos.emptyFeedUnconfirmed")}</p>
          </div>}
          {view === "active" && connection === "connected" && activeAlerts.length === 0 && <div className="p-5 text-center">
            <div className="mx-auto grid h-10 w-10 place-items-center rounded-full border border-emerald-400/20 bg-emerald-400/[.06] text-emerald-300"><Check size={16} /></div><p className="mt-3 text-xs font-semibold text-slate-200">{t("sos.noActiveAlerts")}</p><p className="mt-1 text-[10px] text-slate-500">{t("sos.latestFeedClear")}</p>
          </div>}
          {view === "history" && !historyBusy && !historyError && history.length === 0 && <div className="p-5 text-center">
            <Clock3 size={18} className="mx-auto text-slate-500" /><p className="mt-2 text-xs font-semibold text-slate-200">{t("sos.noRecordedAlerts")}</p><p className="mt-1 text-[10px] text-slate-500">{t("sos.historyEmpty")}</p>
          </div>}
          {list.map(alert => {
            const selectedItem = selected?.id === alert.id;
            const caller = alert.callerType === "driver" ? alert.trip.driver.name : alert.trip.passenger.name;
            const statusText = t(alert.status === "new" ? "sos.statusNew" : alert.status === "acknowledged" ? "sos.statusAcknowledged" : "sos.statusResolved");
            return <button key={alert.id} type="button" data-testid={`button-sos-alert-${alert.id}`} onClick={() => setSelectedId(alert.id)} className={`sos-focus mb-1.5 block w-full rounded-lg border p-3 text-left transition-colors ${selectedItem ? "border-[#f2c879]/55 bg-[#f2c879]/[.08]" : "border-transparent bg-slate-950/25 hover:border-slate-600 hover:bg-slate-800/70"}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide ${alert.status === "new" ? "text-[#ff988a]" : alert.status === "acknowledged" ? "text-amber-200" : "text-slate-500"}`}><span className={`h-1.5 w-1.5 rounded-full ${alert.status === "new" ? "bg-[#ff705d] sos-pulse" : alert.status === "acknowledged" ? "bg-amber-300" : "bg-slate-500"}`} />{statusText}</span>
                <span className="sos-mono text-[9px] text-slate-500">{dateTime(alert.createdAt, language, fallback)}</span>
              </div>
              <p className="mt-2 truncate text-xs font-semibold text-slate-100">{alert.reason || t("sos.emergencyRequest")}</p>
              <p className="mt-1 flex items-center justify-between gap-1 text-[10px] text-slate-400"><span className="truncate">{caller || t("sos.callerNotNamed")} · {t(alert.callerType === "driver" ? "sos.callerTypeDriver" : "sos.callerTypePassenger")}</span><ChevronRight size={12} className="shrink-0 text-slate-600" /></p>
              <p className="sos-mono mt-1 truncate text-[9px] text-slate-600">{alert.trip.tripNumber || alert.trip.id}</p>
            </button>;
          })}
        </div>
      </aside>

      <div className="min-w-0 p-3 sm:p-4">
        {selected ? <div key={selected.id} className="sos-enter"><AlertDetails alert={selected} currentRole={currentRole}
          draft={drafts[selected.id] ?? selected.dispatcherNote ?? ""}
          onDraftChange={value => setDrafts(current => ({ ...current, [selected.id]: value }))}
          assignedTo={assignments[selected.id] ?? selected.assignedTo ?? ""}
          onAssignedChange={value => setAssignments(current => ({ ...current, [selected.id]: value }))}
          onUpdated={handleUpdated} onConflict={async () => {
          await refresh();
          if (view === "history") await loadHistory();
        }} /></div>
          : <div className="flex min-h-[300px] flex-col items-center justify-center px-5 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-2xl border border-slate-700 bg-slate-800/70 text-[#f2c879]">{view === "history" ? <Clock3 size={20} /> : <Bell size={20} />}</div>
            <p className="mt-3 text-sm font-semibold text-slate-200">{view === "history" ? t("sos.selectHistoryAlert") : t("sos.dispatchStandingBy")}</p>
            <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-slate-500">{view === "history" ? t("sos.chooseHistoryDescription") : t("sos.waitingDescription")}</p>
            {connection !== "connected" && <button type="button" data-testid="button-center-retry-sos" onClick={() => void refresh()} className="sos-focus mt-4 rounded-lg border border-slate-600 px-3 py-2 text-[10px] text-slate-300 hover:bg-slate-800"><Radio size={12} className="mr-1 inline" />{t("sos.retryMonitoring")}</button>}
          </div>}
      </div>
    </div>
    {focused && <footer className="border-t border-slate-700/70 bg-slate-950/20 px-4 py-2 text-[9px] text-slate-500 sm:px-5">{t("sos.serverSnapshotOnly")}</footer>}
  </section>;
}
