import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { relativeTime, truncate } from '../../core/domain/format'

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'children'> {
  title: string
  timestamp?: number | null
  timeLabel?: string
  timeTitle?: string
  leading?: ReactNode
  actions?: ReactNode
}

export function ThreadRow({ title, timestamp, timeLabel, timeTitle, leading, actions, className = '', ...button }: Props) {
  return (
    <div className={`thread-row-shell${actions ? '' : ' without-actions'}`}>
      <button {...button} type="button" className={`thread-row ${className}`} title={title}>
        {leading}
        <span className="thread-row-title">{truncate(title, 42)}</span>
        <time title={timeTitle}>{timeLabel ?? relativeTime(timestamp)}</time>
      </button>
      {actions}
    </div>
  )
}
