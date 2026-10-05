import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle, ArrowDown, ArrowLeft, ArrowUp, CheckCheck, ChevronDown,
  CircleUserRound, Clock3, Headphones, LoaderCircle, LockKeyhole, MessageCircle,
  Plus, RefreshCw, Search, Send, ShieldCheck, SlidersHorizontal, UserRound,
  UsersRound, X
} from 'lucide-react';
import type { UserRole } from '../../types';
import { useI18n } from '../../lib/i18n';
import { supportApi } from '../../lib/supportApi';
import { SupportMessageMedia } from './SupportMessageMedia';
import type {
  NewSupportChat, SupportCategory, SupportChat, SupportMessage, SupportPriority,
  SupportStatus, SupportUserType
} from '../../lib/supportTypes';

interface SupportViewProps {
  currentRole: UserRole;
}

const statusValues: SupportStatus[] = ['open', 'in_progress', 'resolved', 'closed'];
const priorityValues: SupportPriority[] = ['low', 'medium', 'high', 'urgent'];
const categoryValues: SupportCategory[] = [
  'fare_dispute', 'trip_delay', 'vehicle_condition', 'app_issue', 'mta_dispatch',
  'account_access', 'documents', 'safety', 'other'
];
const statusStyle: Record<SupportStatus, string> = {
  open: 'bg-rose-400/10 text-rose-200 border-rose-300/20',
  in_progress: 'bg-amber-300/10 text-amber-100 border-amber-200/20',
  resolved: 'bg-teal-300/10 text-teal-100 border-teal-200/20',
  closed: 'bg-slate-400/10 text-slate-300 border-slate-300/15'
};
const priorityStyle: Record<SupportPriority, string> = {
  low: 'text-slate-400', medium: 'text-sky-200', high: 'text-amber-200', urgent: 'text-rose-200'
};

function mergeMessages(...groups: SupportMessage[][]): SupportMessage[] {
  const bySequence = new Map<number, SupportMessage>();
  groups.flat().forEach((message) => bySequence.set(message.sequence, message));
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
}

function mergeChat(previous: SupportChat | undefined, incoming: SupportChat, preserveOlder = true): SupportChat {
  if (!previous) return incoming;
  const messages = preserveOlder
    ? mergeMessages(previous.messages, incoming.messages)
    : mergeMessages(incoming.messages);
  // The latest page reports older rows even after they have already been loaded.
  // Only an earlier page can change the remaining-history indicator.
  const extendsHistory = incoming.messages.length > 0 && (
    previous.messages.length === 0 || incoming.messages[0].sequence < previous.messages[0].sequence
  );
  const hasMoreMessages = !preserveOlder || extendsHistory
    ? incoming.hasMoreMessages : previous.hasMoreMessages;
  return { ...previous, ...incoming, messages, hasMoreMessages };
}

function uuid(): string {
  return crypto.randomUUID();
}

export const SupportView = ({ currentRole }: SupportViewProps) => {
  const { isRussian } = useI18n();
  const ru = isRussian;
  const text = useCallback((en: string, russian: string) => ru ? russian : en, [ru]);
  const [userType, setUserType] = useState<SupportUserType>('driver');
  const [statusFilter, setStatusFilter] = useState<'all' | SupportStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SupportCategory>('all');
  const [query, setQuery] = useState('');
  const [chats, setChats] = useState<SupportChat[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<SupportChat | null>(null);
  const displayedChatRef = useRef<SupportChat | null>(null);
  displayedChatRef.current = selected;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [savingReply, setSavingReply] = useState(false);
  const [savingCreate, setSavingCreate] = useState(false);
  const [error, setError] = useState('');
  const [chatError, setChatError] = useState('');
  const [replyError, setReplyError] = useState('');
  const [createError, setCreateError] = useState('');
  const [readError, setReadError] = useState('');
  const [readRevision, setReadRevision] = useState(0);
  const [reply, setReply] = useState('');
  const [internalNote, setInternalNote] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState({ userId: '', userName: '', userContact: '', message: '' });
  const [assigneeDraft, setAssigneeDraft] = useState('');
  const listGeneration = useRef(0);
  const selectionGeneration = useRef(0);
  const selectionRef = useRef<string | null>(null);
  const detailReady = useRef(false);
  const listBusy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const activeTypeRef = useRef(userType);
  const replyRequests = useRef(new Map<string, { content: string; note: boolean; id: string }>());
  const [pendingCreate, setPendingCreate] = useState<{
    fingerprint: string;
    id: string;
    draft?: { userId: string; userName: string; userContact: string; message: string };
    userType?: SupportUserType;
  } | null>(() => {
    try {
      const saved = sessionStorage.getItem('at_support_pending_create');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const pendingCreateRef = useRef(pendingCreate);
  const chatPollBusy = useRef(false);
  const updateRequestGeneration = useRef(0);
  const readBusy = useRef(new Set<string>());
  const lastReadSequence = useRef(new Map<string, number>());
  const readCandidate = useRef<{ id: string; throughSequence: number } | null>(null);

  const updateChat = useCallback((chat: SupportChat, preserveOlder = true) => {
    setChats((current) => current.map((item) => item.id === chat.id ? mergeChat(item, chat, preserveOlder) : item));
    setSelected((current) => current?.id === chat.id ? mergeChat(current, chat, preserveOlder) : current);
  }, []);

  const refreshList = useCallback(async (silent = false) => {
    if (!mounted.current || listBusy.current) return;
    listBusy.current = true;
    const generation = ++listGeneration.current;
    const typeAtStart = activeTypeRef.current;
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const result = await supportApi.list();
      if (!mounted.current || generation !== listGeneration.current || typeAtStart !== activeTypeRef.current) return;
      setChats(result);
      setError('');
      const currentId = selectionRef.current;
      if (currentId && !result.some((item) => item.id === currentId)) {
        selectionRef.current = null;
        setSelectedId(null);
        setSelected(null);
      } else if (currentId) {
        const currentSummary = result.find((item) => item.id === currentId);
        if (currentSummary) setSelected((current) => current?.id === currentId ? mergeChat(current, currentSummary) : current);
      }
    } catch (cause) {
      if (generation === listGeneration.current) setError(cause instanceof Error ? cause.message : (ru ? 'Не удалось загрузить обращения.' : 'Could not load conversations.'));
    } finally {
      listBusy.current = false;
      if (generation === listGeneration.current) {
        setLoading(false);
        setRefreshing(false);
      }
      if (mounted.current && (generation !== listGeneration.current || typeAtStart !== activeTypeRef.current))
        void refreshList();
    }
  }, [ru]);

  useEffect(() => {
    activeTypeRef.current = userType;
    listGeneration.current += 1;
    setLoading(true);
    void refreshList();
  }, [userType, refreshList]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshList(true);
      const id = selectionRef.current;
      if (id && detailReady.current && !chatPollBusy.current) {
        chatPollBusy.current = true;
        const generation = selectionGeneration.current;
        void supportApi.get(id).then((fresh) => {
          if (generation === selectionGeneration.current && selectionRef.current === id) {
            const merged = mergeChat(displayedChatRef.current ?? undefined, fresh);
            readCandidate.current = {
              id,
              throughSequence: merged.messages.reduce((max, message) => Math.max(max, message.sequence), 0)
            };
            updateChat(fresh);
            setChatError('');
            setReadRevision((revision) => revision + 1);
          }
        }).catch((cause) => {
          if (generation === selectionGeneration.current && selectionRef.current === id) {
            setChatError(cause instanceof Error ? cause.message : text('Could not refresh this conversation.', 'Не удалось обновить переписку.'));
          }
        }).finally(() => { chatPollBusy.current = false; });
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshList, updateChat, text]);

  useEffect(() => {
    const id = selected?.id;
    const candidate = readCandidate.current;
    if (!id || selectedId !== id || !candidate || candidate.id !== id || readBusy.current.has(id)) return;
    const throughSequence = candidate.throughSequence;
    if ((lastReadSequence.current.get(id) ?? -1) >= throughSequence) return;
    const generation = selectionGeneration.current;
    readBusy.current.add(id);
    void supportApi.markRead(id, throughSequence).then(() => {
      lastReadSequence.current.set(id, throughSequence);
      if (selectionRef.current === id && selectionGeneration.current === generation) {
        setReadError('');
        void refreshList(true);
      }
    }).catch((cause) => {
      if (selectionRef.current === id && selectionGeneration.current === generation) {
        setReadError(cause instanceof Error ? cause.message : text('Could not mark loaded messages as read.', 'Не удалось отметить загруженные сообщения прочитанными.'));
      }
    }).finally(() => {
      readBusy.current.delete(id);
      const latest = readCandidate.current?.id === id ? readCandidate.current.throughSequence : throughSequence;
      if (selectionRef.current === id && lastReadSequence.current.has(id) &&
        latest > (lastReadSequence.current.get(id) ?? -1)) {
        setReadRevision((revision) => revision + 1);
      }
    });
  }, [selected?.id, selectedId, readRevision, refreshList, text]);

  const selectChat = async (id: string) => {
    selectionRef.current = id;
    detailReady.current = false;
    setSelectedId(id);
    setSelected(null);
    setChatError('');
    setReplyError('');
    setLoadingChat(true);
    const generation = ++selectionGeneration.current;
    try {
      const chat = await supportApi.get(id);
      if (generation !== selectionGeneration.current || selectionRef.current !== id) return;
      readCandidate.current = {
        id,
        throughSequence: chat.messages.reduce((max, message) => Math.max(max, message.sequence), 0)
      };
      detailReady.current = true;
      setSelected(chat);
      setAssigneeDraft(chat.assignedTo || '');
      setChatError('');
      setReadError('');
      setReadRevision((revision) => revision + 1);
    } catch (cause) {
      if (generation === selectionGeneration.current) {
        setChatError(cause instanceof Error ? cause.message : text('Could not open this conversation.', 'Не удалось открыть переписку.'));
      }
    } finally {
      if (generation === selectionGeneration.current) setLoadingChat(false);
    }
  };

  const closeChat = () => {
    selectionGeneration.current += 1;
    selectionRef.current = null;
    detailReady.current = false;
    setSelectedId(null);
    setSelected(null);
    setChatError('');
  };

  const filtered = useMemo(() => chats.filter((chat) => {
    if (chat.userType !== userType) return false;
    if (statusFilter !== 'all' && chat.status !== statusFilter) return false;
    if (categoryFilter !== 'all' && chat.category !== categoryFilter) return false;
    const needle = query.trim().toLocaleLowerCase();
    return !needle || [chat.ticketNumber, chat.subject, chat.userName, chat.userId, chat.lastMessage]
      .some((value) => value?.toLocaleLowerCase().includes(needle));
  }), [chats, userType, statusFilter, categoryFilter, query]);

  const unreadDrivers = chats.filter((chat) => chat.userType === 'driver').reduce((sum, chat) => sum + chat.unreadBySupport, 0);
  const unreadPassengers = chats.filter((chat) => chat.userType === 'passenger').reduce((sum, chat) => sum + chat.unreadBySupport, 0);
  const activeCount = chats.filter((chat) => chat.userType === userType && (chat.status === 'open' || chat.status === 'in_progress')).length;

  const submitReply = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !reply.trim() || savingReply) return;
    const content = reply.trim();
    const existingRequest = replyRequests.current.get(selected.id);
    if (existingRequest && (existingRequest.content !== content || existingRequest.note !== internalNote)) {
      setReplyError(text(
        'A previous reply may already have reached the server. Restore and retry that exact message before sending edited content.',
        'Предыдущий ответ мог дойти до сервера. Восстановите и повторите тот же текст, прежде чем отправлять изменения.'
      ));
      return;
    }
    const request = existingRequest ?? { content, note: internalNote, id: uuid() };
    replyRequests.current.set(selected.id, request);
    const submittedNote = internalNote;
    setSavingReply(true);
    setReplyError('');
    try {
      const updated = await supportApi.reply(selected.id, {
        content,
        isInternalNote: internalNote,
        clientMessageId: request.id
      });
      replyRequests.current.delete(selected.id);
      if (selectionRef.current === selected.id) {
        updateChat(updated);
        setReply((current) => current.trim() === content ? '' : current);
        setInternalNote((current) => current === submittedNote ? false : current);
        setReplyError('');
      }
      void refreshList(true);
    } catch (cause) {
      if (selectionRef.current === selected.id) {
        setReplyError(cause instanceof Error ? cause.message : text('Message could not be sent. Retry to continue the same submission.', 'Не удалось отправить сообщение. Повторите попытку для этой же отправки.'));
      }
    } finally {
      setSavingReply(false);
    }
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (savingCreate || !draft.userId.trim() || !draft.userName.trim() || !draft.message.trim()) return;
    const payload: NewSupportChat = {
      userType,
      userId: draft.userId.trim(),
      userName: draft.userName.trim(),
      userContact: draft.userContact.trim() || undefined,
      message: draft.message.trim(),
      requestId: ''
    };
    const fingerprint = JSON.stringify(payload);
    let request = pendingCreateRef.current;
    if (request && request.fingerprint !== fingerprint) {
      setCreateError(text(
        'An earlier create attempt may already have succeeded. Restore and retry that exact request; edited details cannot be submitted as a new conversation yet.',
        'Предыдущая попытка могла создать обращение. Восстановите и повторите тот же запрос; изменённые данные пока нельзя отправить как новое обращение.'
      ));
      return;
    }
    if (!request) {
      request = { fingerprint, id: uuid(), draft: { ...draft }, userType };
      pendingCreateRef.current = request;
      setPendingCreate(request);
      try {
        sessionStorage.setItem('at_support_pending_create', JSON.stringify({ fingerprint, id: request.id, userType }));
      } catch {
        // Keep the idempotency key in memory when session storage is unavailable.
      }
    }
    payload.requestId = request.id;
    const submittedDraft = { ...draft };
    const submittedType = userType;
    setSavingCreate(true);
    setCreateError('');
    try {
      const created = await supportApi.create(payload);
      pendingCreateRef.current = null;
      setPendingCreate(null);
      try {
        sessionStorage.removeItem('at_support_pending_create');
      } catch {
        // Ignore storage cleanup failures.
      }
      setDraft({ userId: '', userName: '', userContact: '', message: '' });
      setCreateOpen(false);
      await refreshList(true);
      await selectChat(created.id);
    } catch (cause) {
      const retry = pendingCreateRef.current ?? { fingerprint, id: payload.requestId || uuid() };
      const withSnapshot = { ...retry, draft: submittedDraft, userType: submittedType };
      pendingCreateRef.current = withSnapshot;
      setPendingCreate(withSnapshot);
      setCreateError(cause instanceof Error ? cause.message : text('Could not create the conversation. Retry without losing the draft.', 'Не удалось создать переписку. Повторите попытку — черновик сохранён.'));
    } finally {
      setSavingCreate(false);
    }
  };

  const updateSelected = async (patch: Partial<Pick<SupportChat, 'status' | 'category' | 'priority' | 'assignedTo'>>) => {
    if (!selected) return;
    const id = selected.id;
    const generation = ++updateRequestGeneration.current;
    try {
      const updated = await supportApi.update(id, patch);
      if (generation === updateRequestGeneration.current && selectionRef.current === id) updateChat(updated);
      if (generation === updateRequestGeneration.current) setChatError('');
      void refreshList(true);
    } catch (cause) {
      if (generation === updateRequestGeneration.current && selectionRef.current === id) {
        setChatError(cause instanceof Error ? cause.message : text('Could not save conversation changes.', 'Не удалось сохранить изменения переписки.'));
      }
    }
  };

  const loadOlder = async () => {
    if (!selected || !selected.hasMoreMessages || olderLoading) return;
    const id = selected.id;
    const firstSequence = selected.messages[0]?.sequence;
    if (firstSequence === undefined) return;
    const generation = selectionGeneration.current;
    setOlderLoading(true);
    try {
      const older = await supportApi.get(id, firstSequence);
      if (selectionRef.current === id && generation === selectionGeneration.current) {
        setChatError('');
        setSelected((current) => current?.id === id ? {
          ...current,
          messages: mergeMessages(older.messages, current.messages),
          hasMoreMessages: older.hasMoreMessages
        } : current);
      }
    } catch (cause) {
      if (selectionRef.current === id && generation === selectionGeneration.current) {
        setChatError(cause instanceof Error ? cause.message : text('Could not load earlier messages.', 'Не удалось загрузить предыдущие сообщения.'));
      }
    } finally {
      setOlderLoading(false);
    }
  };

  const categoryLabel = (category: SupportCategory) => {
    const labels: Record<SupportCategory, [string, string]> = {
      fare_dispute: ['Fare dispute', 'Спор по оплате'],
      trip_delay: ['Trip delay', 'Задержка поездки'],
      vehicle_condition: ['Vehicle condition', 'Состояние автомобиля'],
      app_issue: ['App issue', 'Проблема с приложением'],
      mta_dispatch: ['MTA dispatch', 'Диспетчерская MTA'],
      account_access: ['Account access', 'Доступ к аккаунту'],
      documents: ['Documents', 'Документы'],
      safety: ['Safety', 'Безопасность'],
      other: ['Other', 'Другое']
    };
    return labels[category]?.[ru ? 1 : 0] ?? category;
  };
  const statusLabel = (status: SupportStatus) => ({
    open: text('Open', 'Открыта'),
    in_progress: text('In progress', 'В работе'),
    resolved: text('Resolved', 'Решена'),
    closed: text('Closed', 'Закрыта')
  })[status];
  const priorityLabel = (priority: SupportPriority) => ({
    low: text('Low', 'Низкий'), medium: text('Medium', 'Средний'),
    high: text('High', 'Высокий'), urgent: text('Urgent', 'Срочный')
  })[priority];
  const dateLabel = (date: string, includeDate = false) => new Intl.DateTimeFormat(ru ? 'ru-RU' : 'en-US', {
    ...(includeDate ? { month: 'short', day: 'numeric' } : {}),
    hour: '2-digit', minute: '2-digit'
  }).format(new Date(date));
  const isStaff = ['admin', 'support', 'dispatcher', 'driver_manager', 'finance'].includes(currentRole);
  const pendingReply = selected ? replyRequests.current.get(selected.id) : undefined;

  return (
    <main className="min-h-[100dvh] min-w-0 px-3 py-4 text-slate-100 sm:px-6 sm:py-6">
      <div className="mx-auto min-w-0 max-w-[1500px]">
        <header className="mb-5 flex flex-col gap-4 border-b border-slate-700/70 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-sky-200/70">
              <Headphones size={14} /> {text('Accessible Transit · Service desk', 'Accessible Transit · Служба поддержки')}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-3xl font-semibold tracking-tight text-slate-50 sm:text-[2.35rem]">
                {text('Support inbox', 'Обращения в поддержку')}
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200/15 bg-teal-200/[0.07] px-2.5 py-1 text-xs text-teal-100">
                <span className="h-1.5 w-1.5 rounded-full bg-teal-200" /> {activeCount} {text('active', 'активных')}
              </span>
            </div>
            <p className="mt-1.5 max-w-xl text-sm text-slate-400">
              {text('A clear line between the road and the people who keep it moving.', 'Надёжная связь между дорогой и теми, кто помогает ей двигаться.')}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-[11px] text-slate-500 sm:inline">{text('Updates every 5 seconds', 'Обновление каждые 5 секунд')}</span>
            <button type="button" onClick={() => void refreshList(true)} disabled={refreshing}
              aria-label={text('Refresh conversations', 'Обновить переписки')}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-600/70 bg-slate-800/70 px-3 text-sm text-slate-200 transition hover:border-sky-300/40 hover:bg-slate-700 disabled:opacity-60">
              <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
              <span>{text('Refresh', 'Обновить')}</span>
            </button>
          </div>
        </header>

        <section className="grid w-full min-w-0 grid-cols-1 min-h-[650px] overflow-hidden rounded-2xl border border-slate-700/75 bg-[#18232e] shadow-[0_24px_70px_rgba(5,13,22,0.28)] lg:grid-cols-[minmax(340px,410px)_minmax(0,1fr)]">
          <aside className={`${selectedId ? 'hidden lg:flex' : 'flex'} min-w-0 min-h-[650px] flex-col border-r border-slate-700/70 bg-[#1b2834]`}>
            <div className="border-b border-slate-700/70 px-4 pt-4 sm:px-5">
              <div className="grid grid-cols-2 rounded-xl bg-[#111c26] p-1" role="tablist" aria-label={text('Application type', 'Тип приложения')}>
                {(['driver', 'passenger'] as SupportUserType[]).map((type) => {
                  const active = type === userType;
                  const unread = type === 'driver' ? unreadDrivers : unreadPassengers;
                  return <button key={type} type="button" role="tab" aria-selected={active}
                    onClick={() => { setUserType(type); setSelected(null); setSelectedId(null); selectionRef.current = null; detailReady.current = false; selectionGeneration.current += 1; }}
                    className={`flex min-h-10 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium transition ${active ? 'bg-[#354957] text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'}`}>
                    {type === 'driver' ? <UsersRound size={15} /> : <CircleUserRound size={15} />}
                    {type === 'driver' ? text('Drivers', 'Водители') : text('Passengers', 'Пассажиры')}
                    {unread > 0 && <span className="min-w-5 rounded-full bg-sky-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-900">{unread}</span>}
                  </button>;
                })}
              </div>
              <div className="flex items-center justify-between py-4">
                <div>
                  <h2 className="text-[15px] font-semibold text-slate-100">{text('Conversations', 'Переписки')}</h2>
                  <p className="mt-0.5 text-xs text-slate-500">{filtered.length} {text('results', 'обращений')}</p>
                </div>
                {isStaff && <button type="button" onClick={() => {
                  setCreateError('');
                  if (pendingCreate?.userType) setUserType(pendingCreate.userType);
                  if (pendingCreate?.draft) setDraft(pendingCreate.draft);
                  setCreateOpen(true);
                }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-200 px-3 py-2 text-xs font-semibold text-[#14222c] transition hover:bg-sky-100">
                  <Plus size={14} /> {text('New conversation', 'Новое обращение')}
                </button>}
              </div>
              <label className="relative mb-3 block">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input value={query} onChange={(event) => setQuery(event.target.value)}
                  placeholder={text('Search people or messages', 'Поиск людей и сообщений')}
                  aria-label={text('Search conversations', 'Поиск переписок')}
                  className="h-10 w-full rounded-xl border border-slate-700 bg-[#14202a] pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-sky-200/50" />
              </label>
              <div className="mb-4 grid grid-cols-2 gap-2">
                <label className="relative">
                  <SlidersHorizontal size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                  <select aria-label={text('Filter by status', 'Фильтр по статусу')} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                    className="h-9 w-full appearance-none rounded-lg border border-slate-700 bg-[#14202a] pl-8 pr-7 text-xs text-slate-300 outline-none focus:border-sky-200/50">
                    <option value="all">{text('All statuses', 'Все статусы')}</option>
                    {statusValues.map((status) => <option value={status} key={status}>{statusLabel(status)}</option>)}
                  </select><ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                </label>
                <label className="relative">
                  <select aria-label={text('Filter by category', 'Фильтр по категории')} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value as typeof categoryFilter)}
                    className="h-9 w-full appearance-none rounded-lg border border-slate-700 bg-[#14202a] px-2.5 pr-7 text-xs text-slate-300 outline-none focus:border-sky-200/50">
                    <option value="all">{text('All categories', 'Все категории')}</option>
                    {categoryValues.map((category) => <option key={category} value={category}>{categoryLabel(category)}</option>)}
                  </select><ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                </label>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading && chats.length === 0 ? <div className="space-y-2 p-4" aria-label={text('Loading conversations', 'Загрузка переписок')}>
                {[1, 2, 3, 4].map((item) => <div key={item} className="animate-pulse rounded-xl border border-slate-700/50 p-4"><div className="mb-3 h-3 w-1/3 rounded bg-slate-700" /><div className="mb-2 h-4 w-3/4 rounded bg-slate-700/80" /><div className="h-3 w-full rounded bg-slate-800" /></div>)}
              </div> : error ? <div role="alert" className="m-4 rounded-xl border border-rose-200/20 bg-rose-200/[0.06] p-4 text-sm text-rose-100">
                <AlertCircle size={17} className="mb-2" />{error}<button type="button" onClick={() => void refreshList()} className="mt-3 block font-semibold underline">{text('Try again', 'Повторить')}</button>
              </div> : filtered.length === 0 ? <div className="mx-4 mt-8 rounded-2xl border border-dashed border-slate-600/70 px-5 py-8 text-center">
                <MessageCircle size={25} className="mx-auto mb-3 text-slate-500" />
                <p className="text-sm font-medium text-slate-300">{text('No conversations here yet', 'Здесь пока нет переписок')}</p>
                <p className="mx-auto mt-1.5 max-w-[230px] text-xs leading-relaxed text-slate-500">{text('Try another filter, or open a conversation for a user.', 'Измените фильтры или создайте обращение от имени пользователя.')}</p>
              </div> : filtered.map((chat) => {
                const active = selectedId === chat.id;
                return <button key={chat.id} type="button" onClick={() => void selectChat(chat.id)}
                  aria-current={active ? 'true' : undefined}
                  className={`block w-full border-b border-slate-700/50 px-4 py-4 text-left transition sm:px-5 ${active ? 'bg-[#2b3d4a]' : 'hover:bg-[#23333f]'}`}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] tracking-wide text-sky-200/75">{chat.ticketNumber}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusStyle[chat.status]}`}>{statusLabel(chat.status)}</span>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-100">{chat.subject || chat.lastMessage}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
                        <UserRound size={12} /><span className="truncate">{chat.userName}</span>
                        <span className="text-slate-600">·</span><span>{categoryLabel(chat.category)}</span>
                      </div>
                    </div>
                    <time className="shrink-0 pt-0.5 text-[10px] text-slate-500">{dateLabel(chat.updatedAt)}</time>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-xs text-slate-400">{chat.lastMessage}</p>
                    <span className={`shrink-0 text-[10px] font-semibold uppercase tracking-wider ${priorityStyle[chat.priority]}`}>{priorityLabel(chat.priority)}</span>
                  </div>
                  {chat.unreadBySupport > 0 && <span className="mt-2 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-200"><span className="h-1.5 w-1.5 rounded-full bg-sky-200" />{chat.unreadBySupport} {text('unread', 'непрочитано')}</span>}
                </button>;
              })}
            </div>
            <footer className="flex items-center justify-between border-t border-slate-700/60 px-5 py-3 text-[10px] text-slate-500">
              <span>{text('Accessible Transit support', 'Поддержка Accessible Transit')}</span><span>{text('Live queue', 'Актуальная очередь')}</span>
            </footer>
          </aside>

          <section className={`${selectedId ? 'flex' : 'hidden lg:flex'} min-w-0 min-h-[650px] flex-col bg-[#17232d]`}>
            {!selectedId ? <div className="m-auto max-w-md px-8 text-center">
              <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-[22px] border border-sky-100/15 bg-sky-100/[0.06] text-sky-100"><MessageCircle size={27} /></div>
              <h2 className="font-display text-2xl font-semibold text-slate-100">{text('Room to resolve things.', 'Место, где решаются вопросы.')}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{text('Choose a conversation to see the full history, respond, and keep every detail in one place.', 'Выберите переписку, чтобы увидеть историю, ответить и сохранить все детали в одном месте.')}</p>
              <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-800/50 px-3 py-1.5 text-xs text-slate-400"><ShieldCheck size={14} className="text-teal-200" />{text('Private staff workspace', 'Закрытое рабочее пространство')}</div>
            </div> : loadingChat && !selected ? <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-slate-400"><LoaderCircle size={23} className="animate-spin text-sky-200" />{text('Opening conversation…', 'Открываем переписку…')}</div> : selected ? <>
              <div className="flex items-center gap-3 border-b border-slate-700/70 bg-[#1b2934] px-4 py-3.5 sm:px-6">
                <button type="button" onClick={closeChat} aria-label={text('Back to conversations', 'Назад к перепискам')} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-700/70 hover:text-white lg:hidden"><ArrowLeft size={18} /></button>
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#314756] text-sm font-semibold text-sky-100">{selected.userName.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-sm font-semibold text-slate-100">{selected.subject || text('Support conversation', 'Переписка с поддержкой')}</h2>
                    <span className="font-mono text-[10px] text-sky-200/70">{selected.ticketNumber}</span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-400">{selected.userName} <span className="text-slate-600">·</span> {selected.userType === 'driver' ? text('Driver', 'Водитель') : text('Passenger', 'Пассажир')} <span className="text-slate-600">·</span> {selected.userId}{selected.userContact ? ` · ${selected.userContact}` : ''}</p>
                </div>
                <button type="button" onClick={closeChat} aria-label={text('Close conversation', 'Закрыть переписку')} className="hidden h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-slate-700/70 hover:text-white lg:grid"><X size={17} /></button>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-700/60 bg-[#1a2731] px-4 py-3 sm:px-6">
                <label className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                  {text('Status', 'Статус')}
                  <select value={selected.status} onChange={(e) => void updateSelected({ status: e.target.value as SupportStatus })}
                    aria-label={text('Change status', 'Изменить статус')}
                    className={`h-7 rounded-md border bg-[#15212b] px-2 text-xs font-medium normal-case tracking-normal outline-none focus:border-sky-200/50 ${statusStyle[selected.status]}`}>
                    {statusValues.map((status) => <option value={status} key={status}>{statusLabel(status)}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                  {text('Category', 'Категория')}
                  <select value={selected.category} onChange={(e) => void updateSelected({ category: e.target.value as SupportCategory })}
                    aria-label={text('Change category', 'Изменить категорию')}
                    className="h-7 max-w-[160px] rounded-md border border-slate-700 bg-[#15212b] px-2 text-xs normal-case tracking-normal text-slate-300 outline-none focus:border-sky-200/50">
                    {categoryValues.map((category) => <option value={category} key={category}>{categoryLabel(category)}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                  {text('Priority', 'Приоритет')}
                  <select value={selected.priority} onChange={(e) => void updateSelected({ priority: e.target.value as SupportPriority })}
                    aria-label={text('Change priority', 'Изменить приоритет')}
                    className="h-7 rounded-md border border-slate-700 bg-[#15212b] px-2 text-xs normal-case tracking-normal text-slate-300 outline-none focus:border-sky-200/50">
                    {priorityValues.map((priority) => <option value={priority} key={priority}>{priorityLabel(priority)}</option>)}
                  </select>
                </label>
                <span className="ml-auto hidden items-center gap-1.5 text-[10px] text-slate-500 md:inline-flex"><Clock3 size={12} />{text('Updated', 'Обновлено')} {dateLabel(selected.updatedAt, true)}</span>
              </div>
              {chatError && <div role="alert" className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-rose-200/20 bg-rose-200/[0.06] px-3 py-2 text-xs text-rose-100 sm:mx-6"><span>{chatError}</span><button type="button" onClick={() => setChatError('')} aria-label={text('Dismiss error', 'Закрыть сообщение')}><X size={14} /></button></div>}
              {readError && <div role="alert" className="mx-4 mt-2 flex items-center justify-between gap-3 rounded-lg border border-amber-200/20 bg-amber-100/[0.06] px-3 py-2 text-xs text-amber-100 sm:mx-6">
                <span>{text('Loaded messages were not marked as read.', 'Загруженные сообщения не отмечены прочитанными.')} {readError}</span>
                <button type="button" onClick={() => setReadRevision((revision) => revision + 1)} className="shrink-0 font-semibold underline">{text('Retry', 'Повторить')}</button>
              </div>}
              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-8">
                {selected.hasMoreMessages && <div className="text-center"><button type="button" onClick={() => void loadOlder()} disabled={olderLoading} className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs text-slate-300 hover:border-slate-500 disabled:opacity-60">
                  {olderLoading ? <LoaderCircle size={13} className="animate-spin" /> : <ArrowUp size={13} />}{text('Load earlier messages', 'Загрузить предыдущие сообщения')}
                </button></div>}
                {selected.messages.length === 0 ? <div className="py-12 text-center text-sm text-slate-500">{text('No messages in this conversation yet.', 'В этой переписке пока нет сообщений.')}</div> : selected.messages.map((message) => {
                  const isStaffMessage = message.senderRole === 'support_agent';
                  const isOwnSide = isStaffMessage;
                  return <article key={`${message.sequence}-${message.id}`} className={`flex ${isOwnSide ? 'justify-end' : 'justify-start'}`}>
                    <div className={`min-w-0 max-w-[88%] sm:max-w-[75%] ${isOwnSide ? 'items-end' : 'items-start'} flex flex-col`}>
                      {message.isInternalNote && <span className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-amber-200/20 bg-amber-100/[0.07] px-2 py-1 text-[10px] font-semibold text-amber-100"><LockKeyhole size={11} />{text('INTERNAL NOTE · STAFF ONLY', 'ВНУТРЕННЯЯ ЗАПИСКА · ТОЛЬКО ДЛЯ КОМАНДЫ')}</span>}
                      <div className={`mb-1.5 flex items-center gap-2 px-1 text-[10px] text-slate-500 ${isOwnSide ? 'flex-row-reverse' : ''}`}>
                        <span className="font-medium text-slate-300">{message.senderName}</span><time>{dateLabel(message.timestamp, true)}</time>
                      </div>
                      <div className={`rounded-2xl px-4 py-3 text-[13px] leading-relaxed shadow-sm ${message.isInternalNote
                        ? 'rounded-tr-sm border border-amber-200/20 bg-[#3a3428] text-amber-50'
                        : isOwnSide ? 'rounded-tr-sm bg-[#bdd7df] text-[#1b2b32]' : 'rounded-tl-sm border border-slate-600/70 bg-[#263641] text-slate-100'}`}>
                        <SupportMessageMedia attachments={message.attachments} location={message.location} locale={ru ? 'ru-RU' : 'en-US'}
                          labels={{ location: text('Shared location', 'Геопозиция'), accuracy: text('accuracy', 'точность'), openMap: text('Open in map', 'Открыть на карте'), download: text('Download', 'Скачать') }} />
                        {!((message.attachments?.length || message.location) && ['Shared attachment', 'Shared location'].includes(message.content)) &&
                          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>}
                      </div>
                      {isOwnSide && <span className="mt-1 mr-1 inline-flex items-center gap-1 text-[9px] text-slate-500"><CheckCheck size={12} />{text('Sent', 'Отправлено')}</span>}
                    </div>
                  </article>;
                })}
              </div>
              <div className="border-t border-slate-700/70 bg-[#1b2934] px-4 py-3 sm:px-6 sm:py-4">
                {isStaff && <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <label className={`inline-flex cursor-pointer items-center gap-2 text-xs ${internalNote ? 'text-amber-100' : 'text-slate-400'}`}>
                    <input type="checkbox" checked={internalNote} onChange={(e) => setInternalNote(e.target.checked)} className="h-4 w-4 accent-amber-300" />
                    <LockKeyhole size={13} />{text('Internal note — visible to staff only', 'Внутренняя заметка — видна только команде')}
                  </label>
                  <div className="flex items-center gap-2">
                    <label className="text-[10px] uppercase tracking-wider text-slate-500" htmlFor="support-assignee">{text('Assigned to', 'Ответственный')}</label>
                    <input id="support-assignee" value={assigneeDraft} onChange={(e) => setAssigneeDraft(e.target.value)}
                      onBlur={() => { if (assigneeDraft !== selected.assignedTo) void updateSelected({ assignedTo: assigneeDraft.trim() }); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                      placeholder={text('Unassigned', 'Не назначен')}
                      className="h-8 w-32 rounded-md border border-slate-700 bg-[#14202a] px-2 text-xs text-slate-200 outline-none focus:border-sky-200/50" />
                  </div>
                </div>}
                {replyError && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-rose-200">
                  <AlertCircle size={14} /><span className="flex-1">{replyError}</span>
                  {pendingReply && <button type="button" onClick={() => {
                    setReply(pendingReply.content);
                    setInternalNote(pendingReply.note);
                  }} className="shrink-0 font-semibold underline">{text('Restore exact message', 'Восстановить исходный текст')}</button>}
                </div>}
                <form onSubmit={(event) => void submitReply(event)} className={`flex items-end gap-2 rounded-xl border p-2 ${internalNote ? 'border-amber-200/25 bg-[#2a2925]' : 'border-slate-600/70 bg-[#121e27]'}`}>
                  <textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={2}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
                    placeholder={internalNote ? text('Write a private staff note…', 'Напишите внутреннюю заметку…') : text('Write a reply…', 'Напишите ответ…')}
                    aria-label={text('Message', 'Сообщение')}
                    className="min-w-0 max-h-36 min-h-[46px] flex-1 resize-y bg-transparent px-2 py-2 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 outline-none" />
                  <button type="submit" disabled={!reply.trim() || savingReply} className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${internalNote ? 'bg-amber-200 text-[#342b1c] hover:bg-amber-100' : 'bg-sky-200 text-[#1b2b32] hover:bg-sky-100'}`}>
                    {savingReply ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
                    <span className="hidden sm:inline">{savingReply ? text('Sending', 'Отправка') : text('Send', 'Отправить')}</span>
                  </button>
                </form>
                <p className="mt-2 px-1 text-[10px] text-slate-500">{text('Enter to send · Shift + Enter for a new line', 'Enter — отправить · Shift + Enter — новая строка')}</p>
              </div>
            </> : <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <AlertCircle size={25} className="text-rose-200" /><p className="text-sm text-slate-300">{chatError || text('This conversation could not be opened.', 'Не удалось открыть переписку.')}</p>
              <button type="button" onClick={() => selectedId && void selectChat(selectedId)} className="rounded-lg border border-slate-600 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700">{text('Retry', 'Повторить')}</button>
            </div>}
          </section>
        </section>
      </div>

      {createOpen && <div className="fixed inset-0 z-[100] flex items-end justify-center bg-[#071018]/75 p-0 backdrop-blur-sm sm:items-center sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !savingCreate) setCreateOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="support-create-title" className="max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl border border-slate-600/70 bg-[#1c2a35] p-5 shadow-2xl sm:max-w-lg sm:rounded-2xl sm:p-6">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <span className="mb-2 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-200/70"><Plus size={12} />{text('Staff initiated', 'Создание командой')}</span>
              <h2 id="support-create-title" className="font-display text-xl font-semibold">{text('Start a conversation', 'Новое обращение')}</h2>
              <p className="mt-1 text-xs text-slate-400">{text('The first message is classified automatically by the service.', 'Категория первого сообщения определяется автоматически.')}</p>
            </div>
            <button type="button" disabled={savingCreate} onClick={() => setCreateOpen(false)} aria-label={text('Close', 'Закрыть')} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-700 disabled:opacity-50"><X size={17} /></button>
          </div>
          {createError && <div role="alert" className="mb-4 rounded-lg border border-rose-200/20 bg-rose-200/[0.06] p-3 text-xs text-rose-100">{createError}</div>}
          {pendingCreate && <div className="mb-4 rounded-lg border border-amber-200/25 bg-amber-100/[0.06] p-3 text-xs leading-relaxed text-amber-100">
            <p>{text('A previous request may have reached the server. Only retry the exact same request to safely resolve it; edited details will not create a second conversation.', 'Предыдущий запрос мог дойти до сервера. Для безопасного завершения повторите только тот же запрос; изменённые данные не создадут вторую переписку.')}</p>
            {pendingCreate.draft && <button type="button" disabled={savingCreate} onClick={() => {
              setDraft(pendingCreate.draft!);
              if (pendingCreate.userType) setUserType(pendingCreate.userType);
              setCreateError('');
            }} className="mt-2 font-semibold underline disabled:opacity-50">{text('Restore exact request', 'Восстановить исходный запрос')}</button>}
          </div>}
          <form onSubmit={(event) => void submitCreate(event)} className="space-y-4">
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#14202a] p-1">
              {(['driver', 'passenger'] as SupportUserType[]).map((type) => <button key={type} type="button" disabled={savingCreate} onClick={() => setUserType(type)} className={`rounded-md py-2 text-xs font-medium disabled:opacity-50 ${userType === type ? 'bg-[#405667] text-white' : 'text-slate-400'}`}>{type === 'driver' ? text('Driver', 'Водитель') : text('Passenger', 'Пассажир')}</button>)}
            </div>
            <label className="block text-xs font-medium text-slate-300">{text('User ID', 'ID пользователя')} <span className="text-rose-200">*</span>
              <input required disabled={savingCreate} value={draft.userId} onChange={(e) => setDraft({ ...draft, userId: e.target.value })} className="mt-1.5 h-10 w-full rounded-lg border border-slate-600 bg-[#14202a] px-3 text-sm text-white outline-none focus:border-sky-200/60 disabled:opacity-60" />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-300">{text('Full name', 'Имя и фамилия')} <span className="text-rose-200">*</span>
                <input required disabled={savingCreate} value={draft.userName} onChange={(e) => setDraft({ ...draft, userName: e.target.value })} className="mt-1.5 h-10 w-full rounded-lg border border-slate-600 bg-[#14202a] px-3 text-sm text-white outline-none focus:border-sky-200/60 disabled:opacity-60" />
              </label>
              <label className="block text-xs font-medium text-slate-300">{text('Contact (optional)', 'Контакт (необязательно)')}
                <input disabled={savingCreate} value={draft.userContact} onChange={(e) => setDraft({ ...draft, userContact: e.target.value })} className="mt-1.5 h-10 w-full rounded-lg border border-slate-600 bg-[#14202a] px-3 text-sm text-white outline-none focus:border-sky-200/60 disabled:opacity-60" />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-300">{text('Opening message from support', 'Первое сообщение от поддержки')} <span className="text-rose-200">*</span>
              <textarea required disabled={savingCreate} rows={4} value={draft.message} onChange={(e) => setDraft({ ...draft, message: e.target.value })} placeholder={text('Describe the issue in the user’s own words…', 'Опишите проблему словами пользователя…')} className="mt-1.5 w-full resize-y rounded-lg border border-slate-600 bg-[#14202a] px-3 py-2.5 text-sm leading-relaxed text-white outline-none placeholder:text-slate-500 focus:border-sky-200/60 disabled:opacity-60" />
            </label>
            <div className="flex items-center gap-2 rounded-lg border border-sky-200/10 bg-sky-200/[0.04] p-3 text-xs leading-relaxed text-slate-400"><ShieldCheck size={15} className="shrink-0 text-sky-200" />{text('Category is assigned from the first message after submission.', 'Категория будет назначена по первому сообщению после отправки.')}</div>
            <div className="flex justify-end gap-2 border-t border-slate-700/70 pt-4">
              <button type="button" disabled={savingCreate} onClick={() => setCreateOpen(false)} className="rounded-lg px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">{text('Cancel', 'Отмена')}</button>
              <button type="submit" disabled={savingCreate || !draft.userId.trim() || !draft.userName.trim() || !draft.message.trim()} className="inline-flex items-center gap-2 rounded-lg bg-sky-200 px-4 py-2 text-xs font-semibold text-[#162630] hover:bg-sky-100 disabled:opacity-50">
                {savingCreate ? <LoaderCircle size={14} className="animate-spin" /> : <ArrowDown size={14} />}{savingCreate ? text('Creating…', 'Создание…') : text('Create conversation', 'Создать обращение')}
              </button>
            </div>
          </form>
        </section>
      </div>}
    </main>
  );
};