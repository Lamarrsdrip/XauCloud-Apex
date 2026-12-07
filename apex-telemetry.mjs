const fields = [
  'lastSeen', 'lastAccount', 'broker', 'server', 'currency', 'eaVersion', 'buildId', 'tradeMode',
  'symbol', 'balance', 'equity', 'freeMargin', 'marginLevel', 'openPositions', 'basketVolume',
  'campaignActive', 'campaignState', 'layers', 'appliedRevision', 'appliedConfigHash',
  'terminalConnected', 'terminalTradeAllowed', 'eaTradeAllowed', 'observerOnly', 'preflightBlock',
  'scanGate', 'instanceId', 'magic', 'lastAckRevision', 'lastAckAt', 'lastAckStatus', 'nativeBasket'
];

export function extractLegacyTelemetry(license) {
  const telemetry = Object.fromEntries(fields.filter(field => Object.hasOwn(license, field))
    .map(field => [field, license[field]]));
  if (!Object.keys(telemetry).length) return null;
  if (Number.isFinite(telemetry.nativeBasket?.observedAt)) {
    telemetry.lastNativeContact = telemetry.nativeBasket.observedAt;
    telemetry.lastMarketObservation = telemetry.nativeBasket.quote?.atMs ?? null;
  }
  return telemetry;
}

export function withCurrentTelemetry(license, telemetry) {
  if (!license) return null;
  const result = { ...license };
  for (const field of fields) delete result[field];
  return { ...result, ...telemetry };
}

export function bindingEpoch(license) {
  return Number(license?.bindingEpoch ?? 0);
}

export function mergeNativeObservation(previous, snapshot, { account, startedAt, controlOnly, reportedQuoteAt }) {
  const telemetry = { ...previous, lastAccount: account };
  if (startedAt < (telemetry.lastNativeContact ?? 0)) return null;
  telemetry.lastNativeContact = startedAt;
  telemetry.lastSeen = new Date(startedAt).toISOString();
  const previousQuoteAt = telemetry.lastMarketObservation;
  const quoteAt = snapshot.quote?.atMs;
  if (quoteAt != null && (previousQuoteAt == null || quoteAt > previousQuoteAt)) {
    telemetry.lastMarketObservation = quoteAt;
    telemetry.lastQuote = snapshot.quote;
  }
  // A request can be delayed while a newer quote is processed by another terminal.
  // Keep contact separate and discard the out-of-order position and control payload.
  if (reportedQuoteAt != null && previousQuoteAt != null && reportedQuoteAt < previousQuoteAt) return telemetry;
  telemetry.nativeBasket = snapshot;
  telemetry.lastPositionObservation = startedAt;
  if (snapshot.localExecutionAllowed !== null) telemetry.lastPermissionObservation = startedAt;
  if (snapshot.controlFresh === true && snapshot.remoteArmed !== null) telemetry.lastConfigObservation = startedAt;
  if (!controlOnly) telemetry.lastOutlookContact = startedAt;
  return telemetry;
}
