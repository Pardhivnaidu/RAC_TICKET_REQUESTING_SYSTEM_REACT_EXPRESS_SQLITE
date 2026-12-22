import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MdConfirmationNumber } from 'react-icons/md';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import PageHeader from '../components/PageHeader';
import StatusBadge from '../components/StatusBadge';

function Bookings() {
  const navigate = useNavigate();
  const { setFlash } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/bookings');
      setBookings(data.bookings);
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [setFlash]);

  useEffect(() => { load(); }, [load]);

  const handleCancel = async (booking) => {
    setBusyId(booking.id);
    try {
      const { data } = await api.post(`/bookings/${booking.id}/cancel`);
      setFlash({
        type: 'success',
        message: data.promoted
          ? `Booking cancelled. ${data.promoted.user_email} was promoted from the waiting list.`
          : 'Booking cancelled successfully.',
      });
      await load();
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const statusLine = (booking) => {
    switch (booking.booking_status) {
      case 'WAITLISTED':
        return `Waiting List #${booking.waiting_number}`;
      case 'CONFIRMED':
        return `Booked — Seat #${booking.seat_number} (${booking.berth_type})`;
      case 'RAC_CONFIRMED':
        return `RAC Confirmed — Sharing Seat #${booking.seat_number} (${booking.berth_type})`;
      case 'PAYMENT_PENDING':
        return `Seat #${booking.seat_number} held — payment pending`;
      default:
        return booking.booking_status.replace('_', ' ');
    }
  };

  if (loading) return <LoadingSpinner label="Loading your bookings..." />;

  return (
    <div className="UserBodyContainer">
      <PageHeader
        eyebrow="Your Tickets"
        title="My Bookings"
        subtitle="Track confirmed seats, payment holds, and waiting list positions."
        actions={
          <button className="btn btn-primary btn-sm" onClick={() => navigate('/trains')}>Book a Ticket</button>
        }
      />

      {bookings.length === 0 && (
        <div className="rac-card empty-state">
          <div className="empty-icon"><MdConfirmationNumber /></div>
          <div className="fw-bold text-dark">No bookings yet</div>
          <div className="small mt-1 mb-3">Find a train and reserve your first berth.</div>
          <button className="btn btn-primary btn-sm" onClick={() => navigate('/trains')}>Search Trains</button>
        </div>
      )}

      <div className="d-flex flex-column gap-3">
        {bookings.map((booking) => {
          const isWaiting = booking.booking_status === 'WAITLISTED';
          const isConfirmed = ['CONFIRMED', 'RAC_CONFIRMED'].includes(booking.booking_status);
          const panelClass = isWaiting ? 'CurrentStatusWaitingList' : isConfirmed ? 'CurrentStatusBookingconfirm' : '';
          return (
            <div className={`rac-card ${panelClass}`} key={booking.id}>
              <div className="d-flex justify-content-between align-items-start flex-wrap gap-2">
                <div>
                  <div className="d-flex align-items-center gap-2 mb-1">
                    <h5 className="fw-bold mb-0">{booking.train_name} <span className="text-muted fw-normal">({booking.train_number})</span></h5>
                    <StatusBadge status={booking.booking_status} />
                  </div>
                  <div className="route-line my-2" style={{ maxWidth: 360 }}>
                    <span className="route-dot" />
                    <span>{booking.source}</span>
                    <span className="route-dash" />
                    <span>{booking.destination}</span>
                    <span className="route-dot end" />
                  </div>
                  <div className="text-muted small">{booking.departure_time} - {booking.arrival_time}</div>
                </div>
                <div className="text-md-end">
                  <div className="train-fare">₹{booking.fare}</div>
                  <div className="mono text-muted small mt-1">{booking.booking_reference}</div>
                  <div className="text-muted small">{booking.booking_time} UTC</div>
                </div>
              </div>

              <hr className="rac-divider" />

              <div className="d-flex justify-content-between align-items-center flex-wrap gap-3">
                <div>
                  <div className="kv-label">Current Status</div>
                  <div className="fw-bold mt-1">{statusLine(booking)}</div>
                </div>

                <div className="d-flex gap-2 flex-wrap">
                  {booking.booking_status === 'PAYMENT_PENDING' && (
                    <button className="btn btn-primary btn-sm" onClick={() => navigate(`/payment/${booking.id}`)}>
                      Pay Now
                    </button>
                  )}
                  {booking.booking_status === 'WAITLISTED' && (
                    <button className="btn btn-outline-primary btn-sm" onClick={() => navigate('/requests')}>
                      RAC Requests
                    </button>
                  )}
                  {['CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING'].includes(booking.booking_status) && (
                    <button
                      className="btn btn-outline-danger btn-sm"
                      disabled={busyId === booking.id}
                      onClick={() => handleCancel(booking)}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default Bookings;
