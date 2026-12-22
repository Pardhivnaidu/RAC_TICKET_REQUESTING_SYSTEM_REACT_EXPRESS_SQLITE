const STATUS_MAP = {
  CONFIRMED: ['confirmed', 'Confirmed'],
  RAC_CONFIRMED: ['rac', 'RAC Confirmed'],
  WAITLISTED: ['waitlisted', 'Waitlisted'],
  PAYMENT_PENDING: ['pending', 'Payment Pending'],
  PAYMENT_FAILED: ['waitlisted', 'Payment Failed'],
  CANCELLED: ['neutral', 'Cancelled'],
  PENDING: ['pending', 'Pending'],
  ACCEPTED: ['confirmed', 'Accepted'],
  REJECTED: ['waitlisted', 'Rejected'],
  INVALIDATED: ['neutral', 'Invalidated'],
  SUCCESS: ['confirmed', 'Success'],
  FAILED: ['waitlisted', 'Failed'],
  REFUNDED: ['info', 'Refunded'],
  COMPLETED: ['confirmed', 'Completed'],
  COMPENSATED: ['pending', 'Compensated'],
  STARTED: ['info', 'Started'],
  IN_PROGRESS: ['info', 'In Progress'],
};

export default function StatusBadge({ status, label }) {
  const [tone, text] = STATUS_MAP[status] || ['neutral', status || 'Unknown'];
  return <span className={`rac-badge ${tone}`}>{label || text}</span>;
}
