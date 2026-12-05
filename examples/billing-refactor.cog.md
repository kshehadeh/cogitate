---
cogitate: 0.2
scope: billing-service refactor
author: karim
---

# goal
Split invoice generation out of the monolith into its own service without
downtime and without changing what customers receive.

# context
Invoice generation lives in the Rails monolith and has grown to dominate the
nightly batch window. Two incidents this quarter came from the batch running
into business hours.

# facts
- [f1] Invoices are generated nightly by `cron/invoice.rb`, ~40k per night.
- [f2] Postgres 14; the `invoices` table has ~180M rows.
- [f3] The batch currently takes 3h10m on average.
- ? [f4] Finance may rely on the exact CSV export format (unconfirmed).

# constraints
- ! [c1] No schema changes to `invoices` before Q2.
- ! [c2] The new path must run alongside the old one for two weeks, comparing
  output invoice by invoice (see [f1]).
- ~ [c3] Prefer Go; the team knows it.
- ~ [c4] Keep the CSV export byte-identical until [q1] is answered.

# decisions
- [d1] Use the outbox pattern to emit invoice events. Because: [c1], [c2].
- [d2] Run the new service as a shadow consumer during the overlap in [c2].

# tasks
- [x] [t1] Inventory callers of `cron/invoice.rb`.
- [ ] [t2] Prototype the outbox table and relay. Depends on: [d1].
  - [ ] [t2a] Measure write amplification on a copy of [f2].
- [ ] [t3] Build the comparison job for [c2].

# open
- [q1] Who owns the CSV consumer, and does it parse by column position? Affects: [f4], [c4].

# x-glossary
- [outbox] A table written in the same transaction as the business change,
  relayed asynchronously to a message bus.

```sql
CREATE TABLE invoice_outbox (
  id bigserial PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

# check
require: goal, constraints, decisions
refs: resolve
sha256: fda92e1f6e72919f7047ec6ad294cbd7935f23dc942fcfb896513aa114bc81b5
