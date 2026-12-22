import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { IoMdTrain, IoMdArrowRoundBack } from 'react-icons/io';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import StatusBadge from '../components/StatusBadge';

function seatState(seat) {
  if (!seat.booking_id) return { key: 'available', label: 'Available' };
  if (seat.booking_status === 'PAYMENT_PENDING') return { key: 'held', label: 'On Hold' };
  if (seat.booking_status === 'RAC_CONFIRMED') return { key: 'rac-confirmed', label: 'RAC Shared' };
  return { key: 'confirmed', label: 'Confirmed' };
}

function TrainDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { setFlash } = useAuth();
  const [availability, setAvailability] = useState(null);
  const [cache, setCache] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/trains/${id}/availability`);
      setAvailability(res.data.availability);
      setCache(res.headers['x-cache'] || res.data.cache || '');
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [id, setFlash]);

  useEffect(() => { load(); }, [load]);

  const handleBook = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/bookings', { trainId: Number(id) }, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      if (data.requiresPayment) {
        setFlash({ type: 'info', message: `Seat #${data.booking.seat_number} held. Complete UPI payment to confirm.` });
        navigate(`/payment/${data.booking.id}`);
      } else {
        setFlash({
          type: 'warning',
          message: `All seats are occupied. You are Waiting List #${data.booking.waiting_number}. Send an RAC request from My Bookings or RAC Requests.`,
        });
        await load();
      }
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (loading || !availability) return <LoadingSpinner />;
  const { train, seats, waiting_list, available_count, waiting_count } = availability;

  return (
    <div className="UserBodyContainer">
      <button className="btn btn-link btn-sm text-decoration-none fw-bold ps-0 mb-2" onClick={() => navigate('/trains')}>
        <IoMdArrowRoundBack className="me-1" /> Back to train search
      </button>

      <div className="rac-hero-banner mb-4">
        <div className="rac-eyebrow"><IoMdTrain /> Train & Seat Map</div>
        <div className="d-flex justify-content-between align-items-end flex-wrap gap-3">
          <div>
            <h2>{train.train_name} <span className="opacity-75">({train.train_number})</span></h2>
            <div className="route-line my-2" style={{ color: '#fff', maxWidth: 420 }}>
              <span className="route-dot" style={{ background: '#7dd3fc' }} />
              <span>{train.source}</span>
              <span className="route-dash" style={{ background: 'rgba(255,255,255,0.35)' }} />
              <span>{train.destination}</span>
              <span className="route-dot end" style={{ background: '#7dd3fc' }} />
            </div>
            <p className="small mb-0">Departure {train.departure_time} · Arrival {train.arrival_time}</p>
          </div>
          <div className="text-md-end">
            <div style={{ fontSize: '1.9rem', fontWeight: 800, lineHeight: 1 }}>₹{train.fare}</div>
            <div className="d-flex flex-wrap gap-2 justify-content-md-end mt-2">
              <span className="rac-badge confirmed">{available_count} seats available</span>
              <span className="rac-badge waitlisted">{waiting_count} waiting</span>
              <span className="rac-badge cache">Cache: {cache || 'N/A'}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="rac-card mb-4">
        <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
          <div>
            <div className="rac-eyebrow mb-0">Live Coach Layout</div>
            <h4 className="fw-bold mb-0">Seat Availability</h4>
          </div>
          <div className="seat-legend">
            <span><i className="legend-dot" style={{ background: '#a7f3d0' }} />Available</span>
            <span><i className="legend-dot" style={{ background: '#fde68a' }} />On Hold</span>
            <span><i className="legend-dot" style={{ background: '#bfdbfe' }} />Confirmed</span>
            <span><i className="legend-dot" style={{ background: '#ddd6fe' }} />RAC Shared</span>
          </div>
        </div>

        <div className="seat-grid">
          {seats.map((seat) => {
            const state = seatState(seat);
            return (
              <div className={`seat-tile ${state.key}`} key={seat.id}>
                <h6 className="fw-bold mb-1">Seat #{seat.seat_number}</h6>
                <p className="seat-berth">{seat.berth_type}</p>
                <span className={`rac-badge ${
                  state.key === 'available' ? 'confirmed' :
                  state.key === 'held' ? 'pending' :
                  state.key === 'rac-confirmed' ? 'rac' : 'info'
                }`}>{state.label}</span>
                {seat.berth_type === 'Side Lower' && (
                  <p className="rac-tag mt-2 mb-0">RAC sharing berth</p>
                )}
              </div>
            );
          })}
        </div>

        <hr className="rac-divider" />
        <div className="text-center">
          <button className="btn btn-primary btn-lg fw-bold px-5" onClick={handleBook} disabled={busy}>
            {available_count > 0 ? 'Book Confirmed Ticket' : 'Join Waiting List'}
          </button>
          <p className="text-muted small mt-2 mb-0">Seat assignments are protected by SQLite transactions.</p>
        </div>
      </div>

      {waiting_list.length > 0 && (
        <div className="rac-card">
          <div className="d-flex align-items-center gap-2 mb-3">
            <h5 className="fw-bold mb-0">Waiting List</h5>
            <span className="rac-badge waitlisted">{waiting_list.length}</span>
          </div>
          <div className="table-responsive">
            <table className="table rac-table align-middle mb-0">
              <thead><tr><th>Position</th><th>Booking Reference</th><th>Joined</th></tr></thead>
              <tbody>
                {waiting_list.map((w) => (
                  <tr key={w.id}>
                    <td><strong>#{w.waiting_number}</strong></td>
                    <td className="mono">{w.booking_reference}</td>
                    <td className="text-muted">{w.booking_time} UTC</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default TrainDetails;
