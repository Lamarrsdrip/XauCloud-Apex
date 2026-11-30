# Provision independent Apex Hourly Outlook calibration
The checked-in research replay is pullback-only and has no genuine STRONG rules. It must not be promoted as a calibrated Outlook. The native dashboard now distinguishes missing, malformed, future-dated and empty knowledge. It does not change grade thresholds, trading hours or basket execution.

On the XauCloud backend host, using Node 22+ and the existing production backend configuration, run the read-only provisioning script against the built XauCloud backend (dist/db.js). It uses the existing education case collection, deduplicates resolved Outlook hours, uses the same chronological rule discovery, and reports a holdout. It fails if there are fewer than 200 resolved Outlook cases, insufficient training history, or no STRONG rules/cases. It does not train pullbacks. Do not overwrite a previously calibrated mixed-strategy file.

```bash
# In the Apex checkout, with actual XauCloud backend path and existing DB access:
node --experimental-strip-types scripts/provision-apex4-outlook.mjs /path/to/XauAI-Sniper/backend_node /private/apex4-knowledge.new.json
```

Inspect the reported real counts and holdout results; the latter are not proof of profitability. If the output is acceptable, copy the file securely to the Apex VPS. With the service stopped or during a controlled deployment, install it atomically as DATA_DIR/apex4-knowledge.json (systemd example: /var/lib/xaucloud-apex/apex4-knowledge.json), using the service user's ownership and private permissions. If APEX4_KNOWLEDGE_FILE is explicitly configured it takes precedence: use the configured location or change it deliberately. Preserve any existing valid pullback calibration; do not replace a mixed file with this Outlook-only file without reviewing the impact on legacy candidate pullback execution. The native EA pullback engine is separate.

Verify authenticated dashboard status, actual strategy selection and arm state. Observe a fresh hour and verify native evidence, grade and the exact terminal response. Ready means historical grading is available, not a promise that a signal is STRONG or will execute.
