import { CodeBlock } from "../components/code-block";
import { NavigationHighlights } from "../components/navigation-highlights";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

export default function DocumentationPage() {
  return (
    <>
      <NavigationHighlights />
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site-header">
        <a className="brand" href="#overview"><span className="brand-mark" aria-hidden="true">c.</span>cogitate</a>
        <div className="header-links"><span className="version">Format 0.2</span><a href="https://github.com/kshehadeh/cogitate">GitHub ↗</a></div>
      </header>
      <div className="layout">
        <aside className="sidebar">
          <nav aria-label="Documentation">
            <p className="nav-label">Get acquainted</p>
            <a href="#overview">What is Cogitate?</a>
            <a href="#why">Why it exists</a>
            <a href="#quick-start">Quick start</a>
            <a href="#document-structure">Document structure</a>
            <a href="#syntax">Items &amp; references</a>
            <p className="nav-label">Header reference</p>
            <a href="#goal"><span>#</span> goal</a>
            <a href="#summary"><span>#</span> summary</a>
            <a href="#context"><span>#</span> context</a>
            <a href="#facts"><span>#</span> facts</a>
            <a href="#relationships"><span>#</span> relationships</a>
            <a href="#inconsistencies"><span>#</span> inconsistencies</a>
            <a href="#constraints"><span>#</span> constraints</a>
            <a href="#decisions"><span>#</span> decisions</a>
            <a href="#tasks"><span>#</span> tasks</a>
            <a href="#open"><span>#</span> open</a>
            <a href="#notes"><span>#</span> notes</a>
            <a href="#check"><span>#</span> check</a>
            <a href="#custom"><span>#</span> x-… (custom)</a>
            <p className="nav-label">Go further</p>
            <a href="#conversion">Convert a source</a>
            <a href="#verification">Verification &amp; limits</a>
            <a href="#resources">Examples &amp; resources</a>
          </nav>
          <p className="sidebar-note">Plain text.<br />Human-friendly.<br />AI-readable.</p>
        </aside>
        <main id="main">
          <section id="overview" className="hero">
            <p className="eyebrow">A small format for a big context</p>
            <h1>Clear context.<br /><span>Shared understanding.</span></h1>
            <p className="lead">Cogitate gives your AI the background, facts, rules, and questions it needs, without making it guess which is which.</p>
            <div className="hero-actions"><a className="button" href="#quick-start">Write your first document <span aria-hidden="true">↓</span></a><a className="text-link" href="#goal">Explore the format →</a></div>
            <div className="hero-example">
              <div className="code-label"><span>A little Markdown. A lot less ambiguity.</span><span>.cog.md</span></div>
              <CodeBlock language="cogitate">{"# goal\nRename user_name to username everywhere.\n\n# constraints\n- ! Keep the old column readable for one release.\n- ~ Keep the change in one pull request.\n\n# open\n- ? [q1] Does the CSV consumer use the old name?"}</CodeBlock>
            </div>
            <p>It is Markdown with a few conventions: <strong>typed sections</strong>, <strong>strength markers</strong>, <strong>item IDs</strong>, and optional <strong>source anchors</strong>. Write it in any editor, save it as <code>.cog.md</code>, and paste or attach it to a conversation. No special model or tool is required to read it.</p>
          </section>

          <section id="why">
            <p className="eyebrow">The reason behind the format</p>
            <h2>Context should not be a guessing game.</h2>
            <p>A long prompt can mix an established fact, a tentative idea, a hard requirement, and an unanswered question in the same paragraph. Readers have to reconstruct the intent. As context grows, that distinction gets harder to keep track of.</p>
            <p>Cogitate was built to make those distinctions explicit while staying quick for people to write and consistent for AI to read. It adds structure to familiar Markdown rather than asking you to maintain a complex schema.</p>
            <div className="cards">
              <article><span className="card-number">01 / Work</span><h3>Hand off the whole picture</h3><p>Give an agent a goal, the rules it must respect, decisions already made, and the questions it should not silently answer.</p></article>
              <article><span className="card-number">02 / Knowledge</span><h3>Keep claims connected</h3><p>Turn a reference or report into identifiable facts, their relationships, and apparent conflicts, without inventing work to do.</p></article>
              <article><span className="card-number">03 / Trust</span><h3>Make context inspectable</h3><p>Link a choice to its supporting fact. Attach source quotes. Optionally check references, source anchors, and content integrity.</p></article>
            </div>
            <div className="callout"><strong>Structure is not a guarantee of truth.</strong><p>Cogitate makes intent and provenance easier to inspect. It does not guarantee that a claim is correct, a summary is faithful, or an AI will follow every instruction.</p></div>
          </section>

          <section id="quick-start">
            <p className="eyebrow">Start small</p><h2>Your first context document</h2>
            <ol className="steps">
              <li><strong>Create <code>context.cog.md</code>.</strong> Start with an outcome and a few constraints. Add other sections only when they carry useful information.</li>
              <li><strong>Mark the distinctions.</strong> Use <code>!</code> for a requirement, <code>~</code> for a preference, and <code>?</code> for uncertainty.</li>
              <li><strong>Share it with your AI.</strong> Paste or attach the document. For more consistent interpretation, include the <a href="https://github.com/kshehadeh/cogitate/blob/main/PRIMER.md">short primer</a> in the conversation or system prompt.</li>
            </ol>
            <CodeBlock language="cogitate">{"---\ncogitate: 0.2\nkind: task-oriented\nscope: username migration\n---\n\n# goal\nRename user_name to username without breaking existing readers.\n\n# facts\n- [f1] The CSV export currently reads user_name.\n\n# constraints\n- ! [c1] Keep the old column readable for one release.\n\n# tasks\n- [ ] [t1] Update the CSV export, respecting [c1].\n\n# open\n- ? [q1] Who owns the CSV consumer?"}</CodeBlock>
            <p><a href={`${basePath}/examples/migration.cog.md`} download>Download a complete task-oriented example</a>. You can use the format by hand without installing anything.</p>
            <h3>Optional: install the CLI</h3>
            <p>On macOS or Linux, the installer downloads the latest platform release into <code>~/.local/bin</code> and checks its release checksum. Review the <a href="https://github.com/kshehadeh/cogitate/blob/main/install.sh">installer</a> before running it. Make sure <code>~/.local/bin</code> is on your <code>PATH</code>.</p>
            <CodeBlock language="shell">{"curl -fsSL https://raw.githubusercontent.com/kshehadeh/cogitate/main/install.sh | sh\n\ncogitate lint context.cog.md\ncogitate parse context.cog.md --pretty\ncogitate seal context.cog.md"}</CodeBlock>
            <p>On Windows, download the <code>windows-x64</code> ZIP from <a href="https://github.com/kshehadeh/cogitate/releases">GitHub Releases</a>. For a source checkout, run <code>bun install</code> and substitute <code>bun src/cli.ts</code> for <code>cogitate</code>.</p>
          </section>

          <section id="document-structure">
            <p className="eyebrow">The shape of a document</p><h2>Markdown, with named places for meaning.</h2>
            <p>A document has optional front matter, an optional preamble, content sections, and an optional <code># check</code> section. Each section begins with a level-one heading at column zero, such as <code># facts</code>. Section names are case-insensitive. Use <code>##</code> through <code>######</code> for subheadings within a section.</p>
            <div className="two-column">
              <article className="kind-card"><h3>Task-oriented</h3><p>Use when the primary purpose is to request work, a change, or a resolution. Include <code># goal</code>, then the sections the source supports.</p><CodeBlock>{"kind: task-oriented\n\n# goal\n# facts\n# constraints\n# tasks\n# open"}</CodeBlock></article>
              <article className="kind-card"><h3>Informational</h3><p>Use when the primary purpose is to explain or report. Begin with these three sections in this exact order. Do not add a goal or tasks.</p><CodeBlock>{"kind: informational\n\n# summary\n# facts\n# relationships\n# inconsistencies"}</CodeBlock><p><code># inconsistencies</code> is optional; other supported sections can follow.</p></article>
            </div>
            <p>Choose by the source’s intent, not its filename or isolated words like “must.” Mixed material is task-oriented if requesting work is the primary purpose; otherwise it is informational. Handwritten and older documents can omit <code>kind</code>.</p>
            <h3>Front matter</h3>
            <p>Begin the file with an exact <code>---</code> line. Write single-line <code>key: value</code> entries, then close with another <code>---</code>. Keys are case-insensitive and stored in lowercase; values are strings. Use <code>cogitate: 0.2</code> to declare the format version, not the CLI release version.</p>
            <div className="table-wrap"><table>
              <caption>Common front matter fields</caption>
              <thead><tr><th>Key</th><th>What it records</th></tr></thead>
              <tbody>
                <tr><td><code>cogitate</code></td><td>Format version, currently <code>0.2</code>.</td></tr>
                <tr><td><code>kind</code></td><td><code>task-oriented</code> or <code>informational</code>, if specified.</td></tr>
                <tr><td><code>scope</code></td><td>A useful description of what this document covers.</td></tr>
                <tr><td><code>source</code></td><td>The original path, URL, or ticket key.</td></tr>
                <tr><td><code>source-file</code></td><td>A saved source path relative to the <code>.cog.md</code> file.</td></tr>
                <tr><td><code>source-sha256</code></td><td>The hash of the input-normalized source text.</td></tr>
                <tr><td><code>converted-by</code></td><td>The producing tool or agent and its version.</td></tr>
              </tbody>
            </table></div>
            <p>Sections can contain paragraphs, bullet or numbered items, nested items, subheadings, and fenced code blocks. The following reference examples are excerpts; an ID such as <code>[f1]</code> can refer to an item in another section of the same document.</p>
          </section>

          <section id="syntax">
            <p className="eyebrow">Small conventions, explicit intent</p><h2>Items, markers, and references</h2>
            <p>An item’s optional prefixes must appear in this order: <strong>marker → checkbox → ID → text → anchors</strong>.</p>
            <CodeBlock language="cogitate">{"- ! [ ] [t1] Update the export before removing the column. << \"Update the export first\""}</CodeBlock>
            <div className="table-wrap"><table>
              <caption>Item syntax at a glance</caption>
              <thead><tr><th>Syntax</th><th>Meaning</th></tr></thead>
              <tbody>
                <tr><td><code>!</code></td><td>Must: a hard requirement. Follow the marker with a space.</td></tr>
                <tr><td><code>~</code></td><td>Prefer: a soft preference, not an absolute rule.</td></tr>
                <tr><td><code>?</code></td><td>Uncertain: do not treat it as confirmed.</td></tr>
                <tr><td>No marker</td><td>A plain statement.</td></tr>
                <tr><td><code>[ ]</code> / <code>[x]</code></td><td>Not done / done. Uppercase <code>[X]</code> also means done.</td></tr>
                <tr><td><code>[f1]</code> at the start</td><td>Names the item so other blocks can reference it.</td></tr>
                <tr><td><code>[f1]</code> in text</td><td>Refers to the named item.</td></tr>
                <tr><td><code>&lt;&lt; "quote"</code></td><td>Words from a source, placed at the very end of the item.</td></tr>
                <tr><td><code>&lt;&lt; inferred</code></td><td>The writer’s inference, rather than a claim stated by the source.</td></tr>
              </tbody>
            </table></div>
            <h3>IDs connect your context</h3>
            <p>IDs begin with a letter and can then contain letters, digits, underscores, dots, and hyphens. They are case-insensitive, must be unique across the document, and cannot be <code>x</code>, which is reserved for checkboxes. Prefixes like <code>f</code> or <code>c</code> are useful conventions, not required types.</p>
            <CodeBlock language="cogitate">{"# facts\n- [f1] The CSV export reads user_name.\n\n# decisions\n- [d1] Migrate the export first. Because: [f1].\n\n# tasks\n- [ ] [t1] Update the export as decided in [d1]."}</CodeBlock>
            <p>Words like “Because:” or “Blocks:” have no special parser meaning. The bracketed IDs carry the links. Markdown links such as <code>[docs](https://example.com)</code> and bracketed text inside inline code are not references.</p>
            <h3>Nesting and continuation</h3>
            <p>Indent a bullet farther than the previous bullet to make it a child. Tabs count as four spaces. A non-bullet line immediately after an item continues its text. After a blank line, it continues only if indented farther than the item’s bullet; otherwise it starts a paragraph.</p>
            <h3>Source anchors</h3>
            <p>Put one or more anchors at the very end, after any continuation lines. Escape a double quote as <code>\"</code> and a backslash as <code>\\</code> inside a quoted anchor. Typographic double quotes are accepted too. An anchor elsewhere is ordinary text. Anchors are optional unless <code># check</code> requires grounding for the relevant section.</p>
          </section>

          <div className="reference-intro"><p className="eyebrow">Header reference</p><h2>A place for every kind of context.</h2><p>Choose sections for what the information means, not just how it looks. You do not need every header in every document.</p></div>

          <section id="goal" className="reference">
            <div className="section-title"><h2><code># goal</code></h2><span className="tag">Outcome</span></div>
            <p className="section-lead">What the work is trying to achieve.</p>
            <p>Describe the desired end state, not just a list of steps. Use it for task-oriented material. Constraints describe the boundaries; tasks describe the work. Keep those distinctions separate.</p>
            <CodeBlock language="cogitate">{"# goal\nRename user_name to username everywhere without breaking\nexisting readers during the transition."}</CodeBlock>
            <p><strong>Use when:</strong> you are asking for a change or deliverable. Informational documents should begin with <code># summary</code> instead; inventing a goal would change their intent.</p>
          </section>

          <section id="summary" className="reference">
            <div className="section-title"><h2><code># summary</code></h2><span className="tag">Overview</span></div>
            <p className="section-lead">A concise overview of informational material.</p>
            <p>Orient the reader to the subject and its main takeaways. Keep detailed claims in <code># facts</code> and their connections in <code># relationships</code>. A paragraph or a few items is enough.</p>
            <CodeBlock language="cogitate">{"# summary\nThe reference describes response caching, with conflicting\nclaims about the cache lifetime."}</CodeBlock>
            <p><strong>Format rule:</strong> this is the first section in a document marked <code>kind: informational</code>, followed by <code># facts</code> and <code># relationships</code>. Under required grounding, summary items need anchors; paragraphs do not.</p>
          </section>

          <section id="context" className="reference">
            <div className="section-title"><h2><code># context</code></h2><span className="tag">Background</span></div>
            <p className="section-lead">The narrative, history, and background that explain the situation.</p>
            <p>Explain how things got here and why the subject matters. Use paragraphs when they are clearer than bullets. Move specific current claims to <code># facts</code> and rules for the solution to <code># constraints</code>.</p>
            <CodeBlock language="cogitate">{"# context\nThe username migration is part of a naming cleanup.\nOlder clients and a scheduled CSV export still expect\nthe original column name."}</CodeBlock>
            <p><strong>Good fit:</strong> previous attempts, project history, stakeholder background, or a short explanation that would lose meaning if split into isolated facts.</p>
          </section>

          <section id="facts" className="reference">
            <div className="section-title"><h2><code># facts</code></h2><span className="tag">Claims</span></div>
            <p className="section-lead">Things that are true, or believed true, right now.</p>
            <p>Write distinct claims and preserve dates, scope, attribution, and qualifications. Give important facts IDs so decisions and relationships can refer to them. Mark unconfirmed claims with <code>?</code> instead of presenting them as certain.</p>
            <CodeBlock language="cogitate">{"# facts\n- [f1] Responses are cached for 60 seconds. << \"cache stores responses for 60 seconds\"\n- [f2] Requests within 60 seconds reuse the response. << \"Requests within 60 seconds reuse the cached response\"\n- [f3] The overview reports a 120-second lifetime. << \"overview says the cache stores responses for 120 seconds\""}</CodeBlock>
            <p><strong>Format rule:</strong> every fact item in an informational document needs an ID. It is the second section, immediately after <code># summary</code>. Quotes help trace a claim, but do not prove that your paraphrase is accurate.</p>
          </section>

          <section id="relationships" className="reference">
            <div className="section-title"><h2><code># relationships</code></h2><span className="tag">Connections</span></div>
            <p className="section-lead">Connections between facts, linked with item references.</p>
            <p>Explain how facts relate: one may support, depend on, explain, or qualify another. Reference the connected fact IDs. Do not turn correlation into causation. If the source does not state the connection, mark it <code>&lt;&lt; inferred</code>.</p>
            <CodeBlock language="cogitate">{"# relationships\n- [r1] [f1] explains the reuse window in [f2]. << inferred"}</CodeBlock>
            <p><strong>Format rule:</strong> this is the third section in an informational document. Each relationship item in that kind of document must reference at least two distinct facts.</p>
            <p>If the source supports no connections, keep the section and use this paragraph rather than inventing a relationship:</p>
            <CodeBlock language="cogitate">{"# relationships\nNo relationships supported by the source."}</CodeBlock>
          </section>

          <section id="inconsistencies" className="reference">
            <div className="section-title"><h2><code># inconsistencies</code></h2><span className="tag">Apparent conflicts</span></div>
            <p className="section-lead">Claims that appear to conflict, without choosing a winner.</p>
            <p>Preserve both claims and explain the apparent conflict. Keep their dates, scope, attribution, and qualifiers intact: statements about different periods or systems may not contradict each other. Use <code>?</code> for uncertainty and <code>&lt;&lt; inferred</code> when the conflict is your interpretation.</p>
            <CodeBlock language="cogitate">{"# inconsistencies\n- ? [i1] [f1] and [f3] report different cache lifetimes;\n  the source does not resolve this. << inferred"}</CodeBlock>
            <p><strong>Format rule:</strong> optional for informational material, after relationships. Each item in an informational document must reference at least two distinct facts. Omit the section if no supported conflict exists; do not add an empty placeholder or silently resolve a conflict.</p>
          </section>

          <section id="constraints" className="reference">
            <div className="section-title"><h2><code># constraints</code></h2><span className="tag">Boundaries</span></div>
            <p className="section-lead">Rules the solution must or should follow.</p>
            <p>Separate non-negotiable requirements from preferences. Use <code>!</code> for a hard rule and <code>~</code> for something desirable but flexible. A constraint is a boundary on the solution, not a proposed implementation step.</p>
            <CodeBlock language="cogitate">{"# constraints\n- ! [c1] Keep the old column readable for one release.\n- ~ [c2] Keep the change in one pull request if practical."}</CodeBlock>
            <p><strong>Reading guidance:</strong> if a requested action conflicts with a hard constraint, point out the conflict rather than silently choosing one. IDs make it easy to say “this would violate [c1].”</p>
          </section>

          <section id="decisions" className="reference">
            <div className="section-title"><h2><code># decisions</code></h2><span className="tag">Settled choices</span></div>
            <p className="section-lead">Choices already made, ideally citing their reasons.</p>
            <p>Record what has been decided so the reader does not reopen it accidentally. Reference supporting facts or constraints, and include the reason in ordinary text. Put undecided alternatives in <code># open</code>.</p>
            <CodeBlock language="cogitate">{"# decisions\n- [d1] Migrate the CSV export before removing the old column.\n  Because: [f1]. Respects: [c1]."}</CodeBlock>
            <p><strong>Watch for:</strong> a decision depending on an uncertain item. The linter warns when a decision cites an item marked <code>?</code>; the warning flags an assumption, not proof that the decision is wrong.</p>
          </section>

          <section id="tasks" className="reference">
            <div className="section-title"><h2><code># tasks</code></h2><span className="tag">Work items</span></div>
            <p className="section-lead">Work to do, usually with checkboxes.</p>
            <p>Describe actionable work and tie it to relevant decisions and constraints. Use <code>[ ]</code> for pending work and <code>[x]</code> for completed work. If a task has a strength marker, put it before the checkbox.</p>
            <CodeBlock language="cogitate">{"# tasks\n- ! [ ] [t1] Update the export, respecting [c1].\n  - [ ] [t2] Add a regression test for the old name.\n- [x] [t3] Identify the current CSV reader."}</CodeBlock>
            <p><strong>Use when:</strong> work is requested or tracked. Do not manufacture tasks from an informational source. A document marked <code>kind: informational</code> must not contain this section.</p>
          </section>

          <section id="open" className="reference">
            <div className="section-title"><h2><code># open</code></h2><span className="tag">Unresolved</span></div>
            <p className="section-lead">Questions that still need an answer.</p>
            <p>Make gaps visible. Use this section for unanswered questions, unresolved alternatives, and unknowns that could affect the outcome. Assign IDs if another item depends on an answer.</p>
            <CodeBlock language="cogitate">{"# open\n- ? [q1] Who owns the CSV consumer?\n- ? [q2] Is one release long enough for downstream clients?"}</CodeBlock>
            <p><strong>Reading guidance:</strong> do not treat an unknown as an established fact. Flag it if your answer depends on it. Move confirmed information into facts or record a settled choice in decisions.</p>
          </section>

          <section id="notes" className="reference">
            <div className="section-title"><h2><code># notes</code></h2><span className="tag">Other context</span></div>
            <p className="section-lead">Useful material that does not belong in another section.</p>
            <p>Keep miscellaneous observations, links, and reminders here. Paragraphs, items, subheadings, and code blocks are all available. Avoid hiding a hard requirement or an essential fact in a catch-all section.</p>
            <CodeBlock language="cogitate">{"# notes\n## Review reminder\nInclude the CSV owner in the migration review.\n\n- Related reference: [migration guide](https://example.com/guide)"}</CodeBlock>
            <p><strong>Tip:</strong> if a recurring category deserves a name, give it a custom <code># x-...</code> section instead.</p>
          </section>

          <section id="check" className="reference">
            <div className="section-title"><h2><code># check</code></h2><span className="tag">Verification only</span></div>
            <p className="section-lead">Optional instructions for deterministic checks, not content for the AI.</p>
            <p>Write <code>key: value</code> lines; a bullet prefix is also allowed. Keep a single check section, usually at the end. It is excluded from the canonical document and its hash. Adding or updating it does not change the content hash.</p>
            <CodeBlock language="cogitate">{"# check\nrequire: goal, facts, constraints\nrefs: resolve\ngrounding: optional"}</CodeBlock>
            <div className="table-wrap"><table>
              <caption>Supported check keys</caption>
              <thead><tr><th>Key</th><th>Values and behavior</th></tr></thead>
              <tbody>
                <tr><td><code>require</code></td><td>Comma-separated section names. Missing listed sections are errors.</td></tr>
                <tr><td><code>refs</code></td><td><code>resolve</code> (default) errors on unresolved references; <code>warn</code> warns; <code>ignore</code> ignores them.</td></tr>
                <tr><td><code>grounding</code></td><td><code>optional</code> (default) or <code>required</code>. Required grounding checks that each item in summary, facts, relationships, inconsistencies, constraints, decisions, tasks, and open has a quote or an inferred anchor.</td></tr>
                <tr><td><code>sha256</code></td><td>64 hex characters. A malformed value or a mismatch with the canonical content hash is an error.</td></tr>
              </tbody>
            </table></div>
            <p>Use <code>cogitate seal context.cog.md</code> to write a real <code>sha256</code> value, rather than typing a placeholder. Grounding does not require anchors on paragraphs, code blocks, or items in context, goal, notes, or custom sections.</p>
            <div className="callout"><strong>Checking is optional.</strong><p>A document without a check section, or one that fails lint, is still usable input for a model. The check section is for tooling; the model should ignore it.</p></div>
          </section>

          <section id="custom" className="reference">
            <div className="section-title"><h2><code># x-...</code></h2><span className="tag">Extensions</span></div>
            <p className="section-lead">Custom sections for context that needs its own category.</p>
            <p>Start custom names with <code>x-</code>, such as <code># x-glossary</code> or <code># x-reviewers</code>. They can use the same content blocks and references as other sections, and they are included in the content hash.</p>
            <CodeBlock language="cogitate">{"# x-glossary\n- [g1] Legacy reader: a client still using user_name.\n\n# x-reviewers\nAsk the CSV owner to review changes affecting [g1]."}</CodeBlock>
            <p><strong>Format rule:</strong> other unknown header names still parse, but produce a lint warning. The <code>x-</code> prefix identifies an intentional extension; it does not add new semantic checks.</p>
          </section>

          <section id="conversion">
            <p className="eyebrow">From existing material to structured context</p><h2>Convert documents and tickets</h2>
            <p>The CLI can drive an agent over the <a href="https://agentclientprotocol.com">Agent Client Protocol (ACP)</a> to convert a local file, standard input, URL, or ticket key. Cogitate does not call a model itself. The agent supplies its own model, login, and connectors.</p>
            <CodeBlock language="shell">{"cogitate context ticket.md\ncogitate context PAY-318\ncogitate context https://example.com/spec\ncogitate context ticket.md --update ticket.cog.md\ncogitate context ticket.md --agent \"<your ACP agent command>\""}</CodeBlock>
            <p>The default agent is <code>droid exec --output-format acp</code>. Override it with <code>--agent</code> or <code>COGITATE_AGENT</code>. URL and ticket fetching depend on the agent’s available tools and access.</p>
            <ol className="steps">
              <li><strong>Classify the source.</strong> The agent determines its primary purpose before conversion. Classification uses the content, not a ticket-shaped name.</li>
              <li><strong>Structure and ground it.</strong> The agent writes supported sections, quotes the source or marks inferences, and preserves meaningful connections and apparent conflicts.</li>
              <li><strong>Check and repair.</strong> The linter checks the result with required grounding. Errors go back to the agent, up to three attempts by default. Classification has its own separate retry limit.</li>
              <li><strong>Record and seal.</strong> A successful conversion records provenance and a content hash. Agent-fetched sources are saved next to the output as <code>*.source.md</code>.</li>
            </ol>
            <p>If conversion still fails, the last generated attempt is written to <code>&lt;out&gt;.rejected</code> and the command exits with status 1. A classification failure produces no document. <code>--update</code> reclassifies the current source and preserves IDs that still apply.</p>
            <p><strong>Permissions:</strong> Cogitate approves agent permission requests for read, search, fetch, and think, and rejects other requests unless you pass <code>--allow-all</code>. The agent’s own settings still control tools it runs without asking. Cogitate offers no file or terminal tools through ACP.</p>
          </section>

          <section id="verification">
            <p className="eyebrow">Know what a check actually proves</p><h2>Verification, canonical form, and limits</h2>
            <p><code>cogitate lint</code> can catch duplicate IDs, broken references, missing required sections, invalid informational structure, missing required anchors, source mismatches, and content hash mismatches. Warnings flag issues such as unknown sections or decisions based on uncertain items. Lint exits 1 on errors; <code>--strict</code> also fails on warnings.</p>
            <CodeBlock language="shell">{"cogitate lint context.cog.md\ncogitate lint context.cog.md --source original.md\ncogitate lint context.cog.md --json\ncogitate hash context.cog.md\ncogitate seal context.cog.md"}</CodeBlock>
            <h3>What the content hash covers</h3>
            <p>Parsing produces a canonical document containing metadata, the preamble, and content sections. Items retain their markers, checkbox states, IDs, text, references, anchors, inference flags, and children. Paragraphs, code, and subheadings retain their own block shapes. Line numbers and the check section are excluded.</p>
            <ul>
              <li>Input normalization removes a leading BOM, normalizes line endings to LF, and applies Unicode NFC.</li>
              <li>Whitespace in item, paragraph, and heading text is collapsed and trimmed. Rewrapping prose does not change the hash.</li>
              <li>Code content is kept except for fence indentation and trailing whitespace on each line.</li>
              <li>Metadata keys, section names, IDs, and references are lowercased.</li>
            </ul>
            <p>The CLI serializes the canonical value using RFC 8785 (JSON Canonicalization Scheme), then computes its SHA-256. Content edits, including adding metadata or sections, change the hash. Sealing records the current hash; it is not a signature and does not prove authorship.</p>
            <h3>What source checks cover</h3>
            <p>When source text is available via <code>--source</code> or <code>source-file</code>, quoted anchors must appear as substrings of the match-normalized source. Matching normalizes input and typographic quotes, removes asterisks, underscores, and backticks, collapses whitespace, and lowercases the text. It is not an exact byte match or a semantic check.</p>
            <p><code>source-sha256</code> separately checks the input-normalized source text. If a saved source changes, anchor or source-hash errors can show that the conversion is out of date.</p>
            <div className="callout"><strong>The review still belongs to you.</strong><p>A matching quote does not prove that a paraphrase, strength marker, inferred connection, or apparent inconsistency is faithful. An agent-fetched copy does not prove what the original system currently holds. Source classification and semantic interpretation are agent judgments, not deterministic guarantees.</p></div>
            <p>The parser is tolerant and produces a document even when it reports errors. For exact canonical JSON shapes and the full diagnostic list, see the <a href="https://github.com/kshehadeh/cogitate/blob/main/SPEC.md">format specification</a>.</p>
          </section>

          <section id="resources">
            <p className="eyebrow">Keep exploring</p><h2>Examples and resources</h2>
            <div className="resource-links">
              <a href={`${basePath}/examples/migration.cog.md`} download><strong>Task-oriented example ↓</strong><span>A complete migration handoff with linked facts, constraints, decisions, and tasks.</span></a>
              <a href={`${basePath}/examples/cache-reference.cog.md`} download><strong>Informational example ↓</strong><span>A cache reference with grounded facts, a relationship, and an apparent conflict.</span></a>
              <a href={`${basePath}/examples/cache-reference.source.md`} download><strong>Example source ↓</strong><span>The original text used to check the informational example’s anchors.</span></a>
              <a href="https://github.com/kshehadeh/cogitate/blob/main/SPEC.md"><strong>Format specification ↗</strong><span>The authoritative rules, canonical form, and diagnostic codes.</span></a>
              <a href="https://github.com/kshehadeh/cogitate/blob/main/PRIMER.md"><strong>Model primer ↗</strong><span>A short prompt snippet for more consistent interpretation.</span></a>
              <a href="https://github.com/kshehadeh/cogitate"><strong>Source &amp; CLI documentation ↗</strong><span>Installation, library usage, development, and releases.</span></a>
            </div>
          </section>
          <footer><a className="brand" href="#overview">cogitate</a><p>Markdown with intent. Format 0.2 · CLI 0.3.0</p><a href="https://github.com/kshehadeh/cogitate">View the project ↗</a></footer>
        </main>
      </div>
    </>
  );
}
