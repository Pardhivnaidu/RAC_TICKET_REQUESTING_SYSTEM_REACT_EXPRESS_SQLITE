import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IoMdTrain, IoMdSearch } from 'react-icons/io';
import { MdConfirmationNumber } from 'react-icons/md';
import { GiConfirmed } from 'react-icons/gi';
import { GoPeople } from 'react-icons/go';
import { IoTimeOutline } from 'react-icons/io5';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import PageHeader from '../components/PageHeader';
import StatusBadge from '../components/StatusBadge';

function Home() {
  const navigate = useNavigate();
  const { user, setFlash } = useAuth();
  const [trains, setTrains] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [availability, setAvailability] = useState(null);
  const [cacheStatus, setCacheStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [trainsRes, bookingsRes] = await Promise.all([
        api.get('/trains'),
        api.get('/bookings'),
      ]);
      setTrains(trainsRes.data.trains);
      setBookings(bookingsRes.data.bookings);
      setCacheStatus(trainsRes.headers['x-cache'] || '');
      const primary = trainsRes.data.trains[0];
      if (primary) {
        const avRes = await api.get(`/trains/${primary.id}/availability`);
        setAvailability(avRes.data.availability);
      }
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [setFlash]);

  useEffect(() => { load(); }, [load]);

  const primaryTrain = trains[0];
  const activeStatuses = ['CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING'];
  const myBooking = bookings.find((b) => b.train_id === primaryTrain?.id && activeStatuses.includes(b.booking_status));
  const anyActiveBooking = bookings.find((b) => activeStatuses.includes(b.booking_status));

  const handleBooking = async () => {
    if (!primaryTrain) return;
    setBusy(true);
    try {
      const { data } = await api.post('/bookings', { trainId: primaryTrain.id }, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      if (data.requiresPayment) {
        setFlash({ type: 'info', message: 'Seat held for 60 seconds. Complete simulated UPI payment to confirm.' });
        navigate(`/payment/${data.booking.id}`);
      } else {
        setFlash({
          type: 'warning',
          message: `All seats are occupied. You joined the waiting list at position #${data.booking.waiting_number}.`,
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

  const handleSendRacRequest = async () => {
    if (!myBooking) return;
    setBusy(true);
    try {
      await api.post('/rac/requests', { bookingId: myBooking.id });
      setFlash({ type: 'success', message: 'RAC request sent to the confirmed Side Lower passenger.' });
      await load();
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (loading || !primaryTrain || !availability) return <LoadingSpinner />;

  const occupied = availability.total_seats - availability.available_count;
  const fillPercent = availability.total_seats ? Math.round((occupied / availability.total_seats) * 100) : 0;

  return (
    <div className="UserBodyContainer">
      <PageHeader
        eyebrow="Passenger Dashboard"
        title={`Good to see you, ${user?.name?.split(' ')[0] || 'Traveller'}`}
        subtitle="Check live seat availability, manage your ticket, or explore all trains."
        actions={
          <>
            <button className="btn btn-outline-primary btn-sm" onClick={() => navigate('/trains')}>
              <IoMdSearch className="me-1" /> Search Trains
            </button>
            {anyActiveBooking && (
              <button className="btn btn-primary btn-sm" onClick={() => navigate('/bookings')}>
                <MdConfirmationNumber className="me-1" /> My Bookings
              </button>
            )}
          </>
        }
      />

      <div className="rac-hero-banner">
        <div className="rac-eyebrow"><IoMdTrain /> Featured Service</div>
        <div className="d-flex justify-content-between align-items-end flex-wrap gap-3">
          <div>
            <h2>{primaryTrain.train_name} <span className="opacity-75">({primaryTrain.train_number})</span></h2>
            <p className="mb-2">{primaryTrain.source} → {primaryTrain.destination}</p>
            <div className="small opacity-75">
              Departure {primaryTrain.departure_time} · Arrival {primaryTrain.arrival_time}
            </div>
          </div>
          <div className="text-md-end">
            <div style={{ fontSize: '1.9rem', fontWeight: 800, lineHeight: 1 }}>₹{primaryTrain.fare}</div>
            <div className="opacity-75 small mt-1">per ticket</div>
            <span className="rac-badge cache mt-2">Cache: {cacheStatus || 'N/A'}</span>
          </div>
        </div>
      </div>

      <div className="stat-grid mb-4">
        <div className="stat-card">
          <div className="stat-label">Available Seats</div>
          <div className="stat-value text-success">{availability.available_count} <span className="fs-6 text-muted">/ {availability.total_seats}</span></div>
          <div className="progress-rac mt-2"><span style={{ width: `${fillPercent}%` }} /></div>
          <div className="stat-hint mt-1">{fillPercent}% of berths occupied</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Waiting List</div>
          <div className="stat-value text-danger">{availability.waiting_count}</div>
          <div className="stat-hint">Passengers in queue</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Your Status</div>
          <div className="mt-2">
            <StatusBadge status={myBooking?.booking_status || 'NONE'} label={myBooking ? myBooking.booking_status.replace('_', ' ') : 'No Booking'} />
          </div>
          <div className="stat-hint mt-2">{myBooking?.booking_reference || 'Book a ticket to get started'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Active Bookings</div>
          <div className="stat-value">{bookings.filter((b) => activeStatuses.includes(b.booking_status)).length}</div>
          <div className="stat-hint">Across all trains</div>
        </div>
      </div>

      <div className="rac-card mb-4">
        <div className="d-flex justify-content-between align-items-start flex-wrap gap-2 mb-3">
          <div>
            <div className="rac-eyebrow">Your Status</div>
            <h5 className="fw-bold mb-0">Current ticket on {primaryTrain.train_name}</h5>
          </div>
          {myBooking && <StatusBadge status={myBooking.booking_status} />}
        </div>

        {myBooking?.booking_status === 'CONFIRMED' && (
          <div className="CurrentStatusBookingconfirm d-flex justify-content-between align-items-center text-success">
            <span className="fw-medium">
              Confirmed Passenger: {myBooking.seat_number ? `Seat #${myBooking.seat_number} (${myBooking.berth_type})` : ''}
              {' · '}{myBooking.booking_reference}
            </span>
            <GiConfirmed size={24} />
          </div>
        )}
        {myBooking?.booking_status === 'RAC_CONFIRMED' && (
          <div className="CurrentStatusBookingconfirm d-flex justify-content-between align-items-center text-success">
            <span className="fw-medium">
              RAC Confirmed: sharing Seat #{myBooking.seat_number} ({myBooking.berth_type})
              {' · '}{myBooking.booking_reference}
            </span>
            <GiConfirmed size={24} />
          </div>
        )}
        {myBooking?.booking_status === 'PAYMENT_PENDING' && (
          <div className="status-banner warning">
            <span>Seat #{myBooking.seat_number} is held · complete payment to confirm your ticket.</span>
            <button className="btn btn-primary btn-sm" onClick={() => navigate(`/payment/${myBooking.id}`)}>
              Complete Payment
            </button>
          </div>
        )}
        {myBooking?.booking_status === 'WAITLISTED' && (
          <div className="CurrentStatusWaitingList text-danger">
            <h6 className="mb-0">Waiting List #{myBooking.waiting_number} · {myBooking.booking_reference}</h6>
          </div>
        )}
        {!myBooking && (
          <div className="empty-state py-4">
            <div className="empty-icon"><IoMdTrain /></div>
            <div className="fw-bold text-dark">No booking on this train yet</div>
            <div className="small mt-1">Reserve a confirmed berth or join the waiting list below.</div>
          </div>
        )}

        {!myBooking && (
          <div className="mt-4">
            <button className="btn btn-primary btn-lg w-100 fw-bold" onClick={handleBooking} disabled={busy}>
              {availability.available_count > 0 ? 'Book Confirmed Ticket' : 'Join Waiting List'}
            </button>
          </div>
        )}
      </div>

      {myBooking?.booking_status === 'WAITLISTED' && (
        <div className="rac-card mb-4">
          <div className="d-flex align-items-center gap-3 mb-3">
            <span className="rac-avatar" style={{ background: '#ede9fe', color: '#5b21b6', border: 'none' }}><GoPeople /></span>
            <div>
              <div className="rac-eyebrow mb-0">Optional</div>
              <h5 className="fw-bold mb-0">RAC Seat Sharing Request</h5>
            </div>
          </div>
          <p className="text-muted mb-1">
            Request to share the Side Lower seat with the confirmed passenger on this train.
          </p>
          <p className="small text-muted mb-3">
            Fee: ₹{primaryTrain.fare} (₹120 to IRCTC, ₹80 to confirmed passenger)
          </p>
          <button className="btn btn-primary" onClick={handleSendRacRequest} disabled={busy}>
            <GoPeople className="me-1" /> Send RAC Request
          </button>
          <p className="text-muted small mt-3 mb-0"><IoTimeOutline className="me-1" /> Track your request status on the RAC Requests page.</p>
        </div>
      )}

      {trains.length > 1 && (
        <div className="rac-card">
          <div className="d-flex justify-content-between align-items-center mb-3">
            <h5 className="fw-bold mb-0">Other Available Services</h5>
            <button className="btn btn-link btn-sm fw-bold p-0" onClick={() => navigate('/trains')}>View all →</button>
          </div>
          <div className="row g-3">
            {trains.slice(1).map((train) => (
              <div className="col-md-6" key={train.id}>
                <div className="border rounded-4 p-3 h-100 d-flex flex-column justify-content-between" style={{ background: '#f8fbff' }}>
                  <div>
                    <div className="fw-bold">{train.train_name} <span className="text-muted">({train.train_number})</span></div>
                    <div className="route-line my-2">
                      <span className="route-dot" />
                      <span>{train.source}</span>
                      <span className="route-dash" />
                      <span>{train.destination}</span>
                      <span className="route-dot end" />
                    </div>
                    <div className="text-muted small">{train.departure_time} - {train.arrival_time}</div>
                  </div>
                  <div className="d-flex justify-content-between align-items-center mt-3">
                    <strong className="text-primary">₹{train.fare}</strong>
                    <button className="btn btn-outline-primary btn-sm" onClick={() => navigate(`/trains/${train.id}`)}>View seats</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default Home;
