import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { IoMdLock, IoMdArrowRoundBack } from 'react-icons/io';
import { MdPayment } from 'react-icons/md';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import StatusBadge from '../components/StatusBadge';

function Payment() {
  const { bookingId } = useParams();
  const navigate = useNavigate();
  const { setFlash } = useAuth();
  const [booking, setBooking] = useState(null);
  const [pin, setPin] = useState('');
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/bookings/${bookingId}`)
      .then((res) => setBooking(res.data.booking))
      .catch((err) => setError(getErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [bookingId]);

  const handlePay = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/payments/upi', {
        bookingId: Number(bookingId),
        upiPin: pin,
        simulateFailure,
      });
      // PIN is discarded immediately and never stored or logged.
      setPin('');
      if (data.status === 'FAILED') {
        setError('Simulated UPI payment failed. Your seat hold was released and the booking was marked PAYMENT_FAILED.');
        setFlash({ type: 'danger', message: 'Payment failed; seat hold compensated.' });
      } else {
        setFlash({ type: 'success', message: 'Payment successful! Your ticket is CONFIRMED.' });
        navigate(`/confirmation/${bookingId}`);
      }
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingSpinner label="Loading payment details..." />;

  return (
    <div className="UserBodyContainer">
      <button className="btn btn-link btn-sm text-decoration-none fw-bold ps-0 mb-2" onClick={() => navigate('/bookings')}>
        <IoMdArrowRoundBack className="me-1" /> Back to bookings
      </button>

      <div className="status-banner warning mb-4">
        <span><strong>Simulated payment:</strong> No real money is charged. Enter any 4- or 6-digit UPI PIN. Your PIN is never stored or logged.</span>
        <span className="rac-badge pending">UPI Sandbox</span>
      </div>

      {booking && (
        <div className="ticket-card">
          <div className="ticket-top">
            <div className="d-flex align-items-center gap-2">
              <MdPayment size={26} />
              <div>
                <h5 className="mb-0">UPI Payment</h5>
                <small className="opacity-75">Complete within the hold window to confirm your berth</small>
              </div>
            </div>
            <StatusBadge status={booking.booking_status} />
          </div>

          <div className="ticket-body">
            <div className="kv-list mb-4">
              <div className="kv-item">
                <div className="kv-label">Train</div>
                <div className="kv-value">{booking.train_name} ({booking.train_number})</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Route</div>
                <div className="kv-value">{booking.source} → {booking.destination}</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Held Seat</div>
                <div className="kv-value">#{booking.seat_number} ({booking.berth_type})</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Booking Reference</div>
                <div className="kv-value mono">{booking.booking_reference}</div>
              </div>
            </div>

            <div className="ticket-perforation pt-4">
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
                <span className="text-muted fw-semibold">Amount payable</span>
                <span className="train-fare">₹{booking.fare}</span>
              </div>

              {error && <div className="alert alert-danger">{error}</div>}

              <form onSubmit={handlePay}>
                <div className="form-check mb-4">
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id="simulateFailure"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                  />
                  <label className="form-check-label small text-muted" htmlFor="simulateFailure">
                    Simulate failed payment (to test Saga compensation)
                  </label>
                </div>

                <div className="mb-4" style={{ maxWidth: '320px' }}>
                  <label className="form-label"><IoMdLock className="me-1" />UPI PIN (4 or 6 digits)</label>
                  <input
                    type="password"
                    className="form-control"
                    inputMode="numeric"
                    autoComplete="off"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••"
                    required
                  />
                </div>

                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <button className="btn btn-primary btn-lg fw-bold" type="submit" disabled={busy || booking.booking_status !== 'PAYMENT_PENDING'}>
                    {busy ? 'Processing...' : `Simulate ₹${booking.fare} UPI payment`}
                  </button>
                  <button type="button" className="btn btn-link text-muted" onClick={() => navigate('/bookings')}>
                    Cancel & return to bookings
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {!booking && error && (
        <div className="rac-card empty-state">
          <div className="alert alert-danger">{error}</div>
          <button className="btn btn-primary" onClick={() => navigate('/')}>Return Home</button>
        </div>
      )}
    </div>
  );
}

export default Payment;
