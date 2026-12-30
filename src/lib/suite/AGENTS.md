# Suite architecture

- Room-transfer history is append-only on the canonical reservation; derive room-night intervals in occupancy.ts and suite_room_intervals, and persist moves with origin cleaning through the existing atomic operation batch. Why: one inventory and no lost historical assignments.
- Hotel creation confirms company_worlds synchronization and relational readback before installing local state or navigation, using the existing identity-guarded save chain. Why: no phantom hotels or stale autosave overwrites.
- The Suite catalog extension uses existing credentials/permissions with request-bound v2 signatures; it exposes stored base rates and explicit unknown restrictions. Why: one API without fabricated commercial inventory.

- Revenue tariff definitions are hotel-scoped versioned aggregates; tariffs.ts is the only read-only quote engine for PMS UI and the existing signed catalog API. Save with compare-and-write RLS, never reprice historical reservations or treat a quote as inventory allocation. Why: consistent pricing without a parallel booking engine.
