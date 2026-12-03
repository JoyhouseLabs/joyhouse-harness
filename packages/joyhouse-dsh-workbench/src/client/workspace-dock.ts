/** Owned mount point supplied by the native main slot; no upstream DOM queries. */
export interface WorkspaceDock {
  getSnapshot(): HTMLElement | null
  subscribe(listener: () => void): () => void
  attach(element: HTMLElement | null): void
}
export function createWorkspaceDock(): WorkspaceDock {
  let current: HTMLElement | null = null
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    attach(element) {
      if (current === element) return
      current = element
      for (const listener of listeners) listener()
    },
  }
}
