---
cogitate: 0.2
kind: informational
scope: cache behavior reference
source: examples/sources/cache-reference.md
source-file: ../sources/cache-reference.md
---

# summary
The reference describes response caching, with conflicting lifetime claims.

# facts
- [f1] Responses are cached for 60 seconds. << "cache stores responses for 60 seconds"
- [f2] Requests within 60 seconds reuse the cached response. << "Requests within 60 seconds reuse the cached response"
- [f3] The overview reports a 120-second lifetime. << "overview says the cache stores responses for 120 seconds"

# relationships
- [r1] [f1] explains the reuse window in [f2]. << inferred

# inconsistencies
- ? [i1] [f1] and [f3] report different cache lifetimes; the source does not resolve this. << inferred

# check
require: summary, facts, relationships
grounding: required
