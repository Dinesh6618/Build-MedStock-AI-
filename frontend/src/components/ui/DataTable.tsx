import clsx from 'clsx'
import { ChevronLeft, ChevronRight, ChevronsUpDown, ChevronDown, ChevronUp } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { EmptyState, Skeleton } from './Feedback'

export interface Column<T> {
  key: string
  header: ReactNode
  render?: (row: T) => ReactNode
  sortValue?: (row: T) => string | number | null
  align?: 'left' | 'right' | 'center'
  className?: string
  hideOnMobile?: boolean
}

interface Props<T> {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string | number
  loading?: boolean
  pageSize?: number
  onRowClick?: (row: T) => void
  empty?: { title: string; description?: ReactNode }
  initialSort?: { key: string; dir: 'asc' | 'desc' }
  rowClassName?: (row: T) => string | undefined
}

export function DataTable<T>({ columns, rows, rowKey, loading, pageSize = 15, onRowClick, empty, initialSort, rowClassName }: Props<T>) {
  const [sort, setSort] = useState(initialSort ?? null)
  const [page, setPage] = useState(0)

  const sorted = useMemo(() => {
    if (!sort) return rows
    const col = columns.find((c) => c.key === sort.key)
    if (!col?.sortValue) return rows
    const f = col.sortValue
    return [...rows].sort((a, b) => {
      const x = f(a), y = f(b)
      if (x === y) return 0
      if (x === null) return 1
      if (y === null) return -1
      return (x < y ? -1 : 1) * (sort.dir === 'asc' ? 1 : -1)
    })
  }, [rows, sort, columns])

  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const safePage = Math.min(page, pages - 1)
  const view = sorted.slice(safePage * pageSize, safePage * pageSize + pageSize)

  const toggle = (c: Column<T>) => {
    if (!c.sortValue) return
    setSort((s) => (s?.key === c.key ? (s.dir === 'asc' ? { key: c.key, dir: 'desc' } : null) : { key: c.key, dir: 'asc' }))
  }

  return (
    <div>
      {/* "relative" keeps screen-reader-only headings inside the scroll box, so they cannot widen the page on phones. */}
      <div className="scroll-thin relative overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={clsx('th', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.hideOnMobile && 'hidden md:table-cell', c.sortValue && 'cursor-pointer select-none hover:text-ink')}
                  onClick={() => toggle(c)} aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <span className="inline-flex items-center gap-1">
                    {c.header}
                    {c.sortValue && (sort?.key === c.key ? (sort.dir === 'asc' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-40" />)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length
              ? Array.from({ length: 5 }).map((_, i) => (
                <tr key={i}>{columns.map((c) => <td key={c.key} className="td"><Skeleton className="h-4" /></td>)}</tr>
              ))
              : view.map((r) => (
                <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined}
                  className={clsx('transition-colors', onRowClick && 'cursor-pointer hover:bg-brand-50/60', rowClassName?.(r))}>
                  {columns.map((c) => (
                    <td key={c.key} className={clsx('td', c.align === 'right' && 'text-right tabular-nums', c.align === 'center' && 'text-center', c.hideOnMobile && 'hidden md:table-cell', c.className)}>
                      {c.render ? c.render(r) : ((r as Record<string, unknown>)[c.key] as ReactNode)}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {!loading && rows.length === 0 && <EmptyState title={empty?.title ?? 'Nothing to show'} description={empty?.description} />}
      {pages > 1 && (
        <div className="flex items-center justify-between px-4 py-2.5 text-xs text-muted">
          <span>{safePage * pageSize + 1}-{Math.min(sorted.length, (safePage + 1) * pageSize)} of {sorted.length}</span>
          <div className="flex items-center gap-1">
            <button className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-30" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
            <span className="px-2 tabular-nums">Page {safePage + 1} / {pages}</span>
            <button className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-30" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
      )}
    </div>
  )
}
