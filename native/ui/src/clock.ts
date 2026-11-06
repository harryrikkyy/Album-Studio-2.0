import { useEffect, useState } from 'preact/hooks'

/** The time for a job's elapsed line: read on every draw, and drawn again every second while `on`. */
export function useClock(on: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    const t = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [on])
  // A time kept from the last tick can be from before a job that has only just started.
  return Date.now()
}
