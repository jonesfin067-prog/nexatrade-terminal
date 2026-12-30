function isConfigured() {
  return Boolean(process.env.BROKER_API_URL && process.env.BROKER_API_KEY);
}

async function getAccountSnapshot(acc) {
  if (!isConfigured()) {
    return {
      id: acc.id, mode: 'REAL', connected: false,
      providerName: process.env.BROKER_PROVIDER || 'Not Connected',
      balance: 0, equity: 0, margin: 0, freeMargin: 0, marginLevel: 0, leverage: 100,
      positions: [], pending: [], history: acc.history || [], journal: acc.journal || [],
    };
  }
  return {
    id: acc.id, mode: 'REAL', connected: true,
    providerName: process.env.BROKER_PROVIDER || 'External Broker',
    balance: 0, equity: 0, margin: 0, freeMargin: 0, marginLevel: 0, leverage: 100,
    positions: [], pending: [], history: [], journal: acc.journal || [],
  };
}

async function placeOrder() {
  if (!isConfigured()) {
    return { error: 'REAL mode is not linked to an external trading platform yet. Configure brokers/realBroker.js or switch to DEMO mode.' };
  }
  return { error: 'External broker placeOrder() not yet implemented.' };
}

async function closePosition() {
  if (!isConfigured()) return { error: 'REAL mode external broker not connected.' };
  return { error: 'External broker closePosition() not yet implemented.' };
}

async function cancelPending() {
  if (!isConfigured()) return { error: 'REAL mode external broker not connected.' };
  return { error: 'External broker cancelPending() not yet implemented.' };
}

module.exports = { isConfigured, getAccountSnapshot, placeOrder, closePosition, cancelPending };
