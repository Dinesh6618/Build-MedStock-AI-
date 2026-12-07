import L from 'leaflet'
import { useEffect } from 'react'
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import type { ReactNode } from 'react'

export interface MapPoint {
  id: number | string
  name: string
  lat: number
  lng: number
  color?: string
  radius?: number
  popup?: ReactNode
  label?: string
  selected?: boolean
}
export interface MapLine { id: string; from: [number, number]; to: [number, number]; color?: string; dashed?: boolean; label?: string }

function FitBounds({ points }: { points: [number, number][] }) {
  const map = useMap()
  useEffect(() => {
    if (!points.length) return
    map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 12 })
  }, [map, JSON.stringify(points)]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

/** OpenStreetMap view with coloured hospital markers and optional transfer routes (straight-line). */
export function MapView({ points, lines = [], height = 380, onSelect }: { points: MapPoint[]; lines?: MapLine[]; height?: number; onSelect?: (id: number | string) => void }) {
  const coords = points.map((p) => [p.lat, p.lng] as [number, number])
  return (
    <div style={{ height }} className="overflow-hidden rounded-lg border border-line">
      <MapContainer center={coords[0] ?? [13.0, 80.2]} zoom={10} scrollWheelZoom={false} style={{ height: '100%', width: '100%' }}>
        <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <FitBounds points={coords} />
        {lines.map((l) => (
          <Polyline key={l.id} positions={[l.from, l.to]} pathOptions={{ color: l.color ?? '#3977b8', weight: 3, dashArray: l.dashed ? '6 8' : undefined, opacity: 0.85 }}>
            {l.label && <Tooltip sticky>{l.label}</Tooltip>}
          </Polyline>
        ))}
        {points.map((p) => (
          <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={p.radius ?? 11}
            pathOptions={{ color: p.selected ? '#3977b8' : '#ffffff', weight: p.selected ? 4 : 2.5, fillColor: p.color ?? '#183153', fillOpacity: 0.95 }}
            eventHandlers={onSelect ? { click: () => onSelect(p.id) } : undefined}>
            <Tooltip direction="top" offset={[0, -8]}>{p.label ?? p.name}</Tooltip>
            {p.popup && <Popup>{p.popup}</Popup>}
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  )
}
