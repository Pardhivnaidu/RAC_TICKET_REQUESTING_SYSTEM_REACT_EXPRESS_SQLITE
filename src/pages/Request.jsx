import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { GoPeople } from 'react-icons/go';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import RACRequestCard from '../components/RACRequestCard';
import LoadingSpinner from '../components/LoadingSpinner';
import PageHeader from '../components/PageHeader';
import StatusBadge from '../components/StatusBadge';

function Request() {
  const { setFlash } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [racRes, bookingsRes] = await Promise.all([
        api.get('/rac/requests'),
        api.get('/bookings'),
      ]);
      setData(racRes.data);
      setBookings(bookingsRes.data.bookings);
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [setFlash]);

  useEffect(() => { load(); }, [load]);

  const pendingReceived = (data?.received || []).filter((r) => r.status === 'PENDING');
  const waitingBooking = bookings.find((b) => b.booking_status === 'WAITLISTED');
  const mySentRequest = (data?.sent || []).find((r) => r.status === 'PENDING');

  const handleSendRacRequest = async () => {
    setBusy(true);
    try {
      await api.post('/rac/requests', { bookingId: waitingBooking.id });
      setFlash({ type: 'success', message: 'RAC Request sent to the confirmed Side Lower passenger.' });
      await load();
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="UserBodyContainer">
      <PageHeader
        eyebrow="Seat Sharing"
        title="RAC Requests"
        subtitle="Send, receive, and track Side Lower berth sharing requests."
        actions={
          <button className="btn btn-outline-primary btn-sm" onClick={() => navigate('/bookings')}>
            View My Bookings
          </button>
        }
      />

      {loading ? <LoadingSpinner /> : (
        <>
          <div className="rac-card mb-4">
            <div className="d-flex align-items-center gap-3 mb-3">
              <span className="rac-avatar" style={{ background: '#ede9fe', color: '#5b21b6', border: 'none' }}><GoPeople /></span>
              <div>
                <div className="rac-eyebrow mb-0">Incoming</div>
                <h5 className="fw-bold mb-0">Requests for your Side Lower berth</h5>
              </div>
            </div>

            {data?.canReceiveRequests ? (
              <>
                <div className="status-banner info mb-3">
                  You are the confirmed passenger on the <strong>Side Lower</strong> berth. Waiting-list passengers can send you seat-sharing requests here.
                </div>
                {pendingReceived.length === 0 ? (
                  <div className="empty-state py-3">
                    <div className="fw-semibold text-dark">No active RAC requests at the moment</div>
                    <div className="small mt-1">You will see incoming requests here as soon as they arrive.</div>
                  </div>
                ) : (
                  pendingReceived.map((request) => (
                    <RACRequestCard key={request.id} request={request} onActionComplete={load} />
                  ))
                )}
              </>
            ) : (
              <div className="status-banner warning">
                Only the confirmed passenger occupying the Side Lower berth can accept or reject RAC requests.
              </div>
            )}
          </div>

          {waitingBooking && (
            <div className="rac-card mb-4">
              <div className="rac-eyebrow">Outgoing</div>
              <h5 className="fw-bold mb-2">My Waiting List Request</h5>
              <p className="text-muted mb-3">
                Booking <span className="mono">{waitingBooking.booking_reference}</span> · {waitingBooking.train_name} ·
                {' '}Waiting List #{waitingBooking.waiting_number}
              </p>
              {mySentRequest ? (
                <div className="status-banner warning">
                  <div>
                    <div className="fw-bold">Request sent to {mySentRequest.target_email}</div>
                    <div className="small">Fee: ₹{waitingBooking.fare}</div>
                  </div>
                  <span className="rac-badge pending">Pending</span>
                </div>
              ) : (
                <button className="btn btn-primary" onClick={handleSendRacRequest} disabled={busy}>
                  <GoPeople className="me-1" /> Send RAC Request
                </button>
              )}
            </div>
          )}

          {data?.activePairs?.length > 0 && (
            <div className="rac-card mb-4">
              <h5 className="fw-bold mb-3">Active RAC Pairs</h5>
              <div className="table-responsive">
                <table className="table rac-table align-middle mb-0">
                  <thead><tr><th>Seat</th><th>Confirmed Passenger</th><th>Sharing Passenger</th></tr></thead>
                  <tbody>
                    {data.activePairs.map((pair) => (
                      <tr key={pair.id}>
                        <td>#{pair.seat_number} ({pair.berth_type})</td>
                        <td>{pair.confirmed_email}</td>
                        <td>{pair.waiting_email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {data?.sent?.length > 0 && (
            <div className="rac-card">
              <h5 className="fw-bold mb-3">Request History</h5>
              <div className="table-responsive">
                <table className="table rac-table align-middle mb-0">
                  <thead><tr><th>Train</th><th>Target</th><th>Status</th><th>Created</th></tr></thead>
                  <tbody>
                    {data.sent.map((r) => (
                      <tr key={r.id}>
                        <td>{r.train_name}</td>
                        <td>{r.target_email}</td>
                        <td><StatusBadge status={r.status} /></td>
                        <td className="text-muted">{r.created_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default Request;
