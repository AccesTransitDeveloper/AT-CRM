import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ChangeEvent } from 'react';
import {
  AlertCircle, Check, FilePlus2, FileText, LoaderCircle, LockKeyhole, MapPin,
  Navigation, Send, X
} from 'lucide-react';
import { supportApi } from '../../lib/supportApi';
import type { SupportAttachment, SupportChat, SupportLocation } from '../../lib/supportTypes';

interface DraftFile {
  key: string;
  file: File;
  uploadId: string;
  attachment?: SupportAttachment;
  uploading?: boolean;
  error?: string;
}
interface ComposerDraft {
  content: string;
  isInternalNote: boolean;
  files: DraftFile[];
  location: SupportLocation | null;
  latitude: string;
  longitude: string;
  locationLabel: string;
  error: string;
}
interface PendingReply {
  fingerprint: string;
  id: string;
  snapshot: ComposerDraft;
}
interface SupportReplyComposerProps {
  chatId: string;
  isStaff: boolean;
  assignedTo: string;
  onAssigneeChange: (value: string) => void;
  onAssign: () => void;
  onSendSuccess: (chat: SupportChat) => void;
  text: (english: string, russian: string) => string;
}

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'avif', 'pdf', 'txt', 'csv',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'zip', '7z', 'rar',
  'mp3', 'wav', 'm4a', 'ogg', 'mp4', 'mov', 'webm'
]);
const drafts = new Map<string, ComposerDraft>();
const pendingReplies = new Map<string, PendingReply>();
const inFlightChats = new Set<string>();
const draftListeners = new Map<string, Set<(draft: ComposerDraft, busy: boolean) => void>>();

function publishDraft(chatId: string, draft: ComposerDraft): void {
  drafts.set(chatId, draft);
  draftListeners.get(chatId)?.forEach((listener) => listener(copyDraft(draft), inFlightChats.has(chatId)));
}

function newDraft(): ComposerDraft {
  return {
    content: '', isInternalNote: false, files: [], location: null,
    latitude: '', longitude: '', locationLabel: '', error: ''
  };
}
function copyDraft(draft: ComposerDraft): ComposerDraft {
  return { ...draft, files: draft.files.map((file) => ({ ...file })) };
}
function makeFingerprint(draft: ComposerDraft): string {
  return JSON.stringify({
    content: draft.content.trim(),
    isInternalNote: draft.isInternalNote,
    files: draft.files.map((file) => ({
      uploadId: file.uploadId,
      attachmentId: file.attachment?.id ?? null,
      fileName: file.file.name,
      size: file.file.size
    })),
    location: draft.location ? {
      latitude: draft.location.latitude,
      longitude: draft.location.longitude,
      ...(draft.location.label ? { label: draft.location.label } : {})
    } : null
  });
}
function prettySize(size: number): string {
  return size < 1024 * 1024 ? `${(size / 1024).toFixed(0)} KB` : `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

export const SupportReplyComposer = ({
  chatId, isStaff, assignedTo, onAssigneeChange, onAssign, onSendSuccess, text
}: SupportReplyComposerProps) => {
  const [draft, setDraft] = useState<ComposerDraft>(() => copyDraft(drafts.get(chatId) ?? newDraft()));
  const [saving, setSaving] = useState(() => inFlightChats.has(chatId));
  const [locationEditor, setLocationEditor] = useState(false);
  const [geolocationBusy, setGeolocationBusy] = useState(false);
  const [geolocationError, setGeolocationError] = useState('');
  const [composerError, setComposerError] = useState('');
  const mounted = useRef(false);
  const busy = useRef(inFlightChats.has(chatId));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const updateDraft = (next: ComposerDraft) => {
    draftRef.current = next;
    publishDraft(chatId, next);
    if (mounted.current) setDraft(next);
  };
  useEffect(() => {
    mounted.current = true;
    const listeners = draftListeners.get(chatId) ?? new Set<(draft: ComposerDraft, busy: boolean) => void>();
    const listener = (latest: ComposerDraft, isBusy: boolean) => {
      busy.current = isBusy;
      draftRef.current = latest;
      setDraft(latest);
      setSaving(isBusy);
    };
    listeners.add(listener);
    draftListeners.set(chatId, listeners);
    return () => {
      mounted.current = false;
      listeners.delete(listener);
      if (!listeners.size) draftListeners.delete(chatId);
    };
  }, []);

  const pending = pendingReplies.get(chatId);
  const lockedToExactRetry = Boolean(pending && makeFingerprint(draft) !== pending.fingerprint);
  const hasPayload = Boolean(draft.content.trim() || draft.files.length || draft.location);
  const formDisabled = saving;

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.currentTarget.files ?? []) as File[];
    event.currentTarget.value = '';
    if (!chosen.length) return;
    const next = copyDraft(draftRef.current);
    const accepted: DraftFile[] = [];
    const issues: string[] = [];
    for (const file of chosen) {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!ALLOWED_EXTENSIONS.has(extension)) {
        issues.push(text(`${file.name}: file type is not supported.`, `${file.name}: этот тип файла не поддерживается.`));
      } else if (file.size > MAX_FILE_SIZE) {
        issues.push(text(`${file.name}: maximum size is 4 MiB.`, `${file.name}: максимальный размер — 4 МиБ.`));
      } else if (next.files.length + accepted.length >= 5) {
        issues.push(text('A message can include up to 5 files.', 'К сообщению можно приложить не более 5 файлов.'));
      } else {
        accepted.push({ key: crypto.randomUUID(), file, uploadId: crypto.randomUUID() });
      }
    }
    next.files.push(...accepted);
    next.error = issues.join(' ');
    setComposerError('');
    updateDraft(next);
  };

  const useCurrentLocation = () => {
    setGeolocationError('');
    setLocationEditor(true);
    if (!navigator.geolocation) {
      setGeolocationError(text('Location is not available in this browser. Enter coordinates manually.', 'Геолокация недоступна в этом браузере. Введите координаты вручную.'));
      return;
    }
    setGeolocationBusy(true);
    navigator.geolocation.getCurrentPosition((position) => {
      const latitude = position.coords.latitude;
      const longitude = position.coords.longitude;
      const next = copyDraft(draftRef.current);
      next.location = { latitude, longitude, ...(next.locationLabel.trim() ? { label: next.locationLabel.trim() } : {}) };
      next.latitude = String(latitude);
      next.longitude = String(longitude);
      updateDraft(next);
      setGeolocationBusy(false);
    }, (error) => {
      setGeolocationError(error.code === error.PERMISSION_DENIED
        ? text('Location permission was denied. You can enter coordinates manually.', 'Доступ к геопозиции запрещён. Можно ввести координаты вручную.')
        : text('Could not get your location. Enter coordinates manually.', 'Не удалось получить геопозицию. Введите координаты вручную.'));
      setGeolocationBusy(false);
    }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 0 });
  };

  const setManualLocation = () => {
    const latitude = Number(draft.latitude);
    const longitude = Number(draft.longitude);
    if (!draft.latitude.trim() || !draft.longitude.trim() || !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      setGeolocationError(text('Enter a valid latitude (−90 to 90) and longitude (−180 to 180).', 'Введите корректные широту (от −90 до 90) и долготу (от −180 до 180).'));
      return;
    }
    const next = copyDraft(draftRef.current);
    next.location = { latitude, longitude, ...(next.locationLabel.trim() ? { label: next.locationLabel.trim() } : {}) };
    updateDraft(next);
    setGeolocationError('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy.current || geolocationBusy || !hasPayload) return;
    const exactPending = pendingReplies.get(chatId);
    if (exactPending && makeFingerprint(draftRef.current) !== exactPending.fingerprint) {
      setComposerError(text(
        'A previous reply may already have reached the server. Restore and retry that exact message, including its files and location, before changing it.',
        'Предыдущий ответ мог дойти до сервера. Восстановите и повторите именно это сообщение вместе с файлами и геопозицией, прежде чем менять его.'
      ));
      return;
    }
    if (lockedToExactRetry) {
      setComposerError(text(
        'A previous reply may already have reached the server. Restore and retry that exact message, including its files and location, before changing it.',
        'Предыдущий ответ мог дойти до сервера. Восстановите и повторите именно это сообщение вместе с файлами и геопозицией, прежде чем менять его.'
      ));
      return;
    }
    busy.current = true;
    inFlightChats.add(chatId);
    setSaving(true);
    setComposerError('');
    let working = copyDraft(draftRef.current);
    try {
      for (let index = 0; index < working.files.length; index += 1) {
        const item = working.files[index];
        if (item.attachment) continue;
        item.uploading = true;
        item.error = undefined;
        updateDraft(copyDraft(working));
        try {
          const attachment = await supportApi.upload(chatId, item.file, item.uploadId);
          item.attachment = attachment;
          item.uploading = false;
          working = copyDraft(working);
          updateDraft(working);
        } catch (cause) {
          item.uploading = false;
          item.error = cause instanceof Error ? cause.message : text('Upload failed.', 'Не удалось загрузить файл.');
          working = copyDraft(working);
          updateDraft(working);
          throw new Error(item.error);
        }
      }
      const fingerprint = makeFingerprint(working);
      const previous = pendingReplies.get(chatId);
      if (previous && previous.fingerprint !== fingerprint) {
        setComposerError(text(
          'A previous reply may already have reached the server. Restore the exact message before retrying.',
          'Предыдущий ответ мог дойти до сервера. Восстановите исходное сообщение перед повторной отправкой.'
        ));
        return;
      }
      const request = previous ?? { fingerprint, id: crypto.randomUUID(), snapshot: copyDraft(working) };
      pendingReplies.set(chatId, request);
      const updated = await supportApi.reply(chatId, {
        content: working.content.trim(),
        isInternalNote: working.isInternalNote,
        clientMessageId: request.id,
        ...(working.files.length ? { attachmentIds: working.files.map((file) => file.attachment!.id) } : {}),
        ...(working.location ? { location: working.location } : {})
      });
      pendingReplies.delete(chatId);
      drafts.delete(chatId);
      if (mounted.current) {
        updateDraft(newDraft());
        setComposerError('');
        onSendSuccess(updated);
      }
    } catch (cause) {
      const latest = drafts.get(chatId) ?? working;
      if (mounted.current) updateDraft(latest);
      setComposerError(cause instanceof Error
        ? cause.message
        : text('Message could not be sent. Retry to continue the same submission.', 'Не удалось отправить сообщение. Повторите попытку для этой же отправки.'));
    } finally {
      busy.current = false;
      inFlightChats.delete(chatId);
      draftListeners.get(chatId)?.forEach((listener) => listener(copyDraft(drafts.get(chatId) ?? newDraft()), false));
      if (mounted.current) setSaving(false);
    }
  };

  const removeFile = (key: string) => {
    const next = copyDraft(draftRef.current);
    next.files = next.files.filter((item) => item.key !== key);
    updateDraft(next);
  };
  const restoreExact = () => {
    const exact = pendingReplies.get(chatId);
    if (!exact) return;
    updateDraft(copyDraft(exact.snapshot));
    setComposerError('');
  };

  return <div className="border-t border-slate-700/70 bg-[#1b2934] px-4 py-3 sm:px-6 sm:py-4">
    {isStaff && <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <label className={`inline-flex cursor-pointer items-center gap-2 text-xs ${draft.isInternalNote ? 'text-amber-100' : 'text-slate-400'}`}>
        <input type="checkbox" checked={draft.isInternalNote} disabled={formDisabled}
          onChange={(event) => updateDraft({ ...draftRef.current, isInternalNote: event.target.checked })}
          className="h-4 w-4 accent-amber-300" />
        <LockKeyhole size={13} />{text('Internal note — visible to staff only', 'Внутренняя заметка — видна только команде')}
      </label>
      <div className="flex items-center gap-2">
        <label className="text-[10px] uppercase tracking-wider text-slate-500" htmlFor={`support-assignee-${chatId}`}>{text('Assigned to', 'Ответственный')}</label>
        <input id={`support-assignee-${chatId}`} value={assignedTo} disabled={formDisabled} onChange={(event) => onAssigneeChange(event.target.value)}
          onBlur={onAssign} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
          placeholder={text('Unassigned', 'Не назначен')}
          className="h-8 w-32 rounded-md border border-slate-700 bg-[#14202a] px-2 text-xs text-slate-200 outline-none focus:border-sky-200/50 disabled:opacity-50" />
      </div>
    </div>}

    {pending && <div className="mb-2 rounded-lg border border-amber-200/20 bg-amber-100/[0.05] px-3 py-2 text-xs text-amber-100">
      <span>{text('This message may already have been delivered. Retry the exact same content and media.', 'Это сообщение могло быть доставлено. Повторите отправку с тем же текстом и вложениями.')}</span>
      <button type="button" disabled={formDisabled} onClick={restoreExact} className="ml-2 font-semibold underline disabled:opacity-50">{text('Restore exact message', 'Восстановить сообщение')}</button>
    </div>}
    {(composerError || draft.error || geolocationError) && <div role="alert" className="mb-2 flex flex-wrap items-start gap-2 text-xs text-rose-200">
      <AlertCircle size={14} className="mt-0.5 shrink-0" /><span className="min-w-0 flex-1">{composerError || draft.error || geolocationError}</span>
      {(draft.error || geolocationError) && <button type="button" onClick={() => {
        const next = copyDraft(draftRef.current); next.error = ''; updateDraft(next); setGeolocationError('');
      }} aria-label={text('Dismiss error', 'Закрыть сообщение')}><X size={14} /></button>}
    </div>}

    <form onSubmit={(event) => void submit(event)} className={`rounded-xl border p-2 ${draft.isInternalNote ? 'border-amber-200/25 bg-[#2a2925]' : 'border-slate-600/70 bg-[#121e27]'}`}>
      {draft.files.length > 0 && <ul className="mb-2 grid gap-1.5 px-1">
        {draft.files.map((item) => <li key={item.key} className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/30 px-2.5 py-2 text-xs">
          {item.uploading ? <LoaderCircle size={14} className="shrink-0 animate-spin text-sky-200" /> : item.attachment ? <Check size={14} className="shrink-0 text-teal-200" /> : <FileText size={14} className="shrink-0 text-slate-400" />}
          <span className="min-w-0 flex-1">
            <span className="block break-all text-slate-200">{item.file.name}</span>
            <span className="text-[10px] text-slate-500">{prettySize(item.file.size)}{item.uploading ? ` · ${text('Uploading…', 'Загрузка…')}` : item.attachment ? ` · ${text('Uploaded', 'Загружен')}` : ''}</span>
            {item.error && <span className="block break-words text-[10px] text-rose-200">{item.error}</span>}
          </span>
          {!formDisabled && <button type="button" onClick={() => removeFile(item.key)} aria-label={`${text('Remove file', 'Удалить файл')}: ${item.file.name}`}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-slate-700 hover:text-white"><X size={14} /></button>}
        </li>)}
      </ul>}
      {draft.location && <div className="mb-2 flex items-center gap-2 rounded-lg border border-sky-200/15 bg-sky-100/[0.05] px-3 py-2 text-xs text-sky-100">
        <MapPin size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 break-words">{draft.location.label || text('Location attached', 'Геопозиция добавлена')} · {draft.location.latitude.toFixed(5)}, {draft.location.longitude.toFixed(5)}</span>
        {!formDisabled && <button type="button" onClick={() => updateDraft({ ...draftRef.current, location: null })} aria-label={text('Remove location', 'Удалить геопозицию')} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-300 hover:bg-slate-700"><X size={14} /></button>}
      </div>}

      <textarea value={draft.content} disabled={formDisabled} onChange={(event) => updateDraft({ ...draftRef.current, content: event.target.value })}
        rows={2} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
        placeholder={draft.isInternalNote ? text('Write a private staff note…', 'Напишите внутреннюю заметку…') : text('Write a reply…', 'Напишите ответ…')}
        aria-label={text('Message', 'Сообщение')}
        className="min-w-0 max-h-36 min-h-[46px] w-full resize-y bg-transparent px-2 py-2 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 outline-none disabled:opacity-60" />

      {(locationEditor || draft.location !== null) && <div className="mb-2 grid grid-cols-2 gap-2 px-1 sm:grid-cols-[1fr_1fr_1.3fr_auto]">
        <label className="text-[10px] text-slate-500">{text('Latitude', 'Широта')}
          <input type="number" step="any" min="-90" max="90" value={draft.latitude} disabled={formDisabled}
            onChange={(event) => updateDraft({ ...draftRef.current, latitude: event.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-slate-700 bg-[#14202a] px-2 text-xs text-slate-100 outline-none focus:border-sky-200/50 disabled:opacity-50" />
        </label>
        <label className="text-[10px] text-slate-500">{text('Longitude', 'Долгота')}
          <input type="number" step="any" min="-180" max="180" value={draft.longitude} disabled={formDisabled}
            onChange={(event) => updateDraft({ ...draftRef.current, longitude: event.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-slate-700 bg-[#14202a] px-2 text-xs text-slate-100 outline-none focus:border-sky-200/50 disabled:opacity-50" />
        </label>
        <label className="col-span-2 text-[10px] text-slate-500 sm:col-span-1">{text('Label (optional)', 'Подпись (необязательно)')}
          <input value={draft.locationLabel} disabled={formDisabled} onChange={(event) => {
            const label = event.target.value;
            const next = { ...draftRef.current, locationLabel: label };
            if (next.location) next.location = {
              latitude: next.location.latitude, longitude: next.location.longitude,
              ...(label.trim() ? { label: label.trim() } : {})
            };
            updateDraft(next);
          }}
            className="mt-1 h-9 w-full rounded-md border border-slate-700 bg-[#14202a] px-2 text-xs text-slate-100 outline-none focus:border-sky-200/50 disabled:opacity-50" />
        </label>
        <button type="button" disabled={formDisabled} onClick={setManualLocation}
          className="col-span-2 mt-1 min-h-9 rounded-md border border-slate-600 px-3 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50 sm:col-span-1 sm:self-end">
          {text('Set point', 'Добавить')}
        </button>
      </div>}

      <div className="flex flex-wrap items-center gap-1 border-t border-slate-700/60 pt-2">
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs text-slate-300 hover:bg-slate-700/60 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
          <FilePlus2 size={15} />{text('Attach files', 'Прикрепить файлы')}
          <input type="file" multiple disabled={formDisabled || draft.files.length >= 5}
            accept={[...ALLOWED_EXTENSIONS].map((extension) => `.${extension}`).join(',')}
            onChange={addFiles} className="sr-only" aria-label={text('Choose files to attach', 'Выбрать файлы для вложения')} />
        </label>
        <button type="button" disabled={formDisabled} onClick={useCurrentLocation}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">
          {geolocationBusy ? <LoaderCircle size={14} className="animate-spin" /> : <Navigation size={14} />}
          {text('Share location', 'Отправить геопозицию')}
        </button>
        {!locationEditor && !draft.location && <button type="button" disabled={formDisabled} onClick={() => setLocationEditor(true)}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs text-slate-400 hover:bg-slate-700/60 disabled:opacity-50">
          <MapPin size={14} />{text('Manual coordinates', 'Координаты вручную')}
        </button>}
        <button type="submit" disabled={!hasPayload || formDisabled || geolocationBusy} className={`ml-auto inline-flex h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${draft.isInternalNote ? 'bg-amber-200 text-[#342b1c] hover:bg-amber-100' : 'bg-sky-200 text-[#1b2b32] hover:bg-sky-100'}`}>
          {saving ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
          <span>{saving ? text('Sending', 'Отправка') : text('Send', 'Отправить')}</span>
        </button>
      </div>
      <p className="px-2 pt-1 text-[10px] text-slate-500">
        {text('Up to 5 files · 4 MiB each · Enter to send, Shift + Enter for a new line', 'До 5 файлов · 4 МиБ каждый · Enter — отправить, Shift + Enter — новая строка')}
      </p>
    </form>
  </div>;
};
