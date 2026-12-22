import { useState } from 'react';
import { GoPeople } from 'react-icons/go';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';

function RACRequestCard({ request, onActionComplete }) {
  const { setFlash } = useAuth();
  const [busy, setBusy] = useState(false);

  const handleRespond = async (action) => {
    setBusy(true);
    try {
      await api.post(`/rac/requests/${request.id}/respond`, { action });
      setFlash({
        type: action === 'ACCEPT' ? 'success' : 'warning',
        message: action === 'ACCEPT'
          ? 'RAC request accepted. Both passengers are now RAC_CONFIRMED on the Side Lower berth.'
          : 'RAC request rejected.',
      });
      if (onActionComplete) onActionComplete();
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rac-card hoverable mb-3">
      <div className="d-flex justify-content-between align-items-start flex-wrap gap-2">
        <div className="d-flex align-items-center gap-2">
          <span className="rac-avatar" style={{ background: '#ede9fe', color: '#5b21b6', border: 'none' }}>
            <GoPeople />
          </span>
          <div>
            <h6 className="fw-bold mb-0">{request.requester_name}</h6>
            <span className="text-muted small">{request.requester_email}</span>
          </div>
        </div>
        <span className="rac-badge pending">Awaiting your response</span>
      </div>

      <hr className="rac-divider" />

      <div className="kv-list">
        <div className="kv-item">
          <div className="kv-label">Booking</div>
          <div className="kv-value mono">{request.requester_booking_reference}</div>
        </div>
        <div className="kv-item">
          <div className="kv-label">Train</div>
          <div className="kv-value">{request.train_name} ({request.train_number})</div>
        </div>
        <div className="kv-item">
          <div className="kv-label">Shared Berth</div>
          <div className="kv-value">{request.berth_type} · Seat #{request.seat_number}</div>
        </div>
      </div>

      <div className="d-flex gap-2 mt-3">
        <button className="btn btn-success btn-sm px-4" disabled={busy} onClick={() => handleRespond('ACCEPT')}>
          Accept Request
        </button>
        <button className="btn btn-outline-danger btn-sm px-3" disabled={busy} onClick={() => handleRespond('REJECT')}>
          Reject
        </button>
      </div>
    </div>
  );
}

export default RACRequestCard;
