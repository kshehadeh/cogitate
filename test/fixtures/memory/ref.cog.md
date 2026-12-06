---
cogitate: 0.2
kind: informational
scope: export readers
---

# summary
The nightly CSV export depends on the original column name.

# facts
- [f1] The CSV export reads `user_name`.
- [f2] The export runs nightly.

# relationships
- [r1] [f1] is read on the schedule in [f2].
