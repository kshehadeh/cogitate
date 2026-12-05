# PAY-318: Retry failed card payments automatically

**Type:** Story  **Priority:** High  **Reporter:** Dana Ruiz  **Assignee:** unassigned
**Labels:** payments, reliability

## Description

About 4% of card charges fail with soft declines (insufficient funds, issuer
unavailable). Today these invoices are marked `failed` and support retries them
by hand, which takes the team roughly 6 hours a week.

We want the billing worker to retry soft-declined charges automatically using
a backoff schedule. Hard declines (stolen card, closed account) must never be
retried.

## Acceptance criteria

- Retries happen at 1 hour, 24 hours, and 72 hours after the first failure.
- A charge is retried at most 3 times.
- Customers receive an email before the final retry.
- Retries must be idempotent: the same invoice can never be charged twice.
- The retry schedule should be configurable per merchant, if it is not too much work.

## Comments

**Sam Okafor:** Stripe already exposes `decline_code`, so we can tell soft and
hard declines apart without calling the issuer.

**Dana Ruiz:** Legal might require explicit customer consent for automatic
retries in the EU. I've asked, no answer yet.

**Priya Natarajan:** We decided in the payments sync to reuse the existing
`jobs` queue instead of adding a new scheduler.
