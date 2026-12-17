"use strict";

// Shared stand-ins for the InsuranceServer modules the tests here load for
// real but do not exercise.
//
// The server files are run as they ship (see test/serverPath.cjs), so when one
// of them starts requiring a module a test has no fixture for, the test's
// `CTX.require` refuses it ("unexpected require"). These factories give such a
// module a harmless, honest stand-in: present for the code that loads it at
// start-up, doing nothing the test does not ask about.
//
// A test that IS about the module runs the real one instead
// (`attachmentDelivery.test.cjs`, `attachmentPreview.test.cjs`,
// `brokerBillingEmails.test.cjs`).

/**
 * `Mail/attachmentDelivery.js` — the final-document pipeline (page pictures,
 * PDF builds, compression via workers). The policy tests never attach a file,
 * so here a document simply passes straight through.
 */
function attachmentDeliveryStub() {
  return {
    HARD_LIMIT_BYTES: 12 * 1024 * 1024,
    SOFT_TARGET_BYTES: 6 * 1024 * 1024,
    PREVIEW_TIMEOUT_MS: 10000,
    COMPRESS_TIMEOUT_MS: 10000,
    PAGES_TIMEOUT_MS: 10000,
    PDF_BUILD_TIMEOUT_MS: 10000,
    CACHE_MAX_BYTES: 64 * 1024 * 1024,
    prepareFinalDocuments: async (documents) => ({
      error: null,
      documents: (Array.isArray(documents) ? documents : []).map((doc) => ({
        ...doc,
      })),
    }),
    prepareAttachmentForClient: async (data, options = {}) => ({
      ok: true,
      buffer: Buffer.from(data && data.length ? data : []),
      mimeType: options.mimeType || "application/pdf",
    }),
    prepareStoredDocumentForDownload: async (document) => document,
    prepareDocumentForClient: async (document) => document,
    prepareDocumentPictures: async (documents) =>
      (Array.isArray(documents) ? documents : []).map((doc) => ({ ...doc })),
    renderPdfPreview: async () => null,
    renderPdfPages: async () => [],
    buildPdfFromImage: async () => null,
    compressAttachment: async () => null,
    clearDocumentCache: () => {},
  };
}

/**
 * `db/brokerBillingEmails.js` — the brokers' separate BILLING addresses.
 *
 * The tests that stub it (the balance/payment routes and the notification
 * send) are not about who is billed, and their fake database has no
 * `broker_billing_emails` table: the stub answers "no billing address",
 * exactly like a database that has not run setup yet. The callers fall back
 * to the registered address on that, so those routes keep their own fixtures.
 */
function brokerBillingEmailsStub() {
  return {
    TABLE_SQL: "",
    ensureBrokerBillingEmailTable: async () => {},
    listBillingEmails: async () => [],
    billingEmailsByBroker: async () => new Map(),
    replaceBillingEmails: async (_conn, _brokerId, emails) =>
      (Array.isArray(emails) ? emails : []).map((Email) => ({ Email })),
    seedBillingEmailsIfMissing: async () => 0,
  };
}

/**
 * `db/legacy-upgrades.js` — the one-off data migrations run from the command
 * line (it loads MySQL). Only two constants of it are read by `Requests/
 * Brokers.js`; the values mirror the deployed file.
 */
function legacyUpgradesStub() {
  return {
    BROKER_TARIFF_RAISE: { 15: 0.5, 90: 1.5 },
    BROKER_TARIFF_RAISE_SETTING: "broker_tariffs_raise_2026_12_14",
  };
}

/**
 * `db/brokerRequests.js` — the broker request cards and their stored documents.
 *
 * `Requests/TierEndpoints.js` loads it for EVERY policy it creates now (to keep
 * the policy's files), so a test about creating an insurance needs it present.
 * These tests attach no files and approve no request: the document writers are
 * no-ops and nothing is denied. A test about requests itself
 * (`brokerRequestsLifecycle` etc.) runs the real module.
 */
function brokerRequestsStub() {
  return {
    MAX_MESSAGE_LENGTH: 2000,
    API_CARD_TTL_HOURS: 24,
    DURATIONS: [15, 30, 60, 90, 180, 365],
    CURRENCIES: ["EUR", "TRY"],
    normalizeDocument: (doc) =>
      doc && doc.base64
        ? { document: { ...doc }, error: null }
        : { document: null, error: "A document needs its data" },
    normalizeDocuments: (docs) => ({
      documents: Array.isArray(docs) ? docs : [],
      error: null,
    }),
    addRequestDocuments: async () => ({}),
    addRequestMessage: async () => ({}),
    approveRequestForInsurance: async () => true,
    linkRequestDocumentsToInsurance: async () => {},
    getBrokerRequest: async () => null,
    listInsuranceDocuments: async () => [],
    getInsuranceDocument: async () => null,
    approveAnnulmentCardForPolicy: async () => null,
  };
}

module.exports = {
  attachmentDeliveryStub,
  brokerBillingEmailsStub,
  brokerRequestsStub,
  legacyUpgradesStub,
};
