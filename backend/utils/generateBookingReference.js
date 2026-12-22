import crypto from 'node:crypto';

export function generateBookingReference() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-6);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RAC-${stamp}-${rand}`;
}

export function generateTransactionReference() {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `UPI-${stamp}-${rand}`;
}
