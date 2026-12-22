import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IoMdRefresh } from 'react-icons/io';
import { MdSettings, MdPeople, MdEventSeat, MdPayment } from 'react-icons/md';
import api, { getErrorMessage } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import LoadingSpinner from '../../components/LoadingSpinner';
import PageHeader from '../../components/PageHeader';
import StatusBadge from '../../components/StatusBadge';

const TABS = [
  { key: 'overview', label: 'Overview', icon: <MdSettings /> },
  { key: 'trains', label: 'Trains & Seats', icon: <MdEventSeat /> },
  { key: 'bookings', label: 'All Bookings', icon: <MdPeople /> },
  { key: 'waiting', label: 'Waiting Lists', icon: <MdPeople /> },
  { key: 'rac', label: 'RAC Monitoring', icon: <MdPeople /> },
  { key: 'transactions', label: 'Payments & Sagas', icon: <MdPayment /> },
];

function Table({ headers, rows, empty = 'No records found.' }) {
  if (!rows.length) {
    return <div className="empty-state py-4"><div className="small">{empty}</div></div>;
  }
  return (
    <div className="table-responsive">
      <table className="table rac-table align-middle mb-0">
        <thead><tr>{headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

export default function SupervisorDashboard() {
  const navigate = useNavigate();
  const { setFlash } = useAuth();
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [editTrain, setEditTrain] = useState(null);
  const [editSeat, setEditSeat] = useState(null);

  const load = useCallback(async (activeTab = tab) => {
    setLoading(true);
    try {
      const endpoints = {
        overview: ['/supervisor/overview'],
        trains: ['/supervisor/trains', '/supervisor/seats'],
        bookings: ['/supervisor/bookings'],
        waiting: ['/supervisor/waiting-list'],
        rac: ['/supervisor/rac'],
        transactions: ['/supervisor/payments', '/supervisor/transactions'],
      };
      const responses = await Promise.all(endpoints[activeTab].map((url) => api.get(url)));
      setData(responses.reduce((acc, res, i) => ({ ...acc, [endpoints[activeTab][i]]: res.data }), {}));
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [tab, setFlash]);

  useEffect(() => { load(tab); }, [tab, load]);

  const sweep = async () => {
    try {
      const { data: res } = await api.post('/supervisor/transactions/sweep');
      setFlash({ type: 'info', message: `Sweep complete: ${res.sweep.expiredCount} expired holds, ${res.sweep.promoted.length} promotions.` });
      await load(tab);
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    }
  };

  const recover = async (sagaId) => {
    try {
      await api.post(`/supervisor/transactions/${sagaId}/recover`);
      setFlash({ type: 'success', message: `Transaction #${sagaId} compensated/recovered.` });
      await load(tab);
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    }
  };

  const saveTrain = async () => {
    try {
      await api.put(`/supervisor/trains/${editTrain.id}`, {
        train_name: editTrain.train_name,
        source: editTrain.source,
        destination: editTrain.destination,
        departure_time: editTrain.departure_time,
        arrival_time: editTrain.arrival_time,
        fare: Number(editTrain.fare),
      });
      setFlash({ type: 'success', message: 'Train updated and cache invalidated.' });
      setEditTrain(null);
      await load('trains');
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    }
  };

  const saveSeat = async () => {
    try {
      await api.put(`/supervisor/seats/${editSeat.id}`, {
        berth_type: editSeat.berth_type,
        seat_number: editSeat.seat_number,
      });
      setFlash({ type: 'success', message: 'Seat updated and cache invalidated.' });
      setEditSeat(null);
      await load('trains');
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    }
  };

  const overview = data['/supervisor/overview']?.counts;
  const trains = data['/supervisor/trains']?.trains || [];
  const seats = data['/supervisor/seats']?.seats || [];
  const bookings = data['/supervisor/bookings']?.bookings || [];
  const waitingLists = data['/supervisor/waiting-list']?.waiting_lists || [];
  const rac = data['/supervisor/rac'];
  const payments = data['/supervisor/payments']?.payments || [];
  const transactions = data['/supervisor/transactions']?.transactions || [];

  return (
    <div className="UserBodyContainer">
      <PageHeader
        eyebrow="Operations Control"
        title="Supervisor Dashboard"
        subtitle="SQLite is the single source of truth; Redis caches only train search and availability."
        actions={
          <button className="btn btn-primary btn-sm" onClick={sweep}>
            <IoMdRefresh className="me-1" /> Expire Holds & Promote
          </button>
        }
      />

      <div className="rac-tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`rac-tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.icon} <span className="ms-1">{t.label}</span>
          </button>
        ))}
      </div>

      {loading ? <LoadingSpinner /> : (
        <>
          {tab === 'overview' && overview && (
            <>
              <div className="stat-grid mb-4">
                {[
                  ['Users', overview.users],
                  ['Trains', overview.trains],
                  ['Seats', overview.seats],
                  ['Active Holds', overview.active_holds],
                  ['Pending RAC Requests', overview.pending_rac_requests],
                  ['Active RAC Pairs', overview.active_rac_pairs],
                  ['Failed Compensations', overview.failed_compensations],
                  ['Redis Cache Active', data['/supervisor/overview'].redis_cache_active ? 'Yes' : 'No (SQLite fallback)'],
                ].map(([label, value]) => (
                  <div className="stat-card" key={label}>
                    <div className="stat-label">{label}</div>
                    <div className={`stat-value ${typeof value === 'number' && value > 0 ? 'text-primary' : ''}`}>{value}</div>
                  </div>
                ))}
              </div>
              <div className="row g-3">
                <div className="col-lg-6">
                  <div className="rac-card h-100">
                    <h5 className="fw-bold mb-3">Bookings by Status</h5>
                    <Table
                      headers={['Status', 'Count']}
                      rows={overview.bookings_by_status.map((r) => (
                        <tr key={r.booking_status}>
                          <td><StatusBadge status={r.booking_status} /></td>
                          <td><strong>{r.c}</strong></td>
                        </tr>
                      ))}
                    />
                  </div>
                </div>
                <div className="col-lg-6">
                  <div className="rac-card h-100">
                    <h5 className="fw-bold mb-3">Sagas by Status</h5>
                    <Table
                      headers={['Transaction Status', 'Count']}
                      rows={overview.sagas_by_status.map((r) => (
                        <tr key={r.transaction_status}>
                          <td><StatusBadge status={r.transaction_status} /></td>
                          <td><strong>{r.c}</strong></td>
                        </tr>
                      ))}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'trains' && (
            <>
              <div className="rac-card mb-4">
                <h4 className="fw-bold mb-3">Trains</h4>
                <Table
                  headers={['No.', 'Name', 'Route', 'Times', 'Seats Free', 'Waiting', 'Fare', 'Action']}
                  rows={trains.map((t) => (
                    <tr key={t.id}>
                      <td className="mono">{t.train_number}</td>
                      <td className="fw-semibold">{t.train_name}</td>
                      <td>{t.source} → {t.destination}</td>
                      <td className="text-muted">{t.departure_time} - {t.arrival_time}</td>
                      <td><span className={`rac-badge ${t.available_count > 0 ? 'confirmed' : 'waitlisted'}`}>{t.available_count}/{t.total_seats}</span></td>
                      <td>{t.waiting_count}</td>
                      <td className="fw-bold text-primary">₹{t.fare}</td>
                      <td><button className="btn btn-sm btn-outline-primary" onClick={() => setEditTrain({ ...t })}>Edit</button></td>
                    </tr>
                  ))}
                />

                {editTrain && (
                  <div className="border rounded-4 p-3 mt-3 bg-light">
                    <h6 className="fw-bold mb-3">Edit Train #{editTrain.id}</h6>
                    <div className="row g-2">
                      {['train_name', 'source', 'destination', 'departure_time', 'arrival_time', 'fare'].map((field) => (
                        <div className="col-md-4" key={field}>
                          <label className="form-label small">{field.replace('_', ' ')}</label>
                          <input
                            className="form-control form-control-sm"
                            value={editTrain[field]}
                            onChange={(e) => setEditTrain({ ...editTrain, [field]: e.target.value })}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="mt-3 d-flex gap-2">
                      <button className="btn btn-primary btn-sm" onClick={saveTrain}>Save changes</button>
                      <button className="btn btn-outline-secondary btn-sm" onClick={() => setEditTrain(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rac-card">
                <h4 className="fw-bold mb-3">Seats</h4>
                <Table
                  headers={['ID', 'Train ID', 'Seat #', 'Berth Type', 'Action']}
                  rows={seats.map((s) => (
                    <tr key={s.id}>
                      <td>{s.id}</td>
                      <td>{s.train_id}</td>
                      <td className="fw-semibold">#{s.seat_number}</td>
                      <td>{s.berth_type}</td>
                      <td><button className="btn btn-sm btn-outline-primary" onClick={() => setEditSeat({ ...s })}>Edit</button></td>
                    </tr>
                  ))}
                />
                {editSeat && (
                  <div className="border rounded-4 p-3 mt-3 bg-light">
                    <h6 className="fw-bold mb-3">Edit Seat #{editSeat.id}</h6>
                    <div className="row g-2">
                      <div className="col-md-4">
                        <label className="form-label small">Seat number</label>
                        <input className="form-control form-control-sm" value={editSeat.seat_number}
                          onChange={(e) => setEditSeat({ ...editSeat, seat_number: e.target.value })} />
                      </div>
                      <div className="col-md-4">
                        <label className="form-label small">Berth type</label>
                        <select className="form-select form-select-sm" value={editSeat.berth_type}
                          onChange={(e) => setEditSeat({ ...editSeat, berth_type: e.target.value })}>
                          {['Lower', 'Middle', 'Upper', 'Side Lower', 'Side Upper', 'Back Lower'].map((b) => (
                            <option key={b}>{b}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="mt-3 d-flex gap-2">
                      <button className="btn btn-primary btn-sm" onClick={saveSeat}>Save changes</button>
                      <button className="btn btn-outline-secondary btn-sm" onClick={() => setEditSeat(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'bookings' && (
            <div className="rac-card">
              <div className="d-flex justify-content-between align-items-center mb-3">
                <h4 className="fw-bold mb-0">All Bookings</h4>
                <span className="rac-badge info">{bookings.length} total</span>
              </div>
              <Table
                headers={['ID', 'Reference', 'User', 'Train', 'Seat', 'Status', 'Waiting #', 'Time']}
                rows={bookings.map((b) => (
                  <tr key={b.id}>
                    <td>{b.id}</td>
                    <td className="mono">{b.booking_reference}</td>
                    <td>{b.user_name}<br /><small className="text-muted">{b.user_email}</small></td>
                    <td className="mono">{b.train_number}</td>
                    <td>{b.seat_number ? `#${b.seat_number} (${b.berth_type})` : '—'}</td>
                    <td><StatusBadge status={b.booking_status} /></td>
                    <td>{b.waiting_number ?? '—'}</td>
                    <td className="text-muted small">{b.booking_time}</td>
                  </tr>
                ))}
              />
            </div>
          )}

          {tab === 'waiting' && waitingLists.map((list) => (
            <div className="rac-card mb-3" key={list.train_id}>
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
                <h5 className="fw-bold mb-0">{list.train_name} <span className="text-muted fw-normal">({list.train_number})</span></h5>
                <span className="rac-badge pending">Monotonic counter: {list.waiting_counter}</span>
              </div>
              <Table
                headers={['Position', 'Waiting #', 'Reference', 'Passenger', 'Joined']}
                rows={list.waiting_list.map((w) => (
                  <tr key={w.id}>
                    <td>{w.position}</td>
                    <td><strong>#{w.waiting_number}</strong></td>
                    <td className="mono">{w.booking_reference}</td>
                    <td>{w.user_name} <small className="text-muted">({w.user_email})</small></td>
                    <td className="text-muted small">{w.booking_time}</td>
                  </tr>
                ))}
                empty="No waiting-list passengers for this train."
              />
            </div>
          ))}

          {tab === 'rac' && rac && (
            <>
              <div className="rac-card mb-4">
                <h4 className="fw-bold mb-3">RAC Requests</h4>
                <Table
                  headers={['ID', 'Requester', 'Target (Side Lower)', 'Train', 'Status', 'Created']}
                  rows={rac.requests.map((r) => (
                    <tr key={r.id}>
                      <td>{r.id}</td>
                      <td>{r.requester_email}<br /><small className="text-muted mono">{r.requester_booking_reference}</small></td>
                      <td>{r.target_email}</td>
                      <td>{r.train_name}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td className="text-muted small">{r.created_at}</td>
                    </tr>
                  ))}
                />
              </div>
              <div className="rac-card">
                <h4 className="fw-bold mb-3">Active RAC Pairs</h4>
                <Table
                  headers={['Seat', 'Confirmed Passenger', 'Sharing Passenger', 'Train']}
                  rows={rac.active_pairs.map((p) => (
                    <tr key={p.id}>
                      <td>#{p.seat_number} ({p.berth_type})</td>
                      <td>{p.confirmed_email}</td>
                      <td>{p.waiting_email}</td>
                      <td>{p.train_name}</td>
                    </tr>
                  ))}
                />
              </div>
            </>
          )}

          {tab === 'transactions' && (
            <>
              <div className="rac-card mb-4">
                <h4 className="fw-bold mb-3">Payments</h4>
                <Table
                  headers={['ID', 'Booking Ref', 'User', 'Amount', 'Status', 'Transaction Ref', 'Created']}
                  rows={payments.map((p) => (
                    <tr key={p.id}>
                      <td>{p.id}</td>
                      <td className="mono">{p.booking_reference}</td>
                      <td>{p.user_email}</td>
                      <td className="fw-bold">₹{p.amount}</td>
                      <td><StatusBadge status={p.payment_status} /></td>
                      <td className="mono small">{p.transaction_reference}</td>
                      <td className="text-muted small">{p.created_at}</td>
                    </tr>
                  ))}
                />
              </div>
              <div className="rac-card">
                <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
                  <h4 className="fw-bold mb-0">Booking Sagas / Transactions</h4>
                  <small className="text-muted">Persisted in SQLite for restart recovery</small>
                </div>
                <Table
                  headers={['ID', 'Type', 'Booking Ref', 'Status', 'Current Step', 'Error', 'Events', 'Action']}
                  rows={transactions.map((t) => (
                    <tr key={t.id}>
                      <td>{t.id}</td>
                      <td>{t.saga_type}</td>
                      <td className="mono">{t.booking_reference}</td>
                      <td><StatusBadge status={t.transaction_status} /></td>
                      <td>{t.current_step}</td>
                      <td><small className="text-muted">{t.error_message || '—'}</small></td>
                      <td><small className="text-muted">{t.events.map((e) => `${e.step}:${e.status}`).join(', ')}</small></td>
                      <td>
                        {['FAILED', 'STARTED', 'IN_PROGRESS'].includes(t.transaction_status) && (
                          <button className="btn btn-sm btn-outline-warning" onClick={() => recover(t.id)}>Recover</button>
                        )}
                      </td>
                    </tr>
                  ))}
                />
              </div>
            </>
          )}
        </>
      )}

      <div className="text-center mt-4">
        <button className="btn btn-outline-secondary btn-sm" onClick={() => navigate('/')}>Home</button>
      </div>
    </div>
  );
}
