"use strict";
// Which Desktop PDFs belong to the insurance form that is open right now, and
// the order their paper copies are printed in.
//
// A completed portal download binds one exact Desktop file to a visit. A
// timestamp or a policy-like name is never enough to claim another file.
//
// No Electron or fs access (the caller passes stat results), so the rules can be
// tested with plain Node (see test/client/desktopPdfWatch.test.cjs).

// Which downloaded PDF is the policy (the "BG_02_ FI<policy>.pdf" file) is the
// same rule pdfFields.js reads the policy number with; reusing it keeps the
// print order, the print rule and the field reader from disagreeing about the
// files.
import { policyPdfName, blankNumberLooksRight, policyNumberFromFilename } from "./pdfFields.js";

// The portal sometimes gives the slip the policy prefix with a six-digit blank.
export function visitPolicyPdf(filename) {
  return policyPdfName(filename) && !blankNumberLooksRight(policyNumberFromFilename(filename));
}

export function pdfSignature(stat) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.size}:${stat.mtimeMs}`;
}

// Only completed downloads registered by the issuing visit are candidates.
export function registerVisitPdf(watch, download) {
  if (!watch?.visitId || download.visitId !== watch.visitId || !download.savePath || !download.signature) return false;
  watch.downloads.set(download.savePath, download);
  return true;
}

// The moment a PDF was created, falling back to its modification time on
// filesystems that report no usable creation time (birthtime 0).
export function desktopPdfCreatedMs(stat) {
  if (!stat) return 0;
  const born = Number(stat.birthtimeMs);
  if (Number.isFinite(born) && born > 0) return born;
  return Number(stat.mtimeMs) || 0;
}

// Size + creation time of one PDF: the pair that tells "the same file" from
// "the same name, written again". A re-download keeps the name but changes one
// of them, and must be handled like a new file.
export function desktopPdfIdentity(stat) {
  return {
    size: stat && Number.isFinite(Number(stat.size)) ? Number(stat.size) : 0,
    createdMs: desktopPdfCreatedMs(stat),
  };
}

// True when this PDF has already been taken care of in this watch, i.e. the
// file at that path still has the size and creation time it had when it was
// handled. A different size or time means the name was written again.
export function desktopPdfAlreadyHandled(handled, identity) {
  if (!handled || !identity) return false;
  return handled.size === identity.size && handled.createdMs === identity.createdMs;
}

// Reject a new file even when it replaces a registered download by name.
export function desktopPdfBelongsToForm(watch, filePath, identity) {
  const download = watch?.downloads?.get(filePath);
  return Boolean(download && identity?.signature && download.visitId === watch.visitId &&
    download.signature === identity.signature);
}

// The order the paper copies of one walk-in insurance are printed in: the
// policy ("BG_02_ FI<policy>.pdf") always first, the invoice/payment slip (the
// file named after the upload id) after it. A walk-in gets both paper copies,
// and the external tool downloads the two PDFs one after the other, in no
// guaranteed order, while the print queue prints a file as soon as it is handed
// one - so the caller sorts its walk-in jobs with this before handing them
// over, and the policy is the first sheet out of the printer whichever of the
// two was downloaded first.
//
// Jobs keep their relative order within each group (only the policy is moved to
// the front), so the remaining documents of a visit are never reordered.
// `policyPdfName` is the same rule pdfFields.js uses to read the policy number,
// so the two can never disagree about which file is the policy.
//
//   desktopPdfPrintOrder([{ filename: "8a15af00.pdf" }, { filename: "BG_02_ FI1.pdf" }])
//     -> [{ filename: "BG_02_ FI1.pdf" }, { filename: "8a15af00.pdf" }]
export function desktopPdfPrintOrder(jobs) {
  const policy = [];
  const others = [];
  for (const job of jobs || []) {
    if (job && visitPolicyPdf(job.filename)) policy.push(job);
    else others.push(job);
  }
  return policy.concat(others);
}

// Whether a broker policy (an email card and a broker request) prints this
// downloaded PDF: only the invoice / payment slip (the non-policy PDF, named
// after the upload id) gets a paper copy. The policy PDF ("BG_02_ FI<policy>.pdf")
// is read for its numbers and attached to the policy, but never auto-printed. A
// walk-in is the exception: it gets BOTH paper copies, policy first (see
// desktopPdfPrintOrder above). `policyPdfName` is the same rule pdfFields.js
// uses to read the policy number, so the two can never disagree about which
// file is the policy.
//
//   desktopPdfShouldPrint("8a15af00.pdf")          -> true  (invoice)
//   desktopPdfShouldPrint("BG_02_ FI26192158.pdf") -> false (policy)
export function desktopPdfShouldPrint(filename) {
  return !visitPolicyPdf(filename);
}
