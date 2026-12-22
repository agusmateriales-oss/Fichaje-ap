import { useMemo, useState } from 'react';
import { Clock, CloudOff } from 'lucide-react';
import { formatShortDurationMs } from '../lib/geo';
import type { MergedTimeEntry } from '../lib/offlineQueue';
import type { Obra } from '../types/app';

interface HistoryViewProps {
  entries: MergedTimeEntry[];
  obras: Obra[];
  onGoToClock: () => void;
}

export function HistoryView({
  entries,
  onGoToClock,
}: HistoryViewProps) {
  const [rangeFilter, setRangeFilter] = useState<'week' | 'month' | 'all'>('week');

  const filtered = useMemo(() => {
    const now = Date.now();
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
    const monthAgo = now - 30 * 24 * 60 * 60 * 1000;

    return entries.filter((entry) => {
      const start = entry.clockInAt?.toMillis() ?? now;
      if (rangeFilter === 'week' && start < weekAgo) return false;
      if (rangeFilter === 'month' && start < monthAgo) return false;
      return true;
    });
  }, [entries, rangeFilter]);

  const totalMs = useMemo(() => {
    const now = Date.now();
    return filtered.reduce((acc, entry) => {
      const start = entry.clockInAt?.toMillis();
      if (!start) return acc;
      const end =
        entry.status === 'completed'
          ? (entry.clockOutAt?.toMillis() ?? start)
          : now;
      return acc + Math.max(0, end - start);
    }, 0);
  }, [filtered]);

  return (
    <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-slate-100">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            Mis horas
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Total en este período:{' '}
            <span className="font-mono tabular-nums font-bold text-slate-900">
              {formatShortDurationMs(totalMs)}
            </span>
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl self-start sm:self-auto">
          {(
            [
              { id: 'week', label: '7 días' },
              { id: 'month', label: '30 días' },
              { id: 'all', label: 'Todo' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setRangeFilter(item.id)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[38px] cursor-pointer ${
                rangeFilter === item.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-12 text-center">
          <Clock className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-base font-semibold text-slate-900">
            Todavía no tenés horas cargadas
          </p>
          <p className="text-sm text-slate-500 mt-1 mb-5">
            Cuando marques ingreso y salida van a aparecer acá.
          </p>
          <button
            type="button"
            onClick={onGoToClock}
            className="px-5 py-2.5 rounded-xl bg-[#0B4DA2] text-white text-sm font-semibold hover:bg-[#093D82] transition-colors min-h-[44px] cursor-pointer"
          >
            Ir a fichar
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-slate-100 mt-2">
          {filtered.map((entry) => {
            const startMs = entry.clockInAt?.toMillis();
            const endMs = entry.clockOutAt?.toMillis();
            const dateText = startMs
              ? new Intl.DateTimeFormat('es-AR', {
                  weekday: 'short',
                  day: '2-digit',
                  month: '2-digit',
                }).format(startMs)
              : '—';
            const inText = startMs
              ? new Intl.DateTimeFormat('es-AR', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(startMs)
              : '--:--';
            const outText = endMs
              ? new Intl.DateTimeFormat('es-AR', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(endMs)
              : 'En obra';
            const durationText =
              entry.status === 'active'
                ? 'En obra'
                : startMs && endMs
                ? formatShortDurationMs(endMs - startMs)
                : '—';

            return (
              <li
                key={entry.id}
                className="py-4 flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="text-base font-bold text-slate-900 truncate">
                    {entry.obraName}
                  </p>
                  <p className="text-xs sm:text-sm text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                    <span className="capitalize">{dateText}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {inText} – {outText}
                    </span>
                  </p>
                  {entry.pendingSync && (
                    <p className="text-xs text-amber-700 mt-1 inline-flex items-center gap-1">
                      <CloudOff className="w-3 h-3" />
                      Por enviar (sin datos)
                    </p>
                  )}
                </div>

                <p className="font-mono tabular-nums text-base font-bold text-slate-900 whitespace-nowrap shrink-0">
                  {durationText}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
