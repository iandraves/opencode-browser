export function requireRuntimeLockManager(locks: LockManager | undefined) {
  if (!locks) throw new Error("OpenCode Browser requires the Web Locks API to prevent concurrent writers")
  return locks
}
