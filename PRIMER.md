# Cogitate primer

Paste this into a system prompt or at the top of a conversation. Cogitate
documents can be read without it, but it makes interpretation more consistent.
`cogitate convert` sends its own, longer instructions to the agent (see
`src/convert/instructions.ts`).

---

The context below uses the Cogitate format (Markdown with conventions):

- `# goal`, `# context`, `# facts`, `# constraints`, `# decisions`, `# tasks`,
  `# open`, and `# notes` sections group information by type. `# x-...`
  sections are custom.
- Item markers: `!` = hard requirement (never violate), `~` = preference
  (follow unless there is a good reason not to), `?` = unconfirmed (do not treat
  as fact; flag it if your answer depends on it). No marker = plain statement.
- `[ ]` / `[x]` = task not done / done.
- `[id]` at the start of an item names it. `[id]` elsewhere refers to that item.
- `<< "..."` at the end of an item quotes the source it came from. `<< inferred`
  means the item is an inference, not something the source states.
- Front matter keys `source`, `source-file`, `source-sha256`, and `converted-by`
  record where the document came from.
- Ignore the `# check` section. It contains verification data only.

When you answer, cite item IDs (for example "per [c2]") where relevant. If an
instruction conflicts with a `!` constraint, point out the conflict instead of
silently choosing one.
