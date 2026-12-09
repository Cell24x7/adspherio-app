import { Suspense, lazy } from 'react';

import { Skeleton } from './feedback';

/** One radius target: a centre point and 1–50 km (GEO-03). */
export interface RadiusPin {
  lat: number;
  lng: number;
  radiusKm: number;
  label?: string;
}

export interface MapPlace {
  label: string;
  lat: number;
  lng: number;
}

export interface MapPickerProps {
  /** Place search; default OpenStreetMap Nominatim. Campaign targeting uses our own data. */
  searchPlaces?: (query: string, signal: AbortSignal) => Promise<MapPlace[]>;
  searchPlaceholder?: string;
  value: readonly RadiusPin[];
  onChange: (value: RadiusPin[]) => void;
  maxPins?: number;
  defaultRadiusKm?: number;
  disabled?: boolean;
  height?: number;
}

// Leaflet is large; it is only downloaded on pages that show a map.
const Impl = lazy(() => import('./map-picker-impl'));

/** Map picker (UI-04): Leaflet + OpenStreetMap, pins with a radius circle, place search. */
export function MapPicker(props: MapPickerProps) {
  return (
    <Suspense
      fallback={
        <Skeleton style={{ height: props.height ?? 360 }} className="w-full rounded-card" />
      }
    >
      <Impl {...props} />
    </Suspense>
  );
}
