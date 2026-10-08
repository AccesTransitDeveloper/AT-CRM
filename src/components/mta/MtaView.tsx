import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, Check, ChevronLeft, ChevronRight, ExternalLink, LockKeyhole, MapPin, Phone, RefreshCw, Route, UserRound, WifiOff, X } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { MtaApiError, mtaApi } from '../../lib/mtaApi';
import { canAssignMtaDriver, mtaLocation, mtaTransitions, type MtaActionStatus, type MtaDetail, type MtaDriver, type MtaPage, type MtaTrip } from '../../lib/mtaTypes';
import './mta-view.css';

const copy = {
  en: {
    eyebrow:'LIVE PARTNER OPERATIONS', title:'AT MTA dispatch', subtitle:'Accessible ride coordination · direct partner connection',
    connect:'AT MTA session', active:'CONNECTED', offline:'CONNECTION INTERRUPTED', refresh:'Refresh', signOut:'Sign out',
    trips:'Trip queue', tripCount:'trips in view', broker:'All brokers', status:'All statuses', prev:'Previous', next:'Next', range:'Showing {from}–{to}',
    detail:'Trip inspection', pickTrip:'Select a trip', pickHint:'Choose a trip from the live AT MTA queue to inspect the rider, assigned driver, partner confirmation, and current driver location.',
    noTrips:'No trips found', noTripsHint:'There are no AT MTA trips for these filters. Try another broker or status, or refresh the queue.',
    loading:'Loading AT MTA trips', loadingDetail:'Loading trip details', unavailable:'AT MTA is temporarily unavailable.',
    stale:'Showing last received AT MTA data · stale since {time}. Refreshing automatically when the connection returns.', detailStale:'Trip details unavailable · showing the last received snapshot from {time}.',
    firstLoad:'Could not load AT MTA trips. Check the connection and try again.',
    authTitle:'CRM dispatcher access', authBody:'Use the separate CRM staff password. The AT MTA administrator credential stays on the server and is not a staff login.',
    password:'CRM staff password', enterPassword:'Enter CRM staff password', login:'Connect securely', loginError:'Access could not be established. Check the password and try again.',
    passenger:'Passenger', driver:'Assigned driver', noDriver:'No driver assigned', route:'Accessible trip route', pickup:'Pickup', dropoff:'Drop-off',
    metadata:'Trip metadata', brokerTrip:'Broker trip ID', insurance:'Insurance', schedule:'Scheduled pickup', order:'AT order reference', externalDriver:'AT MTA driver ID', assignedDriverId:'Trip assigned driver ID', created:'Trip created', updatedTrip:'Trip updated',
    partner:'Partner confirmation', partnerUnknown:'Unknown', partnerNotConfirmed:'Not confirmed', localStatus:'Local trip status',
    partnerNote:'Partner confirmation is separate from the local trip status. A booked trip does not mean the broker has confirmed it.',
    gps:'Current driver GPS', gpsNone:'No current driver coordinates are available.', gpsStale:'Location is stale', gpsFresh:'Recent location', updated:'Updated {time}', map:'Open map',
    source:'AT MTA source', assigned:'Driver assignment', chooseDriver:'Choose AT MTA driver', assign:'Assign driver', rematch:'Find another match',
    cancel:'Cancel trip', arrive:'Mark arrived', start:'Start trip', complete:'Complete trip', confirmTitle:'Confirm dispatch action',
    confirmAssign:'Assign {driver} to trip {id}?', confirmRematch:'Ask AT MTA to rematch trip {id}?', confirmStatus:'Change trip {id} to {status}?',
    confirm:'Confirm action', dismiss:'Keep trip unchanged', actionError:'The action could not be completed. No local update was applied.',
    unknownWrite:'The outcome of this AT MTA action is unknown. Refresh the trip before retrying; do not assume it failed or succeeded.',
    retryRefresh:'Refresh trip', success:'AT MTA trip updated successfully.', logoutFailed:'Could not end the AT MTA session. Private trip data has been cleared locally.',
    statusLabels:{ pending_match:'Pending match', offered:'Offered', booked:'Booked', driver_arrived:'Driver arrived', trip_started:'Trip started', trip_completed:'Trip completed', cancelled:'Cancelled' },
    actionLabels:{ cancelled:'cancelled', driver_arrived:'driver arrived', trip_started:'started', trip_completed:'completed' },
    online:'Online', offlineDriver:'Offline', available:'Available', unavailableDriver:'Unavailable', consent:'MTA consent', consentYes:'Accepted', consentNo:'Not accepted', consentVersion:'Consent version', consentAcceptedAt:'Consent accepted', consentRevokedAt:'Consent revoked', tlcLicense:'TLC license',
    vehicle:'Vehicle', plate:'Plate', phone:'Call', locale:'en-US', noPhone:'Phone not provided', unknown:'Unknown',
    fare:'Fare', copay:'Cash copay', eta:'ETA (minutes)', brokerData:'Additional broker trip data', internalDriver:'Internal MTA driver ID',
    docsReady:'Core documents', docsUpdated:'Documents updated', activeTrip:'Driver active trip', activeOffer:'Driver active offer', offerExpires:'Offer expires',
    rematchAccepted:'AT MTA accepted the rematch request. Matching runs separately.',
  },
  ru: {
    eyebrow:'ОПЕРАЦИИ ПАРТНЁРА · LIVE', title:'Диспетчерская AT MTA', subtitle:'Координация доступных поездок · прямое подключение к партнёру',
    connect:'Сессия AT MTA', active:'ПОДКЛЮЧЕНО', offline:'СВЯЗЬ ПРЕРВАНА', refresh:'Обновить', signOut:'Выйти',
    trips:'Очередь поездок', tripCount:'поездок в списке', broker:'Все брокеры', status:'Все статусы', prev:'Назад', next:'Далее', range:'Показаны {from}–{to}',
    detail:'Карточка поездки', pickTrip:'Выберите поездку', pickHint:'Выберите поездку из актуальной очереди AT MTA, чтобы увидеть пассажира, водителя, подтверждение партнёра и текущее местоположение водителя.',
    noTrips:'Поездок не найдено', noTripsHint:'Для этих фильтров поездок AT MTA нет. Измените брокера или статус либо обновите очередь.',
    loading:'Загрузка поездок AT MTA', loadingDetail:'Загрузка сведений о поездке', unavailable:'Сервис AT MTA временно недоступен.',
    stale:'Показаны последние полученные данные AT MTA · устарели с {time}. Очередь обновится после восстановления связи.', detailStale:'Сведения о поездке недоступны · показан последний снимок от {time}.',
    firstLoad:'Не удалось загрузить поездки AT MTA. Проверьте подключение и повторите попытку.',
    authTitle:'Доступ диспетчера CRM', authBody:'Введите отдельный пароль сотрудника CRM. Пароль администратора AT MTA остаётся на сервере и не используется для входа сотрудников.',
    password:'Пароль сотрудника CRM', enterPassword:'Введите пароль CRM', login:'Защищённое подключение', loginError:'Не удалось получить доступ. Проверьте пароль и повторите попытку.',
    passenger:'Пассажир', driver:'Назначенный водитель', noDriver:'Водитель не назначен', route:'Маршрут доступной поездки', pickup:'Посадка', dropoff:'Высадка',
    metadata:'Сведения о поездке', brokerTrip:'ID поездки брокера', insurance:'Страхование', schedule:'Время подачи', order:'Ссылка на заказ AT', externalDriver:'ID водителя AT MTA', assignedDriverId:'ID водителя в поездке', created:'Поездка создана', updatedTrip:'Поездка обновлена',
    partner:'Подтверждение партнёра', partnerUnknown:'Неизвестно', partnerNotConfirmed:'Не подтверждено', localStatus:'Локальный статус поездки',
    partnerNote:'Подтверждение партнёра отделено от локального статуса. Статус «Забронировано» не означает подтверждение брокером.',
    gps:'Текущая GPS-позиция водителя', gpsNone:'Текущие координаты водителя недоступны.', gpsStale:'Данные устарели', gpsFresh:'Актуальная позиция', updated:'Обновлено {time}', map:'Открыть карту',
    source:'Источник AT MTA', assigned:'Назначение водителя', chooseDriver:'Выберите водителя AT MTA', assign:'Назначить водителя', rematch:'Найти другую пару',
    cancel:'Отменить поездку', arrive:'Отметить прибытие', start:'Начать поездку', complete:'Завершить поездку', confirmTitle:'Подтвердите действие диспетчера',
    confirmAssign:'Назначить {driver} на поездку {id}?', confirmRematch:'Запросить повторный подбор для поездки {id}?', confirmStatus:'Изменить статус поездки {id} на «{status}»?',
    confirm:'Подтвердить действие', dismiss:'Оставить без изменений', actionError:'Не удалось выполнить действие. Локальные данные не изменены.',
    unknownWrite:'Результат действия AT MTA неизвестен. Сначала обновите поездку; не считайте действие ни успешным, ни неуспешным.',
    retryRefresh:'Обновить поездку', success:'Поездка AT MTA успешно обновлена.', logoutFailed:'Не удалось завершить сессию AT MTA. Закрытые данные очищены локально.',
    statusLabels:{ pending_match:'Ожидает подбора', offered:'Предложена', booked:'Забронирована', driver_arrived:'Водитель прибыл', trip_started:'В пути', trip_completed:'Завершена', cancelled:'Отменена' },
    actionLabels:{ cancelled:'отменена', driver_arrived:'водитель прибыл', trip_started:'начата', trip_completed:'завершена' },
    online:'В сети', offlineDriver:'Не в сети', available:'Доступен', unavailableDriver:'Недоступен', consent:'Согласие MTA', consentYes:'Принято', consentNo:'Не принято', consentVersion:'Версия согласия', consentAcceptedAt:'Согласие принято', consentRevokedAt:'Согласие отозвано', tlcLicense:'Лицензия TLC',
    vehicle:'Автомобиль', plate:'Номер', phone:'Позвонить', locale:'ru-RU', noPhone:'Телефон не указан', unknown:'Неизвестно',
    fare:'Тариф', copay:'Наличный copay', eta:'Время прибытия (мин.)', brokerData:'Дополнительные данные поездки от брокера', internalDriver:'Внутренний ID водителя MTA',
    docsReady:'Основные документы', docsUpdated:'Документы обновлены', activeTrip:'Текущая поездка водителя', activeOffer:'Предложенная водителю поездка', offerExpires:'Срок предложения',
    rematchAccepted:'AT MTA принял запрос повторного подбора. Подбор выполняется отдельно.',
  }
};

type Copy = typeof copy.en;
type ConfirmAction = { tripId:number } & ({ kind:'assign'; driver:MtaDriver } | { kind:'rematch' } | { kind:'status'; status:MtaActionStatus });
const statuses = ['pending_match','offered','booked','driver_arrived','trip_started','trip_completed','cancelled'];
const interpol = (value:string, vars:Record<string,string>) => value.replace(/\{(\w+)\}/g, (_, key:string) => vars[key] ?? '');
const messageOf = (error:unknown) => error instanceof Error ? error.message : 'Request failed';
const isAuthError = (error:unknown) => error instanceof MtaApiError && error.code === 'MTA_STAFF_AUTH_REQUIRED';
const isUnknownWrite = (error:unknown) => error instanceof MtaApiError && error.code === 'MTA_WRITE_OUTCOME_UNKNOWN';

function dateTime(value:string | null | undefined, language:string, fallback:string) {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(language, { dateStyle:'medium', timeStyle:'short' }).format(date);
}
function statusLabel(status:string, c:Copy) {
  return (c.statusLabels as Record<string,string>)[status] || status.replaceAll('_',' ');
}
function IconButton({children,onClick,disabled=false,kind='quiet',testId}:{children:React.ReactNode;onClick:()=>void;disabled?:boolean;kind?:string;testId:string}) {
  return <button type="button" className={`mta-button ${kind}`} onClick={onClick} disabled={disabled} data-testid={testId}>{children}</button>;
}

export function MtaView() {
  const { language } = useI18n();
  const c = copy[language];
  const locale = c.locale;
  const [page,setPage] = useState<MtaPage | null>(null);
  const [detail,setDetail] = useState<MtaDetail | null>(null);
  const [selectedId,setSelectedId] = useState<number | null>(null);
  const [offset,setOffset] = useState(0);
  const [broker,setBroker] = useState('');
  const [status,setStatus] = useState('');
  const [loading,setLoading] = useState(true);
  const [detailLoading,setDetailLoading] = useState(false);
  const [authRequired,setAuthRequired] = useState(false);
  const [password,setPassword] = useState('');
  const [loginBusy,setLoginBusy] = useState(false);
  const [loginError,setLoginError] = useState('');
  const [pageError,setPageError] = useState('');
  const [detailError,setDetailError] = useState('');
  const [detailStale,setDetailStale] = useState(false);
  const [isStale,setIsStale] = useState(false);
  const [receivedAt,setReceivedAt] = useState('');
  const [pageRefresh,setPageRefresh] = useState(0);
  const [detailRefresh,setDetailRefresh] = useState(0);
  const [visibleCycle,setVisibleCycle] = useState(0);
  const [mutationBusy,setMutationBusy] = useState(false);
  const mutationBusyRef = useRef(false);
  const [mutationError,setMutationError] = useState('');
  const [mutationSuccess,setMutationSuccess] = useState('');
  const [unknownOutcome,setUnknownOutcome] = useState(false);
  const [confirmAction,setConfirmAction] = useState<ConfirmAction | null>(null);
  const [driverChoice,setDriverChoice] = useState('');
  const pageRef = useRef(page);
  pageRef.current = page;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const pageLimitRef = useRef(page?.limit || 25);
  pageLimitRef.current = page?.limit || 25;
  const pageAbort = useRef<AbortController | null>(null);
  const detailAbort = useRef<AbortController | null>(null);
  const pageBusy = useRef(false);
  const isMounted = useRef(false);
  const isVisible = useRef(typeof document === 'undefined' || document.visibilityState === 'visible');
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffStep = useRef(0);
  const clearPrivateData = useCallback(() => {
    pageAbort.current?.abort(); detailAbort.current?.abort();
    setPage(null); setDetail(null); setSelectedId(null); setReceivedAt('');
    setDetailStale(false);
    setBroker(''); setStatus(''); setOffset(0); setDriverChoice(''); setDetailError('');
    setIsStale(false); setPageError(''); setMutationError(''); setMutationSuccess('');
    setConfirmAction(null); setUnknownOutcome(false); setPassword('');
  }, []);
  const requestPage = useCallback(async (isPoll = false) => {
    if (!isMounted.current || !isVisible.current || authRequired || pageBusy.current || mutationBusyRef.current) return;
    pageAbort.current?.abort();
    const controller = new AbortController();
    pageAbort.current = controller;
    pageBusy.current = true;
    if (!isPoll || !pageRef.current) setLoading(true);
    try {
      const result = await mtaApi.getPage({ offset, limit:pageLimitRef.current, status, broker }, controller.signal);
      if (!isMounted.current || controller.signal.aborted) return;
      setPage(result);
      setReceivedAt(result.receivedAt);
      setIsStale(false);
      setAuthRequired(false);
      backoffStep.current = 0;
      setLoading(false);
      setPageError('');
      setSelectedId(current => current && result.trips.some(trip => trip.id === current) ? current : (result.trips[0]?.id ?? null));
    } catch (error) {
      if (controller.signal.aborted || !isMounted.current) return;
      if (isAuthError(error)) {
        clearPrivateData();
        setAuthRequired(true);
      } else {
        setPageError(messageOf(error));
        if (pageRef.current) setIsStale(true);
        backoffStep.current = Math.min(backoffStep.current + 1,5);
      }
    } finally {
      if (pageAbort.current === controller) pageBusy.current = false;
      if (isMounted.current && !controller.signal.aborted) setLoading(false);
    }
  }, [offset,broker,status,authRequired,clearPrivateData]);

  useEffect(() => {
    isMounted.current = true;
    const onVisibility = () => {
      isVisible.current = document.visibilityState === 'visible';
      if (!isVisible.current) {
        if (pollTimer.current) clearTimeout(pollTimer.current);
        pageAbort.current?.abort(); detailAbort.current?.abort();
        pageBusy.current = false;
      } else {
        setVisibleCycle(value => value + 1);
        requestPage(true);
      }
    };
    document.addEventListener('visibilitychange',onVisibility);
    return () => {
      isMounted.current = false;
      document.removeEventListener('visibilitychange',onVisibility);
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pageAbort.current?.abort(); detailAbort.current?.abort();
    };
  }, [requestPage]);

  useEffect(() => {
    pageAbort.current?.abort();
    pageBusy.current = false;
    requestPage(false);
  }, [offset,broker,status,pageRefresh,authRequired,requestPage]);

  useEffect(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    if (!isMounted.current || !isVisible.current || authRequired) return;
    const base = page?.pollIntervalMs && page.pollIntervalMs > 0 ? page.pollIntervalMs : 60000;
    let cancelled = false;
    const wait = () => Math.min(300000, base * (2 ** Math.min(backoffStep.current,3)));
    const poll = async () => {
      if (!isVisible.current || !isMounted.current || authRequired) return;
      if (pageBusy.current) {
        pollTimer.current = setTimeout(poll,wait());
        return;
      }
      await requestPage(true);
      if (!cancelled && isVisible.current && isMounted.current)
        pollTimer.current = setTimeout(poll,wait());
    };
    pollTimer.current = setTimeout(poll,wait());
    return () => { cancelled = true; if (pollTimer.current) clearTimeout(pollTimer.current); };
  }, [page?.pollIntervalMs,isStale,pageError,requestPage,authRequired,pageRefresh,visibleCycle]);

  useEffect(() => {
    if (!selectedId || !page || authRequired) { setDetail(null); return; }
    detailAbort.current?.abort();
    const controller = new AbortController();
    detailAbort.current = controller;
    setDetailLoading(true);
    setDetailError('');
    mtaApi.getTrip(selectedId,controller.signal).then(result => {
      if (!controller.signal.aborted && isMounted.current) { setDetail(result); setDetailStale(false); setUnknownOutcome(false); }
    }).catch(error => {
      if (controller.signal.aborted || !isMounted.current) return;
      if (isAuthError(error)) { clearPrivateData(); setAuthRequired(true); }
      else { setDetailError(messageOf(error)); if (detailRef.current?.trip.id === selectedId) setDetailStale(true); }
    }).finally(() => {
      if (!controller.signal.aborted && isMounted.current) setDetailLoading(false);
    });
    return () => controller.abort();
  }, [selectedId,detailRefresh,page,authRequired,clearPrivateData]);

  const trips = page?.trips || [];
  const drivers = page?.drivers || [];
  const selectedTrip = detail?.trip?.id === selectedId ? detail.trip : trips.find(trip => trip.id === selectedId) || null;
  const matchingDrivers = drivers.filter(driver => driver.externalDriverId === selectedTrip?.assignedDriverId);
  const selectedDriver = detail?.trip?.id === selectedId ? detail.driver : matchingDrivers.length === 1 ? matchingDrivers[0] : null;
  const controlsDisabled = mutationBusy || isStale || detailStale || detailLoading || loading || unknownOutcome || detail?.trip.id !== selectedTrip?.id;
  useEffect(() => { setConfirmAction(null); setDriverChoice(''); }, [selectedId]);
  const brokers = useMemo(() => Array.from(new Set<string>([broker,...(page?.trips || []).map(trip => trip.broker)].filter(Boolean))).sort((a,b)=>a.localeCompare(b)),[page?.trips,broker]);
  const allowedTransitions = selectedTrip ? mtaTransitions[selectedTrip.status] || [] : [];
  const nextOffset = page?.nextOffset ?? null;
  const prevOffset = Math.max(0,offset - (page?.limit || 25));
  const location = mtaLocation(selectedDriver);
  const requestRefresh = () => { setMutationError(''); setMutationSuccess(''); setPageRefresh(value => value + 1); };
  const performLogin = async (event:React.FormEvent) => {
    event.preventDefault();
    if (!password.trim() || loginBusy) return;
    const submitted = password;
    setPassword('');
    setLoginBusy(true); setLoginError('');
    try {
      await mtaApi.login(submitted);
      clearPrivateData();
      backoffStep.current = 0;
      setAuthRequired(false);
      setPageRefresh(value => value + 1);
    } catch (error) {
      setLoginError(isAuthError(error) ? c.loginError : messageOf(error));
    } finally { setLoginBusy(false); }
  };
  const logout = async () => {
    clearPrivateData();
    setAuthRequired(true);
    try { await mtaApi.logout(); }
    catch { setLoginError(c.logoutFailed); }
  };
  const runAction = async () => {
    if (!selectedTrip || !confirmAction || controlsDisabled || mutationBusyRef.current || confirmAction.tripId !== selectedTrip.id) return;
    const tripId = confirmAction.tripId;
    const action = confirmAction;
    mutationBusyRef.current = true;
    pageAbort.current?.abort(); detailAbort.current?.abort(); pageBusy.current = false;
    setMutationBusy(true); setMutationError(''); setMutationSuccess(''); setUnknownOutcome(false);
    setConfirmAction(null);
    try {
      let result:MtaDetail;
      if (action.kind === 'assign') result = await mtaApi.assign(tripId,action.driver.id);
      else if (action.kind === 'rematch') result = await mtaApi.rematch(tripId);
      else result = await mtaApi.updateStatus(tripId,action.status);
      if (!isMounted.current) return;
      setDetail(result);
      setPage(current => current ? { ...current, trips:current.trips.map(trip => trip.id === tripId ? result.trip : trip) } : current);
      setMutationSuccess(action.kind === 'rematch' ? c.rematchAccepted : `${c.success} #${tripId}`);
    } catch (error) {
      if (!isMounted.current) return;
      if (isAuthError(error)) { clearPrivateData(); setAuthRequired(true); }
      else if (isUnknownWrite(error)) { setUnknownOutcome(true); setMutationError(c.unknownWrite); }
      else setMutationError(`${c.actionError} ${messageOf(error)}`);
    } finally { mutationBusyRef.current = false; if (isMounted.current) setMutationBusy(false); }
  };
  const formatAction = (action:ConfirmAction) => {
    if (!selectedTrip) return '';
    if (action.kind === 'assign') return interpol(c.confirmAssign,{driver:action.driver.name,id:String(action.tripId)});
    if (action.kind === 'rematch') return interpol(c.confirmRematch,{id:String(action.tripId)});
    return interpol(c.confirmStatus,{id:String(action.tripId),status:(c.actionLabels as Record<string,string>)[action.status] || action.status});
  };
  if (authRequired) return <main className="mta-workspace" data-testid="mta-workspace">
    <div className="mta-login-wrap"><section className="mta-login-card">
      <div className="mta-login-mark"><LockKeyhole size={20}/></div>
      <div className="mta-kicker">{c.connect}</div>
      <h2>{c.authTitle}</h2><p>{c.authBody}</p>
      {loginError && <div className="mta-alert error" role="alert"><AlertTriangle size={15}/><span>{loginError}</span></div>}
      <form className="mta-login-form" onSubmit={performLogin}>
        <label htmlFor="mta-password">{c.password}</label>
        <input id="mta-password" className="mta-control" type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" placeholder={c.enterPassword} required data-testid="input-mta-password"/>
        <button className="mta-button primary" type="submit" disabled={loginBusy || !password}>{loginBusy ? c.loading : c.login}</button>
      </form>
    </section></div>
  </main>;

  const tripTime = selectedTrip ? dateTime(selectedTrip.scheduledTime,locale,c.unknown) : '';
  const detailDriver = selectedDriver;
  return <main className="mta-workspace" data-testid="mta-workspace">
    <header className="mta-topline">
      <div><div className="mta-kicker">{c.eyebrow}</div><h1 className="mta-title">{c.title}</h1><p className="mta-subtitle">{c.subtitle}</p></div>
      <div className="mta-top-actions">
        <span className="mta-connection" data-testid="status-mta-connection"><span className={`mta-dot ${pageError ? 'offline' : ''}`}/>{pageError ? c.offline : c.active}</span>
        <IconButton onClick={requestRefresh} disabled={loading || !isVisible.current} testId="button-refresh-mta"><RefreshCw size={14}/>{c.refresh}</IconButton>
        <IconButton onClick={logout} disabled={mutationBusy} testId="button-logout-mta"><X size={14}/>{c.signOut}</IconButton>
      </div>
    </header>
    {isStale && <div className="mta-alert stale" role="status"><AlertTriangle size={15}/><span>{interpol(c.stale,{time:dateTime(receivedAt,locale,c.unknown)})}</span></div>}
    {pageError && !isStale && <div className="mta-alert error" role="alert"><WifiOff size={15}/><span>{page ? c.unavailable : c.firstLoad} {page ? '' : messageOf(new Error(pageError))}</span><button className="mta-button quiet" type="button" onClick={requestRefresh} data-testid="button-retry-mta">{c.refresh}</button></div>}
    {unknownOutcome && <div className="mta-alert stale" role="alert"><AlertTriangle size={15}/><span>{mutationError}</span><button className="mta-button quiet" type="button" onClick={()=>{setMutationError('');setUnknownOutcome(false);setDetailRefresh(value=>value+1);requestRefresh();}} data-testid="button-refresh-after-unknown">{c.retryRefresh}</button></div>}
    {detailError && <div className={`mta-alert ${detailStale ? 'stale' : 'error'}`} role="alert"><AlertTriangle size={15}/><span>{detailStale && detail ? interpol(c.detailStale,{time:dateTime(detail.receivedAt,locale,c.unknown)}) : detailError}</span><button className="mta-button quiet" type="button" onClick={()=>{setDetailError('');setDetailRefresh(value=>value+1);}} data-testid="button-retry-mta-detail">{c.retryRefresh}</button></div>}
    {!unknownOutcome && mutationError && <div className="mta-alert error" role="alert"><AlertTriangle size={15}/><span>{mutationError}</span><button className="mta-button quiet" type="button" onClick={()=>setMutationError('')} aria-label="Dismiss error"><X size={14}/></button></div>}
    {mutationSuccess && <div className="mta-alert success" role="status"><Check size={15}/><span>{mutationSuccess}</span><button className="mta-button quiet" type="button" onClick={()=>setMutationSuccess('')} aria-label="Dismiss message"><X size={14}/></button></div>}
    <section className="mta-overview">
      <div><div className="mta-overview-label">{c.trips}</div><strong>{page?.trips.length ?? '—'}</strong><small>{c.tripCount}{receivedAt ? ` · ${dateTime(receivedAt,locale,c.unknown)}` : ''}</small></div>
      <div className="mta-filters">
        <select aria-label={c.broker} className="mta-control" value={broker} onChange={e=>{setOffset(0);setBroker(e.target.value);}} data-testid="select-mta-broker">
          <option value="">{c.broker}</option>{brokers.map(name=><option key={name} value={name}>{name}</option>)}
        </select>
        <select aria-label={c.status} className="mta-control" value={status} onChange={e=>{setOffset(0);setStatus(e.target.value);}} data-testid="select-mta-status">
          <option value="">{c.status}</option>{statuses.map(value=><option key={value} value={value}>{statusLabel(value,c)}</option>)}
        </select>
      </div>
    </section>
    <div className="mta-layout">
      <section className="mta-panel" aria-label={c.trips}>
        <div className="mta-panel-head"><h2 className="mta-panel-heading">{c.trips}</h2><span className="mta-count">{page?.trips.length ?? 0} / {page?.limit ?? 25}</span></div>
        <div className="mta-trip-list">
          {loading && !page ? <>{[0,1,2,3,4].map(n=><div className="mta-skeleton" key={n}/>)}</> :
          trips.length ? trips.map(trip=><TripRow key={`${trip.source}:${trip.id}`} trip={trip} active={trip.id===selectedId} c={c} locale={locale} onSelect={()=>{setSelectedId(trip.id);setMutationError('');setMutationSuccess('');}}/>) :
          <div className="mta-empty"><div className="mta-empty-mark"><Route size={16}/></div><strong>{loading ? c.loading : c.noTrips}</strong><p>{loading ? '' : c.noTripsHint}</p></div>}
        </div>
        <div className="mta-pager"><IconButton onClick={()=>setOffset(prevOffset)} disabled={offset===0 || loading} testId="button-mta-previous"><ChevronLeft size={15}/>{c.prev}</IconButton><span>{interpol(c.range,{from:String(offset+1),to:String(offset+trips.length)})}</span><IconButton onClick={()=>setOffset(nextOffset ?? offset)} disabled={nextOffset===null || loading} testId="button-mta-next">{c.next}<ChevronRight size={15}/></IconButton></div>
      </section>
      <section className="mta-panel mta-detail" aria-label={c.detail}>
        <div className="mta-panel-head"><h2 className="mta-panel-heading">{c.detail}</h2>{selectedTrip && <span className={`mta-status ${selectedTrip.status}`}>{statusLabel(selectedTrip.status,c)}</span>}</div>
        {!selectedTrip ? <div className="mta-empty"><div className="mta-empty-mark"><Activity size={16}/></div><strong>{loading ? c.loading : c.pickTrip}</strong><p>{loading ? '' : c.pickHint}</p></div> :
          detailLoading && !detail ? <div className="mta-empty"><div className="mta-skeleton" style={{width:'90%'}}/><div className="mta-skeleton" style={{width:'82%'}}/><p>{c.loadingDetail}</p></div> :
          <div className="mta-detail-content">
            <div className="mta-detail-titlebar"><div><h3 className="mta-detail-title">{selectedTrip.passengerName || c.unknown}</h3><div className="mta-detail-ref">{selectedTrip.broker} · {selectedTrip.sourceKey}</div></div><span className="mta-status">{statusLabel(selectedTrip.status,c)}</span></div>
            <div className="mta-partner"><div className="mta-partner-top"><span className="mta-partner-label">{c.partner}</span><span className="mta-partner-value">{selectedTrip.partnerConfirmationStatus ?? c.partnerUnknown}</span></div>
              <p className="mta-partner-note">{selectedTrip.partnerConfirmationStatus === null ? `${c.partnerUnknown} · ${c.partnerNote}` : c.partnerNote}{selectedTrip.partnerConfirmationError ? ` ${selectedTrip.partnerConfirmationError}` : ''}{selectedTrip.partnerConfirmationAttemptedAt ? ` · ${dateTime(selectedTrip.partnerConfirmationAttemptedAt,locale,c.unknown)}` : ''}</p>
            </div>
            <div className="mta-people">
              <PersonCard label={c.passenger} name={selectedTrip.passengerName || c.unknown} phone={selectedTrip.passengerPhone} phoneLabel={c.phone} phoneFallback={c.noPhone}/>
              {detailDriver ? <PersonCard label={c.driver} name={detailDriver.name} phone={detailDriver.phone} phoneLabel={c.phone} phoneFallback={c.noPhone} extra={<><span>{detailDriver.vehicle || c.unknown}</span><span>{detailDriver.licensePlate || detailDriver.tlcLicenseNumber || c.unknown}</span></>}/> :
                <div className="mta-person"><div className="mta-person-label"><UserRound size={13}/>{c.driver}</div><div className="mta-person-name">{c.noDriver}</div></div>}
            </div>
            <div className="mta-section-title">{c.route}</div>
            <div className="mta-route">
              <div className="mta-route-stop"><span className="mta-route-pin"/><div><b>{c.pickup}</b> · {selectedTrip.pickupAddress || c.unknown}<small>{selectedTrip.pickupLat}, {selectedTrip.pickupLng}</small></div></div>
              <div className="mta-route-stop"><span className="mta-route-pin end"/><div><b>{c.dropoff}</b> · {selectedTrip.dropoffAddress || c.unknown}<small>{selectedTrip.dropoffLat}, {selectedTrip.dropoffLng}</small></div></div>
            </div>
            <div className="mta-section-title">{c.metadata}</div>
            <div className="mta-detail-grid">
              <DataPoint label={c.localStatus} value={statusLabel(selectedTrip.status,c)}/>
              <DataPoint label={c.brokerTrip} value={selectedTrip.brokerTripId}/>
              <DataPoint label={c.insurance} value={selectedTrip.insuranceType}/>
              <DataPoint label={c.fare} value={selectedTrip.fareCents === null ? c.unknown : new Intl.NumberFormat(locale,{style:'currency',currency:'USD'}).format(selectedTrip.fareCents / 100)}/>
              <DataPoint label={c.copay} value={selectedTrip.copayCents === null ? c.unknown : new Intl.NumberFormat(locale,{style:'currency',currency:'USD'}).format(selectedTrip.copayCents / 100)}/>
              <DataPoint label={c.eta} value={selectedTrip.etaMinutes ?? c.unknown}/>
              <DataPoint label={c.schedule} value={tripTime}/>
              <DataPoint label={c.order} value={selectedTrip.atOrderId || c.unknown}/>
              <DataPoint label={c.assignedDriverId} value={selectedTrip.assignedDriverId || c.unknown}/>
              <DataPoint label={c.source} value={`AT MTA · #${selectedTrip.id}`}/>
              <DataPoint label={c.created} value={dateTime(selectedTrip.createdAt,locale,c.unknown)}/>
              <DataPoint label={c.updatedTrip} value={dateTime(selectedTrip.updatedAt,locale,c.unknown)}/>
              {detailDriver && <>
                <DataPoint label={c.internalDriver} value={String(detailDriver.id)}/>
                <DataPoint label={c.externalDriver} value={detailDriver.externalDriverId}/>
                <DataPoint label={c.plate} value={detailDriver.licensePlate || c.unknown}/>
                <DataPoint label={c.tlcLicense} value={detailDriver.tlcLicenseNumber || c.unknown}/>
                <DataPoint label={c.consent} value={detailDriver.mtaConsentAccepted ? c.consentYes : c.consentNo}/>
                <DataPoint label={c.consentVersion} value={detailDriver.mtaConsentVersion || c.unknown}/>
                <DataPoint label={c.consentAcceptedAt} value={dateTime(detailDriver.mtaConsentAcceptedAt,locale,c.unknown)}/>
                <DataPoint label={c.consentRevokedAt} value={dateTime(detailDriver.mtaConsentRevokedAt,locale,c.unknown)}/>
                <DataPoint label={c.online} value={detailDriver.isOnline ? c.online : c.offlineDriver}/>
                <DataPoint label={c.available} value={detailDriver.isAvailable ? c.available : c.unavailableDriver}/>
                <DataPoint label={c.vehicle} value={detailDriver.vehicle || c.unknown}/>
                <DataPoint label={c.docsReady} value={detailDriver.coreDocsReady ? c.consentYes : c.consentNo}/>
                <DataPoint label={c.docsUpdated} value={dateTime(detailDriver.coreDocsUpdatedAt,locale,c.unknown)}/>
                <DataPoint label={c.activeTrip} value={String(detailDriver.activeTripId ?? c.unknown)}/>
                <DataPoint label={c.activeOffer} value={String(detailDriver.activeOfferTripId ?? c.unknown)}/>
                <DataPoint label={c.offerExpires} value={dateTime(detailDriver.offerExpiresAt,locale,c.unknown)}/>
              </>}
            </div>
            {detailDriver && <div className="mta-gps">
              <div className="mta-gps-head"><div className="mta-gps-title"><MapPin size={14}/>{c.gps}</div>
                <span className="mta-status">{location ? (location.stale ? c.gpsStale : c.gpsFresh) : c.gpsNone}</span></div>
              {location ? <><div className="mta-gps-coord">{location.lat.toFixed(5)}, {location.lng.toFixed(5)}</div><div className="mta-gps-head"><div className="mta-gps-time">{interpol(c.updated,{time:dateTime(location.updatedAt,locale,c.unknown)})}</div><a href={`https://www.google.com/maps?q=${location.lat},${location.lng}`} target="_blank" rel="noreferrer" data-testid={`link-driver-location-${detailDriver.id}`}>{c.map} <ExternalLink size={11}/></a></div></> : <div className="mta-gps-time">{c.gpsNone}</div>}
            </div>}
            {canAssignMtaDriver(selectedTrip.status) && <div className="mta-detail-actions">
              <div className="mta-assignment">
                <select className="mta-control" aria-label={c.chooseDriver} value={driverChoice} onChange={e=>setDriverChoice(e.target.value)} data-testid="select-mta-driver">
                  <option value="">{c.chooseDriver}</option>{drivers.map(driver=><option key={driver.id} value={driver.id}>{driver.name} · {driver.vehicle} · {driver.phone}</option>)}
                </select>
                <IconButton kind="primary" onClick={()=>{const driver=drivers.find(item=>item.id===Number(driverChoice));if(driver)setConfirmAction({kind:'assign',driver,tripId:selectedTrip.id});}} disabled={!driverChoice || controlsDisabled} testId="button-assign-mta-driver"><Check size={14}/>{c.assign}</IconButton>
              </div>
              <IconButton onClick={()=>setConfirmAction({kind:'rematch',tripId:selectedTrip.id})} disabled={controlsDisabled} testId="button-rematch-mta"><RefreshCw size={14}/>{c.rematch}</IconButton>
            </div>}
            {allowedTransitions.map(action=><div className="mta-detail-actions" key={action}>
              <IconButton kind={action==='cancelled'?'danger':'primary'} onClick={()=>setConfirmAction({kind:'status',status:action,tripId:selectedTrip.id})} disabled={controlsDisabled} testId={`button-status-${action}`}>
                {action==='cancelled' ? <X size={14}/> : <Check size={14}/>}
                {action==='cancelled' ? c.cancel : action==='driver_arrived' ? c.arrive : action==='trip_started' ? c.start : c.complete}
              </IconButton>
            </div>)}
          </div>}
      </section>
    </div>
    {confirmAction && <div className="mta-confirm-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setConfirmAction(null);}}>
      <section className="mta-confirm" role="dialog" aria-modal="true" aria-labelledby="mta-confirm-heading">
        <h3 id="mta-confirm-heading">{c.confirmTitle}</h3><p>{formatAction(confirmAction)}</p>
        <div className="mta-confirm-actions"><IconButton onClick={()=>setConfirmAction(null)} disabled={mutationBusy} testId="button-cancel-mta-action">{c.dismiss}</IconButton><IconButton kind="primary" onClick={runAction} disabled={controlsDisabled} testId="button-confirm-mta-action">{mutationBusy ? c.loading : c.confirm}</IconButton></div>
      </section>
    </div>}
  </main>;
}

const TripRow:React.FC<{trip:MtaTrip;active:boolean;c:Copy;locale:string;onSelect:()=>void}> = ({trip,active,c,locale,onSelect}) => {
  return <button type="button" className={`mta-trip ${active?'selected':''}`} onClick={onSelect} data-testid={`row-mta-trip-${trip.id}`}>
    <div className="mta-trip-top"><span className="mta-trip-id">{trip.broker} · {trip.brokerTripId || `#${trip.id}`}</span><span className={`mta-status ${trip.status}`}>{statusLabel(trip.status,c)}</span></div>
    <div className="mta-trip-name">{trip.passengerName || c.unknown}</div>
    <div className="mta-trip-route"><span className="mta-route-line"/><span>{trip.pickupAddress || c.unknown}<br/>{trip.dropoffAddress || c.unknown}</span></div>
    <div className="mta-trip-meta"><span>{dateTime(trip.scheduledTime,locale,c.unknown)}</span><span>{trip.assignedDriverName || c.noDriver}</span></div>
  </button>;
};
function PersonCard({label,name,phone,phoneLabel,phoneFallback,extra}:{label:string;name:string;phone:string;phoneLabel:string;phoneFallback:string;extra?:React.ReactNode}) {
  return <div className="mta-person"><div className="mta-person-label"><UserRound size={13}/>{label}</div><div className="mta-person-name">{name}</div>
    {phone ? <div className="mta-person-line"><Phone size={12}/><a href={`tel:${phone}`} aria-label={`${phoneLabel}: ${phone}`}>{phone}</a></div> : <div className="mta-person-line"><Phone size={12}/>{phoneFallback}</div>}
    {extra && <div className="mta-person-line">{extra}</div>}
  </div>;
}
function DataPoint({label,value}:{label:string;value:string}) {
  return <div className="mta-data-point"><span>{label}</span><strong>{value || '—'}</strong></div>;
}

