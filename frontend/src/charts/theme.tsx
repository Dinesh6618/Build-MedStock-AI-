import type { ReactNode } from 'react'
import { CHART } from '../utils/format'

export const axisStyle = { fontSize: 11, fill: CHART.axis }
export const gridProps = { stroke: CHART.grid, strokeDasharray: '3 3', vertical: false } as const
export const axisLine = { stroke: CHART.grid }

interface TipProps {
  active?: boolean
  payload?: { name?: string; value?: number | string; color?: string; dataKey?: string; payload?: Record<string, unknown> }[]
  label?: string | number
  labelFormatter?: (l: string | number) => string
  valueFormatter?: (v: number | string, name?: string) => ReactNode
}

/** Shared recharts tooltip with the app's look. */
export function ChartTooltip({ active, payload, label, labelFormatter, valueFormatter }: TipProps) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-md border border-line bg-white px-3 py-2 text-xs shadow-pop">
      {label !== undefined && <div className="mb-1 font-semibold text-ink">{labelFormatter ? labelFormatter(label) : label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2 text-slate-600">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
          <span>{p.name ?? p.dataKey}</span>
          <span className="ml-auto pl-3 font-semibold tabular-nums text-ink">{valueFormatter ? valueFormatter(p.value ?? 0, p.name) : p.value}</span>
        </div>
      ))}
    </div>
  )
}
