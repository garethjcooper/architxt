### Sequence diagram syntax

Start with `sequenceDiagram`.

Participants can be declared explicitly:

- `participant Alice`
- `participant Alice as Bob` — alias (the alias is what messages use)
- `actor Alice`
- `actor Alice as Bob`
- Special lifeline shapes: `boundary`, `control`, `entity`, `database`, `collections`, `queue`

Example declarations:
```text
sequenceDiagram
    participant Alice
    participant Bob
    actor John as John
```

Messages (arrows). Exactly one arrow form per message; the forms below are the complete set:

- `A->>B: text` — solid line, filled (closed) arrowhead (the standard synchronous call)
- `A-->>B: text` — dashed line, filled arrowhead (the standard reply/return)
- `A->B: text` — solid line, open (stick) arrowhead
- `A-->B: text` — dashed line, open arrowhead
- `A-xB: text` — solid line with a cross at the target (lost/async message)
- `A--xB: text` — dashed line with a cross at the target

Do NOT invent other arrow shapes. In particular `A->>>B` and `A-->>>B` are NOT distinct valid forms — use `->>` / `-->>` instead.

Activations:

- `activate A` / `deactivate A` as separate lines, OR the shorthand `A->>+B: text` (activate B) and `A-->>-B: text` (deactivate B) appended to a message. Never nest activations on the same participant.

Combined fragments:

- `loop text ... end`
- `alt text ... else ... end`
- `opt text ... end`
- `par text ... and ... end`
- `critical text ... option ... end`
- `break text ... end`
- `rect rgb(255,0,0) ... end`

Notes:

- `Note over A,B: text` — spans participants A to B
- `Note left of A: text`
- `Note right of A: text`
- `Note over A: text` — single participant

Sequence-specific rules:

- `autonumber` may appear once after the diagram header to auto-number messages.
- `box rgb(200,150,255) GroupName ... end` groups participants into boxes; participants inside a box are indented under it.
- Semicolons `;` terminate statements — NEVER put a semicolon inside message text, note text, or fragment header text, even inside double quotes (quoting does NOT protect a semicolon; `A->>B: "first; second"` still fails to parse). If a message needs to read like multiple statements, split it into multiple messages or replace semicolons with dashes/commas.

### Message-label quoting rule (MANDATORY)

For any text after `:` (message text, note text, loop/alt/opt header text), the text MUST be wrapped in double quotes if it contains any character other than letters, digits, single spaces, or hyphens. This includes parentheses `()`, brackets `[]`, braces `{}`, slashes `/`, backslashes `\`, commas, periods, ampersands, colons, or pipe characters.

- Correct: `A->>B: "POST /convert (raw file bytes, target format)"`
- Correct: `A->>B: "IDoc payload (HTTPS/TLS)"`
- Correct: `A->>B: simple payload`
- Wrong (unsafe — older Mermaid versions and strict renderers reject these): `A->>B: POST /convert (raw file bytes, target format)` — unquoted `)` and `/` in a label.
- Wrong (unsafe): `A->>B: IDoc payload (HTTPS/TLS)` — unquoted `/` and `()` in a label.

If the text itself contains a double-quote character, use single quotes to wrap it instead (`A->>B: 'say "hi"'`), or remove/replace the double quote. Never leave a message that needs quoting unquoted.

Example:
```json
{ "type": "sequenceDiagram", "content": "sequenceDiagram\n  autonumber\n  participant A as App\n  participant S as Server\n  A->>+S: \"POST /convert (raw file)\"\n  S-->>-A: \"200 OK\"" }
```

Rules:
- Participants are optional; if omitted, the first bare id in a message becomes a participant implicitly.
- Participant/alias names in labels should be plain display names followed by the canonical entity id in the form `Display Name example-type:EXAMPLE-001`. Do NOT use parentheses `()`, square brackets `[]`, or the narrative entity-reference format `[[Name (type:id)]]` inside Mermaid labels. The id must be a plain space-separated `type:id` suffix. Wrong: `Example System (EXAMPLE-001)` or `[[Example System (example-type:EXAMPLE-001)]]`. Right: `Example System example-type:EXAMPLE-001`. Do not put raw catalog references such as `EXT:EXT-ERP-001` or `A-C:XFR-ENG-001` inside labels as plain text.
- Message text: if the provided context includes an existing contextual-graph or mental-model edge between the same two participants, reuse its exact `label` and `type` for the message. Only generate a new message when no such edge exists. Direction does not matter for this lookup.
- One message, declaration, activation, note, or fragment line per line.
- No blank lines inside the Mermaid source.
