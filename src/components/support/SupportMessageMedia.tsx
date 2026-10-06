import { FileDown, MapPin } from 'lucide-react';
import { supportApi } from '../../lib/supportApi';
import type { SupportAttachment, SupportLocation } from '../../lib/supportTypes';

interface SupportMessageMediaProps {
  chatId: string;
  attachments: SupportAttachment[];
  location?: SupportLocation;
  isInternalNote: boolean;
  text: (english: string, russian: string) => string;
}

const previewTypes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

export const SupportMessageMedia = ({
  chatId, attachments, location, isInternalNote, text
}: SupportMessageMediaProps) => {
  const tone = isInternalNote
    ? 'border-amber-200/20 bg-[#302d26] text-amber-50'
    : 'border-slate-600/70 bg-[#202f39] text-slate-100';
  return (
    <>
      {attachments.length > 0 && <div className="mt-2 grid min-w-0 gap-2">
        {attachments.map((attachment) => {
          const url = supportApi.attachmentUrl(chatId, attachment.id);
          const canPreview = previewTypes.has(attachment.mimeType.toLowerCase());
          return <div key={attachment.id} className={`min-w-0 overflow-hidden rounded-xl border ${tone}`}>
            {canPreview && <a href={url} target="_blank" rel="noopener noreferrer"
              aria-label={`${text('Open image', 'Открыть изображение')}: ${attachment.fileName}`}
              className="block bg-black/15">
              <img src={url} alt={attachment.fileName} loading="lazy"
                className="max-h-64 w-full object-contain sm:max-w-sm" />
            </a>}
            <a href={supportApi.attachmentUrl(chatId, attachment.id, true)}
              className="flex min-w-0 items-center gap-2.5 px-3 py-2.5 text-inherit transition hover:bg-white/[0.04]"
              aria-label={`${text('Download attachment', 'Скачать вложение')}: ${attachment.fileName}`}>
              <FileDown size={16} className="shrink-0 opacity-70" />
              <span className="min-w-0 flex-1">
                <span className="block break-all text-xs font-medium leading-snug">{attachment.fileName}</span>
                <span className="mt-0.5 block text-[10px] opacity-60">{formatSize(attachment.size)}</span>
              </span>
            </a>
          </div>;
        })}
      </div>}
      {location && <div className={`mt-2 rounded-xl border px-3 py-3 ${tone}`}>
        <div className="flex items-start gap-2.5">
          <MapPin size={16} className="mt-0.5 shrink-0 opacity-75" />
          <div className="min-w-0">
            <p className="break-words text-xs font-semibold">{location.label || text('Shared location', 'Отправленная геопозиция')}</p>
            <p className="mt-1 font-mono text-[10px] opacity-70">
              {location.latitude.toFixed(6)}, {location.longitude.toFixed(6)}
            </p>
            <a href={`https://www.google.com/maps?q=${encodeURIComponent(`${location.latitude},${location.longitude}`)}`}
              target="_blank" rel="noopener noreferrer"
              className="mt-2 inline-flex min-h-8 items-center text-xs font-semibold underline underline-offset-2">
              {text('Open map', 'Открыть карту')}
            </a>
          </div>
        </div>
      </div>}
    </>
  );
};
