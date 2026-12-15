import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import {
  CheckCircle2,
  Clock,
  DollarSign,
  QrCode,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Users,
  AlertTriangle
} from 'lucide-react';

interface CoreReferralRecord {
  id: string;
  referrerName: string;
  referrerType: 'driver' | 'passenger';
  referredName: string;
  referredType: 'driver' | 'passenger';
  referredPhone: string;
  code: string;
  status: 'pending' | 'paid' | 'rejected';
  source: string;
  rejectReason: string | null;
  referrerRewardAmount: number;
  signupRewardAmount: number;
  requiredTrips: number;
  completedTrips: number;
  paidAt: string | null;
  createdAt: string;
}

interface CoreReferralSummary {
  totalInvited: number;
  pendingCount: number;
  paidCount: number;
  rejectedCount: number;
  totalPaidOut: number;
}

interface CountryReferralItem {
  countryId: string;
  countryName: string;
  countryCode: string;
  currencyCode: string;
  currencySign: string;
  referralConfig: Record<string, any>;
}

const PAIRS: Array<{ outer: 'CUSTOMER' | 'DRIVER'; inner: 'CUSTOMER' | 'DRIVER'; label: string }> = [
  { outer: 'CUSTOMER', inner: 'DRIVER', label: 'Водитель приглашает Пассажира (КОД-P)' },
  { outer: 'DRIVER', inner: 'DRIVER', label: 'Водитель приглашает Водителя (КОД-D)' },
  { outer: 'CUSTOMER', inner: 'CUSTOMER', label: 'Пассажир приглашает Пассажира (КОД-P)' },
  { outer: 'DRIVER', inner: 'CUSTOMER', label: 'Пассажир приглашает Водителя' }
];

export const CoreQrReferralPanel: React.FC = () => {
  const [summary, setSummary] = useState<CoreReferralSummary>({
    totalInvited: 0,
    pendingCount: 0,
    paidCount: 0,
    rejectedCount: 0,
    totalPaidOut: 0
  });
  const [records, setRecords] = useState<CoreReferralRecord[]>([]);
  const [countries, setCountries] = useState<CountryReferralItem[]>([]);
  const [selectedCountryId, setSelectedCountryId] = useState<string>('');
  const [draftConfig, setDraftConfig] = useState<Record<string, any>>({});

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadLiveCoreData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [recRes, cfgRes] = await Promise.all([
        api.getCoreReferralRecords({
          status: statusFilter === 'all' ? undefined : statusFilter,
          search: search.trim() || undefined,
          limit: 150
        }),
        api.getCoreReferralConfig()
      ]);

      setSummary(recRes.summary || summary);
      setRecords(Array.isArray(recRes.records) ? recRes.records : []);

      const list: CountryReferralItem[] = Array.isArray(cfgRes.countries) ? cfgRes.countries : [];
      setCountries(list);

      if (list.length > 0) {
        const targetId = selectedCountryId && list.some((c) => c.countryId === selectedCountryId)
          ? selectedCountryId
          : list[0].countryId;
        setSelectedCountryId(targetId);
        const found = list.find((c) => c.countryId === targetId);
        setDraftConfig(JSON.parse(JSON.stringify(found?.referralConfig || {})));
      }
    } catch (err: any) {
      setError(err?.message || 'Не удалось подключиться к серверу Core. Проверьте AT_ADMIN_API_BASE_URL и логин администратора.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLiveCoreData();
  }, [statusFilter]);

  const handleSelectCountry = (countryId: string) => {
    setSelectedCountryId(countryId);
    const found = countries.find((c) => c.countryId === countryId);
    setDraftConfig(JSON.parse(JSON.stringify(found?.referralConfig || {})));
  };

  const updatePairField = (
    outer: 'CUSTOMER' | 'DRIVER',
    inner: 'CUSTOMER' | 'DRIVER',
    field: string,
    value: any
  ) => {
    setDraftConfig((prev) => ({
      ...prev,
      [outer]: {
        ...(prev[outer] || {}),
        [inner]: {
          ...((prev[outer] || {})[inner] || {}),
          [field]: value
        }
      }
    }));
  };

  const updateGroupField = (outer: 'CUSTOMER' | 'DRIVER', field: string, value: any) => {
    setDraftConfig((prev) => ({
      ...prev,
      [outer]: {
        ...(prev[outer] || {}),
        [field]: value
      }
    }));
  };

  const handleSaveConfig = async () => {
    if (!selectedCountryId) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await api.updateCoreReferralConfig(selectedCountryId, draftConfig);
      setNotice('Настройки реферальной системы сохранены напрямую в Core (MongoDB).');
      await loadLiveCoreData();
    } catch (err: any) {
      setError(err?.message || 'Ошибка сохранения настроек в Core');
    } finally {
      setSaving(false);
    }
  };

  const handleManualPayout = async (recordId: string) => {
    setPayingId(recordId);
    setNotice(null);
    setError(null);
    try {
      await api.payoutCoreReferralRecord(recordId);
      setNotice('Бонус успешно выплачен на кошелёк в Core.');
      await loadLiveCoreData();
    } catch (err: any) {
      setError(err?.message || 'Не удалось выплатить бонус');
    } finally {
      setPayingId(null);
    }
  };

  const activeCountry = countries.find((c) => c.countryId === selectedCountryId);
  const currencySign = activeCountry?.currencySign || '$';

  return (
    <div className="space-y-6">
      {/* Header & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-gray-200">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-sky-50 text-sky-600">
            <QrCode className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-gray-900">Core QR-Рефералы (Живая база MongoDB)</h3>
            <p className="text-xs text-gray-500">
              Единые настройки с админ-панелью Core и мобильными приложениями (https://atnyc.net/r/КОД)
            </p>
          </div>
        </div>
        <button
          onClick={loadLiveCoreData}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold flex items-center gap-2 hover:bg-slate-800 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Обновить из Core
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Live Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-gray-200">
          <div className="flex items-center gap-2 text-xs text-gray-500"><Users className="w-4 h-4 text-sky-600" /> Всего</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">{summary.totalInvited}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-gray-200">
          <div className="flex items-center gap-2 text-xs text-gray-500"><Clock className="w-4 h-4 text-amber-600" /> В ожидании</div>
          <div className="text-2xl font-bold text-amber-600 mt-1">{summary.pendingCount}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-gray-200">
          <div className="flex items-center gap-2 text-xs text-gray-500"><CheckCircle2 className="w-4 h-4 text-emerald-600" /> Оплачено</div>
          <div className="text-2xl font-bold text-emerald-600 mt-1">{summary.paidCount}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-gray-200">
          <div className="flex items-center gap-2 text-xs text-gray-500"><ShieldAlert className="w-4 h-4 text-rose-600" /> Отклонено</div>
          <div className="text-2xl font-bold text-rose-600 mt-1">{summary.rejectedCount}</div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-gray-200">
          <div className="flex items-center gap-2 text-xs text-gray-500"><DollarSign className="w-4 h-4 text-indigo-600" /> Выплачено</div>
          <div className="text-2xl font-bold text-indigo-600 mt-1">{currencySign}{summary.totalPaidOut.toFixed(2)}</div>
        </div>
      </div>

      {/* Live CountrySetting.referralConfig Editor */}
      {countries.length > 0 && (
        <div className="bg-white rounded-2xl border border-gray-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-gray-900">Настройки выплат и порогов (Core CountrySetting)</h4>
              <p className="text-xs text-gray-500">Изменения сразу применяются в мобильных приложениях и админ-панели</p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={selectedCountryId}
                onChange={(e) => handleSelectCountry(e.target.value)}
                className="px-3 py-2 text-xs rounded-xl border border-gray-300 bg-white font-medium"
              >
                {countries.map((c) => (
                  <option key={c.countryId} value={c.countryId}>
                    {c.countryName} ({c.currencyCode})
                  </option>
                ))}
              </select>
              <button
                onClick={handleSaveConfig}
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-sky-600 text-white text-xs font-semibold flex items-center gap-2 hover:bg-sky-700 disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Сохранение…' : 'Сохранить в Core'}
              </button>
            </div>
          </div>

          {/* Thresholds per entity */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(['CUSTOMER', 'DRIVER'] as const).map((role) => (
              <div key={role} className="p-3.5 rounded-xl bg-gray-50 border border-gray-200 space-y-2.5">
                <div className="text-xs font-bold text-gray-800">
                  {role === 'CUSTOMER' ? 'Пороги для Пассажира' : 'Пороги для Водителя'}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-gray-600 space-y-1 block">
                    <span>Мин. сумма на поездки ({currencySign})</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={draftConfig?.[role]?.minTripCreditAmount ?? 0}
                      onChange={(e) => updateGroupField(role, 'minTripCreditAmount', Number(e.target.value || 0))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white text-xs"
                    />
                  </label>
                  <label className="text-xs text-gray-600 space-y-1 block">
                    <span>Мин. поездок для вывода</span>
                    <input
                      type="number"
                      min={0}
                      step="1"
                      value={draftConfig?.[role]?.minTripsForWithdraw ?? 0}
                      onChange={(e) => updateGroupField(role, 'minTripsForWithdraw', Number(e.target.value || 0))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white text-xs"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>

          {/* 4 Referral Pairs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {PAIRS.map(({ outer, inner, label }) => {
              const pair = draftConfig?.[outer]?.[inner] || {};
              return (
                <div key={`${outer}-${inner}`} className="p-3.5 rounded-xl border border-gray-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-gray-900">{label}</span>
                    <label className="flex items-center gap-1.5 text-xs font-medium text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(pair.isActive)}
                        onChange={(e) => updatePairField(outer, inner, 'isActive', e.target.checked)}
                        className="rounded border-gray-300"
                      />
                      Активно
                    </label>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="text-[11px] text-gray-600 space-y-1 block">
                      <span>Пригласившему ({currencySign})</span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={pair.referrerReward ?? 0}
                        onChange={(e) => updatePairField(outer, inner, 'referrerReward', Number(e.target.value || 0))}
                        className="w-full px-2 py-1.5 rounded-lg border border-gray-300 text-xs"
                      />
                    </label>
                    <label className="text-[11px] text-gray-600 space-y-1 block">
                      <span>Новому ({currencySign})</span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={pair.signupReward ?? 0}
                        onChange={(e) => updatePairField(outer, inner, 'signupReward', Number(e.target.value || 0))}
                        className="w-full px-2 py-1.5 rounded-lg border border-gray-300 text-xs"
                      />
                    </label>
                    <label className="text-[11px] text-gray-600 space-y-1 block">
                      <span>На какой поездке</span>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={pair.requiredTripsForReward ?? 0}
                        onChange={(e) => updatePairField(outer, inner, 'requiredTripsForReward', Number(e.target.value || 0))}
                        className="w-full px-2 py-1.5 rounded-lg border border-gray-300 text-xs"
                      />
                    </label>
                    <label className="text-[11px] text-gray-600 space-y-1 block">
                      <span>Лимит (0=∞)</span>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={pair.maxReferralLimit ?? 0}
                        onChange={(e) => updatePairField(outer, inner, 'maxReferralLimit', Number(e.target.value || 0))}
                        className="w-full px-2 py-1.5 rounded-lg border border-gray-300 text-xs"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Live Records Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-sm font-bold text-gray-900">Приглашения из Core ({records.length})</h4>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadLiveCoreData()}
                placeholder="Код или телефон…"
                className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-gray-300"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-xl border border-gray-300 bg-white"
            >
              <option value="all">Все статусы</option>
              <option value="pending">В ожидании</option>
              <option value="paid">Оплачено</option>
              <option value="rejected">Отклонено</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 text-gray-600 border-b border-gray-200">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Пригласил</th>
                <th className="px-4 py-2.5 font-semibold">Приглашённый</th>
                <th className="px-4 py-2.5 font-semibold">Код / Источник</th>
                <th className="px-4 py-2.5 font-semibold">Поездки</th>
                <th className="px-4 py-2.5 font-semibold">Бонус</th>
                <th className="px-4 py-2.5 font-semibold">Статус</th>
                <th className="px-4 py-2.5 font-semibold text-right">Действие</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-gray-400">
                    {loading ? 'Загрузка данных из Core…' : 'Реферальных записей пока нет'}
                  </td>
                </tr>
              ) : (
                records.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50/70">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-gray-900">{r.referrerName}</div>
                      <div className="text-[11px] text-gray-500">{r.referrerType === 'driver' ? 'Водитель' : 'Пассажир'}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-gray-900">{r.referredName}</div>
                      <div className="text-[11px] text-gray-500">{r.referredPhone || (r.referredType === 'driver' ? 'Водитель' : 'Пассажир')}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="font-mono font-semibold text-sky-700">{r.code}</span>
                      <div className="text-[11px] text-gray-500">{r.source}</div>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-gray-700">
                      {r.completedTrips} / {r.requiredTrips}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-gray-900">
                      {currencySign}{r.referrerRewardAmount.toFixed(2)}
                      {r.signupRewardAmount > 0 && (
                        <span className="text-[11px] text-gray-500 font-normal"> (+{currencySign}{r.signupRewardAmount.toFixed(2)})</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          r.status === 'paid'
                            ? 'bg-emerald-100 text-emerald-700'
                            : r.status === 'pending'
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {r.status}
                      </span>
                      {r.rejectReason && (
                        <div className="text-[10px] text-rose-600 mt-0.5">{r.rejectReason}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {r.status === 'pending' ? (
                        <button
                          onClick={() => handleManualPayout(r.id)}
                          disabled={payingId === r.id}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {payingId === r.id ? '…' : 'Выплатить'}
                        </button>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
