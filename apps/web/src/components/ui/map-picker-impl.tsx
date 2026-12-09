import 'leaflet/dist/leaflet.css';

import { MapPin, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Circle, CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet';

import { BRAND_COLORS } from '@/lib/brand';

import { Button } from './button';
import { Input } from './input';
import type { MapPickerProps, RadiusPin } from './map-picker';

/** Centre of India, zoomed to show the whole country. */
const INDIA_CENTER: [number, number] = [22.5, 79];
const MIN_KM = 1;
const MAX_KM = 50;

interface Place {
  label: string;
  lat: number;
  lng: number;
}

/**
 * Place search with OpenStreetMap Nominatim (decision L16). Usage policy: at most one request a
 * second (typing is debounced) and visible attribution. Only the typed text is sent.
 */
async function nominatimSearch(query: string, signal: AbortSignal): Promise<Place[]> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    countrycodes: 'in',
    limit: '6',
    addressdetails: '0',
  }).toString();
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) return [];
  const rows = (await res.json()) as { display_name: string; lat: string; lon: string }[];
  return rows.map((row) => ({
    label: row.display_name,
    lat: Number(row.lat),
    lng: Number(row.lon),
  }));
}

function ClickToAdd({
  onAdd,
  disabled,
}: {
  onAdd: (lat: number, lng: number) => void;
  disabled?: boolean;
}) {
  useMapEvents({
    click: (event) => {
      if (!disabled) onAdd(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

function FlyTo({ target }: { target: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo(target, 11, { duration: 0.6 });
  }, [map, target]);
  return null;
}

const round = (value: number) => Math.round(value * 1e5) / 1e5;

export default function MapPickerImpl({
  value,
  onChange,
  maxPins = 20,
  defaultRadiusKm = 10,
  disabled,
  height = 360,
  searchPlaces = nominatimSearch,
  searchPlaceholder = 'Search a place in India (for example Koramangala, Bengaluru)',
}: MapPickerProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);

  const searching = query.trim().length >= 3;
  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchPlaces(query.trim(), controller.signal).then(setResults, () => setResults([]));
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, searching, searchPlaces]);
  const visibleResults = searching ? results : [];

  const add = (pin: Omit<RadiusPin, 'radiusKm'>) => {
    if (value.length >= maxPins) return;
    onChange([
      ...value,
      { ...pin, lat: round(pin.lat), lng: round(pin.lng), radiusKm: defaultRadiusKm },
    ]);
  };
  const update = (index: number, patch: Partial<RadiusPin>) =>
    onChange(value.map((pin, i) => (i === index ? { ...pin, ...patch } : pin)));
  const remove = (index: number) => onChange(value.filter((_, i) => i !== index));

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchPlaceholder}
          className="pl-9"
          disabled={disabled}
          aria-label="Search a place"
        />
        {visibleResults.length ? (
          <ul className="absolute z-[1000] mt-1 max-h-60 w-full overflow-y-auto rounded-control border bg-card text-sm shadow-md">
            {visibleResults.map((place) => (
              <li key={`${place.lat},${place.lng}`}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left hover:bg-accent"
                  onClick={() => {
                    add({
                      lat: place.lat,
                      lng: place.lng,
                      label: place.label.split(',').slice(0, 2).join(','),
                    });
                    setFlyTarget([place.lat, place.lng]);
                    setQuery('');
                    setResults([]);
                  }}
                >
                  {place.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-card border" style={{ height }}>
        <MapContainer
          center={INDIA_CENTER}
          zoom={4}
          style={{ height: '100%', width: '100%' }}
          scrollWheelZoom
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <ClickToAdd
            disabled={disabled || value.length >= maxPins}
            onAdd={(lat, lng) => add({ lat, lng })}
          />
          <FlyTo target={flyTarget} />
          {value.map((pin, index) => (
            <Circle
              key={`c${index}`}
              center={[pin.lat, pin.lng]}
              radius={pin.radiusKm * 1_000}
              pathOptions={{
                color: BRAND_COLORS.blue,
                fillColor: BRAND_COLORS.blue,
                fillOpacity: 0.12,
                weight: 2,
              }}
            />
          ))}
          {value.map((pin, index) => (
            <CircleMarker
              key={`m${index}`}
              center={[pin.lat, pin.lng]}
              radius={7}
              pathOptions={{
                color: '#FFFFFF',
                fillColor: BRAND_COLORS.orange,
                fillOpacity: 1,
                weight: 2,
              }}
            />
          ))}
        </MapContainer>
      </div>
      <p className="text-xs text-muted-foreground">
        Click the map to drop a pin, or search above. Up to {maxPins} pins, {MIN_KM}–{MAX_KM} km
        each.
      </p>

      {value.length ? (
        <ul className="space-y-2">
          {value.map((pin, index) => (
            <li
              key={index}
              className="flex flex-col gap-2 rounded-control border bg-card p-3 sm:flex-row sm:items-center"
            >
              <MapPin className="size-4 shrink-0 text-brand-orange" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {pin.label ?? `${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}`}
              </span>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="range"
                  min={MIN_KM}
                  max={MAX_KM}
                  value={pin.radiusKm}
                  disabled={disabled}
                  onChange={(event) => update(index, { radiusKm: Number(event.target.value) })}
                  aria-label={`Radius of pin ${index + 1}`}
                  className="w-32 accent-[var(--color-brand-blue)]"
                />
                <span className="w-12 text-right tabular-nums">{pin.radiusKm} km</span>
              </label>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove pin ${index + 1}`}
                onClick={() => remove(index)}
                disabled={disabled}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
