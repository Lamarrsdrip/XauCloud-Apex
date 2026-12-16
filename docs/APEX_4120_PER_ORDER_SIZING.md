# Apex V4.120 candidate: same signal, account-specific size

The canonical Outlook and broker-native Pullback paths are unchanged. The selected leverage is not a signal grade or shared exposure veto. It adjusts only the volume presented to the existing broker validation for each new order. The release pin, compiled downloads, terminals, and account, safety, restart, stop and exit policies stay unchanged.

- **Broker default:** original equity-based clip and broker validation, unchanged.
- **1:100 / 1:200 / 1:500:** multiply the already-approved clip by the selected leverage divided by the broker-reported account leverage, capped at 1. A virtual setting never increases the original strategy clip or changes broker leverage. Example with a 1:500 broker and an approved 0.10-lot clip: 0.02 / 0.04 / 0.10 lots respectively, before broker volume and margin checks.
- Where the multiplier produces less than the broker minimum, try the minimum only if the original strategy clip permits it and real broker validation passes. If the terminal cannot report its leverage, a virtual setting tries no more than that minimum. The broker's minimum, steps, maximum, and real margin remain binding. Broker-rejection retries further cap the already-scaled size and do not apply the multiplier twice.
- Open positions and pending orders are not screened against an additional **virtual** notional cap. Their real margin and the original basket ownership, pending-order and uncertainty guards still apply. Identical shared signals are not a guarantee of identical broker fills; local pullback detection remains local.

Pinned generator: `node scripts/build-apex-v4-120.mjs <pinned XauCloud ea_code> <separate output directory>`. Do not promote this source candidate or replace a running EA without sign-off and isolated MT5 validation.
