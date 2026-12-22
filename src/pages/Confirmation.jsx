import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { GiConfirmed } from 'react-icons/gi';
import api, { getErrorMessage } from '../api/client';
import LoadingSpinner from '../components/LoadingSpinner';
import StatusBadge from '../components/StatusBadge';

function Confirmation() {
  const { bookingId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/bookings/${bookingId}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(getErrorMessage(err)));
  }, [bookingId]);

  if (error) {
    return (
      <div className="UserBodyContainer">
        <div className="rac-card">
          <div className="alert alert-danger mb-3">{error}</div>
          <button className="btn btn-primary" onClick={() => navigate('/')}>Home</button>
        </div>
      </div>
    );
  }
  if (!data) return <LoadingSpinner label="Loading your ticket..." />;

  const { booking, payments, saga } = data;
  const payment = payments.find((p) => p.payment_status === 'SUCCESS');

  return (
    <div className="UserBodyContainer">
      <div className="ticket-card">
        <div className="ticket-top">
          <div className="d-flex align-items-center gap-2">
            <GiConfirmed size={28} />
            <div>
              <h4 className="mb-0">Booking Confirmed</h4>
              <small className="opacity-75">Your e-ticket is ready</small>
            </div>
          </div>
          <StatusBadge status={booking.booking_status} />
        </div>

        <div className="ticket-body CurrentStatusBookingconfirm">
          <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-4">
            <span className="rac-eyebrow mb-0">E-Ticket</span>
            <span className="mono fw-bold text-success">{booking.booking_reference}</span>
          </div>

          <div className="route-line my-3" style={{ maxWidth: 460 }}>
            <span className="route-dot" />
            <span>{booking.source}</span>
            <span className="route-dash" />
            <span>{booking.destination}</span>
            <span className="route-dot end" />
          </div>

          <div className="kv-list">
            <div className="kv-item">
              <div className="kv-label">Train</div>
              <div className="kv-value">{booking.train_name} ({booking.train_number})</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Seat</div>
              <div className="kv-value">#{booking.seat_number} ({booking.berth_type})</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Fare Paid</div>
              <div className="kv-value text-primary">₹{booking.fare} via UPI</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Transaction Ref</div>
              <div className="kv-value mono small">{payment?.transaction_reference || '—'}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Saga Status</div>
              <div className="kv-value"><StatusBadge status={saga?.transaction_status || 'NONE'} /></div>
            </div>
          </div>

          <hr className="rac-divider ticket-perforation" />

          <div className="d-flex gap-2 flex-wrap">
            <button className="btn btn-primary" onClick={() => navigate('/bookings')}>My Bookings</button>
            <button className="btn btn-outline-secondary" onClick={() => navigate('/')}>Home</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Confirmation;
