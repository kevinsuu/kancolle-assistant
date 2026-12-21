// Runs one refresh at a time. A request that arrives while a refresh is running is kept (latest
// trigger wins) and handed to `reschedule` once the running refresh finishes, so a layout change
// that happens mid-refresh (for example a DevTools sidebar resize) is never dropped.
export const createCoalescedRefresh = ({ run, reschedule, onDeferred = () => {} }) => {
  let running = false
  let pendingTrigger = null

  return async (requestTrigger) => {
    if (running) {
      pendingTrigger = requestTrigger
      onDeferred(requestTrigger)
      return { ran: false, deferred: true }
    }

    running = true
    try {
      await run(requestTrigger)
      return { ran: true, deferred: false }
    } finally {
      running = false
      if (pendingTrigger !== null) {
        const trigger = pendingTrigger
        pendingTrigger = null
        reschedule(trigger)
      }
    }
  }
}
