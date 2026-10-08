import { useEffect, useState } from "react";
import { AlertTriangle, BellRing, Radio, Volume2, VolumeX } from "lucide-react";
import { useSosMonitor } from "../../hooks/useSosMonitor";
import { useTranslation } from "../../lib/i18n";

interface SosGlobalBannerProps {
  onOpenCenter: () => void;
}

export function SosGlobalBanner({ onOpenCenter }: SosGlobalBannerProps) {
  const { newCount, alerts, connection, error, lastSuccess, audioReady, audioBlocked, enableAudio, snooze, snoozeUntil, busy, connect } = useSosMonitor();
  const { t, language } = useTranslation();
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (snoozeUntil <= Date.now()) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [snoozeUntil]);
  const activeCount = alerts.filter(alert => alert.status !== "resolved").length;
  const isOut = connection === "error" || connection === "offline";
  const timeLocale = language === "ru" ? "ru-RU" : "en-US";
  const connectionText = connection === "connected" ? t("sos.feedConnected") : connection === "connecting" ? t("sos.connectingFeed") : connection === "offline" ? t("sos.networkOffline") : t("sos.feedNeedsAttention");
  return (
    <section aria-label={t("sos.globalMonitor")} aria-live={newCount ? "assertive" : "polite"} data-testid="status-global-sos-monitor" className={`mx-3 sm:mx-5 lg:mx-7 my-2 rounded-xl border px-3.5 py-2.5 ${newCount ? "border-[#ff705d]/70 bg-[#4b2625]/80 shadow-lg shadow-red-950/20" : "border-slate-700 bg-slate-900/80"}`}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <span className={`relative grid h-8 w-8 shrink-0 place-items-center rounded-lg ${newCount ? "bg-[#ff705d]/20 text-[#ff988a]" : "bg-slate-800 text-[#f2c879]"}`}>
            {newCount ? <><span className="absolute inset-0 rounded-lg border border-[#ff705d]/50 sos-pulse" /><BellRing size={16} /></> : <Radio size={16} />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <strong className="tracking-wide text-slate-100">{t("sos.monitor")}</strong>
              <span className="text-slate-500">/</span>
              <span className={isOut ? "text-amber-300" : "text-[#93d7bd]"}>{connectionText}</span>
              {lastSuccess && <span className="sos-mono text-[10px] text-slate-500">{t("sos.lastGood", { time: new Date(lastSuccess).toLocaleTimeString(timeLocale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) })}</span>}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {newCount ? <><b className="text-[#ff9b8f]">{t("sos.newUnacknowledged", { count: newCount })}</b> · {t("sos.activeAlerts", { count: activeCount })}</> : t("sos.activeAcrossDesk", { count: activeCount })}
              {error && <span className="ml-2 text-amber-200">{error}</span>}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <button type="button" data-testid="button-enable-sos-audio" onClick={() => void enableAudio(true)} className="sos-focus inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#f2c879]/45 bg-[#f2c879]/10 px-3 text-[11px] font-semibold text-[#f5d89e] hover:bg-[#f2c879]/20">
            {audioBlocked ? <VolumeX size={14} /> : <Volume2 size={14} />} {audioBlocked ? t("sos.audioBlocked") : audioReady ? t("sos.testSound") : t("sos.enableRingtone")}
          </button>
          {audioReady && newCount > 0 && <button type="button" data-testid="button-snooze-sos" onClick={() => { setClock(Date.now()); snooze(); }} className="sos-focus min-h-9 rounded-lg border border-slate-600 px-3 text-[11px] font-medium text-slate-300 hover:bg-slate-800">
            {snoozeUntil > clock ? t("sos.snoozed", { seconds: Math.ceil((snoozeUntil - clock) / 1000) }) : t("sos.snooze30")}
          </button>}
          {isOut && <button type="button" data-testid="button-connect-sos-monitoring" disabled={busy} onClick={() => void connect()} className="sos-focus min-h-9 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 text-[11px] font-semibold text-amber-100 disabled:opacity-50">{busy ? t("sos.connecting") : t("sos.connectMonitoring")}</button>}
          <button type="button" data-testid="button-open-sos-center" onClick={onOpenCenter} className={`sos-focus inline-flex min-h-9 items-center gap-2 rounded-lg px-3.5 text-[11px] font-bold ${newCount ? "bg-[#ff705d] text-[#211b1a] hover:bg-[#ff8c7d]" : "bg-[#f2c879] text-[#1e2525] hover:bg-[#f7d99d]"}`}>
            <AlertTriangle size={14} /> {t("sos.openCenter")}
          </button>
        </div>
      </div>
      {!audioReady && <div role="status" className={`mt-2 flex items-center gap-1.5 text-[10px] ${audioBlocked ? "text-amber-200" : "text-amber-100"}`}>
        <VolumeX size={12} /> {t("sos.alarmUnarmed")}
      </div>}
    </section>
  );
}
