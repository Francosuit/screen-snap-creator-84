export interface SyncLogEntry { at: string; source: string; status: string; revisionId: string; bookingCode: string | null; revisionType: string | null; reservationId: string | null; room: string | null; reason: string | null; action: string | null }
export interface InboundStatus { log: SyncLogEntry[] }
