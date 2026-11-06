import { useEffect, useState } from 'preact/hooks'

/** The time for a job's elapsed line, read again every second while `on`. */
export function useClock(on: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [on])
  return now
}
