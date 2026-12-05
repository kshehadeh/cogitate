---
scope: deliberately broken example
---

# facts
- [f1] The API is rate limited to 100 req/s.
- [f1] The API has no rate limit.
- ? [f2] The vendor might raise the limit next month.

# decisions
- [d1] Batch requests in groups of 50. Because: [f1], [f2], [c9].

# requirements
- this section name is not a known type

# check
require: goal, constraints
sha256: 0000000000000000000000000000000000000000000000000000000000000000
