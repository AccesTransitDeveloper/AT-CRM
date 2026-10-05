import { Download, FileText, MapPin, ExternalLink } from 'lucide-react';
import type { SupportAttachment, SupportLocation } from '../../lib/supportTypes';

const fileUrl = (id: string, download = false) =>
  `/api/support/files/${encodeURIComponent(id)}${download ? '?download=1' : ''}`;

const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

interface MediaProps {
  attachments?: SupportAttachment[];
  location?: SupportLocation;
  locale: string;
  labels: { location: string; accuracy: string; openMap: string; download: string };
}

export const SupportMessageMedia = ({ attachments = [], location, locale, labels }: MediaProps) => {
  const images = attachments.filter((a) => a.fileType.startsWith('image/'));
  const files = attachments.filter((a) => !a.fileType.startsWith('image/'));
  if (!images.length && !files.length && !location) return null;
  const map = location
    ? `https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=17/${location.latitude}/${location.longitude}`
    : '';
  return (
    <div className="mb-2 space-y-2">
      {images.length > 0 && (
        <div className={`grid gap-1.5 ${images.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {images.map((a) => (
            <a key={a.id} href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer" aria-label={a.fileName}
              className="block overflow-hidden rounded-xl border border-white/10 bg-black/10">
              <img src={fileUrl(a.id)} alt={a.fileName} loading="lazy" className="max-h-64 w-full object-cover" />
            </a>
          ))}
        </div>
      )}
      {files.map((a) => (
        <a key={a.id} href={fileUrl(a.id, true)} download={a.fileName} aria-label={`${labels.download}: ${a.fileName}`}
          className="flex items-center gap-3 rounded-xl border border-current/15 bg-black/10 px-3 py-2 transition hover:bg-black/20">
          <FileText size={18} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold">{a.fileName}</span>
            <span className="block text-[10px] opacity-70">{formatSize(a.sizeBytes)}</span>
          </span>
          <Download size={15} className="shrink-0 opacity-80" />
        </a>
      ))}
      {location && (
        <a href={map} target="_blank" rel="noopener noreferrer"
          className="flex items-center gap-3 rounded-xl border border-current/15 bg-black/10 px-3 py-2 transition hover:bg-black/20">
          <MapPin size={18} className="shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold">{labels.location}</span>
            <span className="block text-[10px] opacity-70">
              {location.latitude.toFixed(5)}, {location.longitude.toFixed(5)} · {labels.accuracy} ±{Math.round(location.accuracyMeters)} m ·{' '}
              {new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(location.capturedAt))}
            </span>
          </span>
          <span className="sr-only">{labels.openMap}</span>
          <ExternalLink size={15} className="shrink-0 opacity-80" />
        </a>
      )}
    </div>
  );
};
