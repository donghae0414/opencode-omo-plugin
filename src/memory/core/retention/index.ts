// senpi `memory-core/src/retention/index.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
export {
  DEFAULT_RUNTIME_RETENTION,
  type RetentionKeepReason,
  type RetentionStoreResult,
  type RuntimeRetentionPolicy,
} from "./policy"
export { type RetentionCursor, type RetentionStore } from "./budget"
export {
  readMaintenanceStamp,
  retentionCursorPath,
  retentionResumePending,
  writeMaintenanceStamp,
  type MaintenanceStamp,
} from "./stamp"
export { readLastRetentionLogEntry, type RetentionLogEntry } from "./log"
export { readUnreflectedRetentionGate, type UnreflectedRetentionGate } from "./reflection-health-signal"
export {
  KIBITZER_ENCODED_SESSION_PATTERN,
  KIBITZER_SIDECAR_OWNER_LOCK_PURPOSE,
  KIBITZER_SIDECAR_RETENTION_MS,
  kibitzerSidecarOwnerLockPathFor,
  kibitzerSidecarsRoot,
  pruneKibitzerSidecars,
  type PruneKibitzerSidecarsOptions,
  type PruneKibitzerSidecarsResult,
} from "./sidecars"
export {
  createRetentionHostSweepStep,
  resolveForeignIdentityDiscardUnreflected,
  type ForeignMemoryRuntimeSettings,
  type ForeignRuntimeLayer,
  type RetentionHostSweepStepOptions,
} from "./host-step"
export {
  runRuntimeRetention,
  summarizeRuntimeRetention,
  type RuntimeRetentionOptions,
  type RuntimeRetentionReport,
} from "./pass"
export {
  describeRuntimeCapExcess,
  measureRuntimeCapEvictableBytes,
  type RuntimeCapEvictableOptions,
  type RuntimeCapExcess,
  type RuntimeCapEviction,
  type RuntimeCapKeepReason,
  type RuntimeCapTier,
  type RuntimeSizeCapOptions,
  type RuntimeSizeCapReport,
} from "./cap"
export { countRuntimePastRetention, measureUnreflectedJournalBytes, type RuntimePastRetention } from "./past-retention"
export {
  DEFAULT_RUNTIME_MAX_BYTES,
  formatRuntimeBytes,
  measureRuntimeSize,
  measureRuntimeSizeWithinBudget,
  runtimeSizeStanding,
  type RuntimeSize,
  type RuntimeSizeUnknown,
  type RuntimeSizeStanding,
  type RuntimeStoreSize,
} from "./size"
