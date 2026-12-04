/**
 * Simple in-memory state tracker for the Disaster Recovery prototype.
 * Tracks simulated failure mode, timestamps, pre-failure record IDs,
 * and the most recent restore metrics report.
 */
export function createInitialState() {
  return {
    failed: false,
    failureStartedAt: null,
    lastBackupAt: null,
    preFailureRecordIds: [],
    lastRestoreReport: null,
  };
}

export const drState = createInitialState();

export function resetDrState() {
  const fresh = createInitialState();
  Object.assign(drState, fresh);
}
