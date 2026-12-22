import { useState, type FormEvent } from 'react';
import {
  LocateFixed,
  MapPin,
  Plus,
  Pencil,
  Trash2,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Search,
} from 'lucide-react';
import {
  createObra,
  deleteObra,
  updateObra,
} from '../lib/firestoreService';
import {
  calculateDistanceMeters,
  formatDistance,
  geocodeAddress,
  getCurrentPosition,
  parseCoordsFromText,
  type GeocodedPlace,
} from '../lib/geo';
import {
  BLUEPRINT_LIMITS,
  type GeoPosition,
  type Obra,
  type UserProfile,
} from '../types/app';

interface ObrasManagerProps {
  profile: UserProfile;
  obras: Obra[];
}

export function ObrasManager({ profile, obras }: ObrasManagerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [latStr, setLatStr] = useState('');
  const [lngStr, setLngStr] = useState('');
  const [pasteCoords, setPasteCoords] = useState('');
  const [radiusMeters, setRadiusMeters] = useState('200');
  const [active, setActive] = useState(true);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [searchingAddress, setSearchingAddress] = useState(false);
  const [addressMatches, setAddressMatches] = useState<GeocodedPlace[]>([]);
  const [matchedPlaceLabel, setMatchedPlaceLabel] = useState<string | null>(null);
  const [adminPos, setAdminPos] = useState<GeoPosition | null>(null);
  const [checkingDistances, setCheckingDistances] = useState(false);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setAddress('');
    setLatStr('');
    setLngStr('');
    setPasteCoords('');
    setAddressMatches([]);
    setMatchedPlaceLabel(null);
    setRadiusMeters('200');
    setActive(true);
  };

  const handleSearchAddress = async () => {
    setError(null);
    setSuccess(null);
    setAddressMatches([]);
    setMatchedPlaceLabel(null);
    setSearchingAddress(true);
    try {
      const results = await geocodeAddress(address);
      if (results.length === 0) {
        setError(
          'No encontramos esa dirección. Probá agregar ciudad o provincia (ej: "Av. Cabildo 2150, Buenos Aires") o pegá un link de Google Maps.'
        );
        return;
      }
      if (results.length === 1) {
        setLatStr(String(results[0].lat));
        setLngStr(String(results[0].lng));
        setMatchedPlaceLabel(results[0].displayName);
        setSuccess('Ubicación encontrada. Verificá en el mapa antes de guardar.');
      } else {
        setAddressMatches(results);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No pudimos buscar la dirección en el mapa.'
      );
    } finally {
      setSearchingAddress(false);
    }
  };

  const handleSelectAddressMatch = (place: GeocodedPlace) => {
    setLatStr(String(place.lat));
    setLngStr(String(place.lng));
    setAddressMatches([]);
    setMatchedPlaceLabel(place.displayName);
    setSuccess('Coordenadas cargadas. Verificá en el mapa antes de guardar.');
  };

  const handleUseCurrentGps = async () => {
    setError(null);
    setSuccess(null);
    setGpsLoading(true);
    try {
      const pos = await getCurrentPosition(true);
      setLatStr(String(pos.lat));
      setLngStr(String(pos.lng));
      setAdminPos(pos);
      setAddressMatches([]);
      setMatchedPlaceLabel(null);
      if (pos.accuracy > 500) {
        setSuccess(
          `Ubicación aproximada capturada (±${formatDistance(pos.accuracy)}). Si estás desde una compu, mejor buscá la dirección o pegá un link de Google Maps.`
        );
      } else {
        setSuccess(`Ubicación capturada (${pos.lat}, ${pos.lng}).`);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo obtener la ubicación GPS actual.'
      );
    } finally {
      setGpsLoading(false);
    }
  };

  const handleCheckDistancesFromMe = async () => {
    setError(null);
    setCheckingDistances(true);
    try {
      const pos = await getCurrentPosition(true);
      setAdminPos(pos);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo obtener tu ubicación actual.'
      );
    } finally {
      setCheckingDistances(false);
    }
  };

  const handlePasteCoords = (val: string) => {
    setPasteCoords(val);
    const parsed = parseCoordsFromText(val);
    if (parsed) {
      setLatStr(String(parsed.lat));
      setLngStr(String(parsed.lng));
      setAddressMatches([]);
      setMatchedPlaceLabel(null);
      setSuccess('Coordenadas detectadas desde el texto/link.');
    }
  };

  const handleEdit = (obra: Obra) => {
    setError(null);
    setSuccess(null);
    setEditingId(obra.id);
    setName(obra.name);
    setAddress(obra.address);
    setLatStr(String(obra.lat));
    setLngStr(String(obra.lng));
    setRadiusMeters(String(obra.radiusMeters));
    setActive(obra.active);
    setPasteCoords('');
    setAddressMatches([]);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmedName = name.trim();
    const lat = Number(latStr.replace(',', '.'));
    const lng = Number(lngStr.replace(',', '.'));
    const radius = Number(radiusMeters);

    if (trimmedName.length < 2) {
      setError('Ingresá un nombre de obra válido (mínimo 2 caracteres).');
      return;
    }
    if (
      Number.isNaN(lat) ||
      Number.isNaN(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      setError('Las coordenadas GPS no son válidas. Usá tu GPS actual o pegá latitud y longitud.');
      return;
    }
    if (
      Number.isNaN(radius) ||
      radius < BLUEPRINT_LIMITS.MIN_RADIUS_METERS ||
      radius > BLUEPRINT_LIMITS.MAX_RADIUS_METERS
    ) {
      setError('El radio debe estar entre 20 y 5000 metros.');
      return;
    }

    setSaving(true);
    try {
      if (editingId) {
        await updateObra({
          obraId: editingId,
          name: trimmedName,
          address: address.trim(),
          lat,
          lng,
          radiusMeters: radius,
          active,
        });
        setSuccess('Obra actualizada correctamente.');
      } else {
        await createObra({
          name: trimmedName,
          address: address.trim(),
          lat,
          lng,
          radiusMeters: radius,
          createdBy: profile.uid,
        });
        setSuccess('Obra creada. Los pintores ya pueden fichar en ella.');
      }
      resetForm();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Error al guardar la obra.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSeedSamples = async () => {
    setError(null);
    setSuccess(null);
    setSeeding(true);
    try {
      let baseLat = -34.5875;
      let baseLng = -58.431;
      try {
        const pos = await getCurrentPosition();
        baseLat = pos.lat;
        baseLng = pos.lng;
      } catch {
        // Fallback coordinates if GPS not enabled in browser
      }

      await createObra({
        name: 'Obra Casa Central',
        address: 'Zona de referencia actual',
        lat: baseLat,
        lng: baseLng,
        radiusMeters: 250,
        createdBy: profile.uid,
      });
      await createObra({
        name: 'Edificio Palermo — Frente',
        address: 'Honduras 4820',
        lat: Number((baseLat + 0.004).toFixed(6)),
        lng: Number((baseLng - 0.003).toFixed(6)),
        radiusMeters: 200,
        createdBy: profile.uid,
      });
      setSuccess('Se cargaron 2 obras de ejemplo para comenzar.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron crear obras de ejemplo.'
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleDelete = async (obra: Obra) => {
    setError(null);
    setSuccess(null);
    try {
      await deleteObra(obra.id);
      if (editingId === obra.id) resetForm();
      setSuccess(`Obra "${obra.name}" eliminada.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar la obra.'
      );
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Create / Edit Form */}
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-3xl p-6 sm:p-7">
        <h2 className="text-xl font-extrabold text-slate-900 tracking-tight mb-1">
          {editingId ? 'Editar obra' : 'Nueva obra'}
        </h2>
        <p className="text-sm text-slate-600 mb-5">
          Cargá la ubicación para que la app detecte automáticamente cuando llega el pintor.
        </p>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            role="status"
            className="mb-4 flex items-start gap-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{success}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="obra-name" className="block text-xs font-semibold text-slate-700 mb-1">
              Nombre de la obra
            </label>
            <input
              id="obra-name"
              type="text"
              required
              maxLength={BLUEPRINT_LIMITS.MAX_OBRA_NAME}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej: Casa Belgrano — Exterior"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="obra-address" className="block text-xs font-semibold text-slate-700 mb-1">
              Dirección o referencia
            </label>
            <div className="flex gap-2">
              <input
                id="obra-address"
                type="text"
                maxLength={BLUEPRINT_LIMITS.MAX_OBRA_ADDRESS}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Ej: Av. Cabildo 2150, Buenos Aires"
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[44px]"
              />
              <button
                type="button"
                onClick={() => void handleSearchAddress()}
                disabled={searchingAddress || address.trim().length < 3}
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Search className="w-3.5 h-3.5" />
                {searchingAddress ? 'Buscando...' : 'Buscar'}
              </button>
            </div>

            {addressMatches.length > 0 && (
              <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-2 space-y-1">
                <p className="text-[11px] font-semibold text-slate-600 px-1.5 py-0.5">
                  Elegí la ubicación exacta:
                </p>
                {addressMatches.map((match, idx) => (
                  <button
                    key={`${match.lat}-${match.lng}-${idx}`}
                    type="button"
                    onClick={() => handleSelectAddressMatch(match)}
                    className="w-full text-left px-2.5 py-2 rounded-lg bg-white hover:bg-blue-50 border border-slate-200 text-xs text-slate-800 cursor-pointer"
                  >
                    {match.displayName}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-700">
                Coordenadas GPS
              </span>
              <button
                type="button"
                onClick={handleUseCurrentGps}
                disabled={gpsLoading}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B4DA2] hover:underline min-h-[36px] cursor-pointer"
              >
                <LocateFixed className="w-3.5 h-3.5" />
                {gpsLoading ? 'Obteniendo GPS...' : 'Usar mi GPS actual'}
              </button>
            </div>

            <input
              type="text"
              value={pasteCoords}
              onChange={(e) => handlePasteCoords(e.target.value)}
              placeholder="O pegá un link / coordenadas de Google Maps"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs mb-2.5 focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[40px]"
            />

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="obra-lat" className="block text-[11px] font-medium text-slate-500 mb-1">
                  Latitud
                </label>
                <input
                  id="obra-lat"
                  type="text"
                  required
                  value={latStr}
                  onChange={(e) => setLatStr(e.target.value)}
                  placeholder="-34.5875"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="obra-lng" className="block text-[11px] font-medium text-slate-500 mb-1">
                  Longitud
                </label>
                <input
                  id="obra-lng"
                  type="text"
                  required
                  value={lngStr}
                  onChange={(e) => setLngStr(e.target.value)}
                  placeholder="-58.4310"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs min-h-[42px]"
                />
              </div>
            </div>

            {latStr.trim() &&
              lngStr.trim() &&
              !Number.isNaN(Number(latStr.replace(',', '.'))) &&
              !Number.isNaN(Number(lngStr.replace(',', '.'))) && (() => {
                const previewLat = Number(latStr.replace(',', '.'));
                const previewLng = Number(lngStr.replace(',', '.'));
                const delta = 0.004;
                const bbox = `${(previewLng - delta).toFixed(6)},${(
                  previewLat - delta
                ).toFixed(6)},${(previewLng + delta).toFixed(6)},${(
                  previewLat + delta
                ).toFixed(6)}`;
                return (
                  <div className="mt-3 space-y-2">
                    {matchedPlaceLabel && (
                      <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                        <strong className="text-slate-900">Mapa:</strong>{' '}
                        {matchedPlaceLabel}
                      </p>
                    )}
                    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                      <iframe
                        title="Vista previa de ubicación"
                        src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${previewLat},${previewLng}`}
                        loading="lazy"
                        className="w-full h-40 border-0"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-emerald-700 font-medium">
                        Ubicación lista para vincular
                      </span>
                      <a
                        href={`https://maps.google.com/?q=${previewLat},${previewLng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#0B4DA2] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        Ver pin en Google Maps
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                );
              })()}
          </div>

          <div className="grid grid-cols-2 gap-3 items-end">
            <div>
              <label htmlFor="obra-radius" className="block text-xs font-semibold text-slate-700 mb-1">
                Radio permitido (m)
              </label>
              <input
                id="obra-radius"
                type="number"
                min={BLUEPRINT_LIMITS.MIN_RADIUS_METERS}
                max={BLUEPRINT_LIMITS.MAX_RADIUS_METERS}
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm min-h-[44px]"
              />
            </div>

            {editingId && (
              <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl border border-slate-200 cursor-pointer text-sm font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="w-4 h-4 accent-[#0B4DA2]"
                />
                Obra activa
              </label>
            )}
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 min-h-[46px] px-5 py-2.5 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              {saving
                ? 'Guardando...'
                : editingId
                ? 'Guardar cambios'
                : 'Guardar obra'}
            </button>

            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-sm font-medium cursor-pointer"
              >
                Cancelar
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Worksites List */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-3xl p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">
              Obras registradas ({obras.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Los pintores ven las obras activas ordenadas por cercanía GPS.
            </p>
          </div>

          {obras.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCheckDistancesFromMe()}
              disabled={checkingDistances}
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <LocateFixed className="w-3.5 h-3.5 text-[#0B4DA2]" />
              {checkingDistances
                ? 'Midiendo...'
                : adminPos
                ? 'Actualizar mi distancia'
                : 'Medir distancia desde acá'}
            </button>
          )}
        </div>

        {obras.length === 0 ? (
          <div className="py-12 text-center">
            <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-base font-semibold text-slate-900">
              Todavía no cargaste ninguna obra
            </p>
            <p className="text-sm text-slate-500 mt-1 mb-5 max-w-sm mx-auto">
              Creá la primera obra con tu GPS actual o cargá dos obras de prueba para empezar.
            </p>
            <button
              type="button"
              onClick={handleSeedSamples}
              disabled={seeding}
              className="px-5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold min-h-[44px] cursor-pointer"
            >
              {seeding ? 'Cargando...' : 'Cargar obras de ejemplo'}
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 mt-2">
            {obras.map((obra) => {
              const distFromMe = adminPos
                ? calculateDistanceMeters(
                    adminPos.lat,
                    adminPos.lng,
                    obra.lat,
                    obra.lng
                  )
                : null;
              return (
              <li
                key={obra.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-base font-bold text-slate-900 truncate">
                      {obra.name}
                    </p>
                    <span className="text-xs text-slate-500 whitespace-nowrap">
                      · {obra.active ? 'Activa' : 'Archivada'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {obra.address || 'Sin dirección'} · Radio{' '}
                    <span className="font-mono tabular-nums">
                      {obra.radiusMeters} m
                    </span>
                    {distFromMe !== null && (
                      <span
                        className={`ml-2 font-semibold ${
                          distFromMe <= obra.radiusMeters
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                        }`}
                      >
                        · A {formatDistance(distFromMe)} de vos
                      </span>
                    )}
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-400 mt-1 flex items-center gap-2">
                    <span>
                      {obra.lat.toFixed(5)}, {obra.lng.toFixed(5)}
                    </span>
                    <a
                      href={`https://maps.google.com/?q=${obra.lat},${obra.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#0B4DA2] hover:underline inline-flex items-center gap-0.5 font-sans"
                    >
                      Ver en Maps
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleEdit(obra)}
                    aria-label={`Editar ${obra.name}`}
                    className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(obra)}
                    aria-label={`Eliminar ${obra.name}`}
                    className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl border border-slate-200 text-red-700 hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
