# XauCloud engine sync

The private XauAI-Sniper **Sync Apex engine** workflow runs on engine-source
changes to main. It reads the exact XauCloud main commit and the workflow's
explicit Apex builder commit. It produces a short-lived Actions artifact
containing source files and an Apex-V4.source.json receipt only. The workflow
does not compile an EX5, publish a release, install on MT5, deploy Apex, change
an approved evidence profile, or enable trading.

If a job fails before running steps, inspect the run's **Checks annotations**
before changing code. A runner/account restriction cannot be resolved by
editing the engine generator. If a build step fails, compare the reported
source commit and changed anchor/include to the current engine. Keep the last
approved binary and profile until the incompatibility is resolved and checked.

A private candidate receipt binds the exact XauCloud source commit, source
SHA-256, version and build string, and records the digest of every engine input
and emitted source file. On an engine revision, the updated candidate can be
built and tested without changing live configuration. The supervised Mac
compile entry point in XauAI-Sniper, apex/compile-mac.sh, uses the checked-in
receipt and rejects a newer engine until its receipt is regenerated. Keep the
Apex builder revision pinned in the workflow and compiler entry point in sync.
A normal Actions artifact is not a release or a broker parity test.

Apex's native M10 evidence loader uses the explicitly configured
APEX4_APPROVED_ENGINE_PROFILE; its existing legacy default is not changed by
candidate generation. For installations that read a local evidence directory,
also pin APEX4_CANONICAL_SOURCE_COMMIT to the approved commit. Only update that
configuration with authorization after verifying the exact binary and receipt
on an isolated terminal and validating its broker/account evidence. Missing or
mismatched evidence is withheld; do not remove the compatibility check to make
a mixed release appear to work.
