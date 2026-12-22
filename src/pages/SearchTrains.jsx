import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IoMdSearch, IoMdTrain } from 'react-icons/io';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../components/LoadingSpinner';
import PageHeader from '../components/PageHeader';

function SearchTrains() {
  const navigate = useNavigate();
  const { setFlash } = useAuth();
  const [filters, setFilters] = useState({ source: '', destination: '', trainNumber: '' });
  const [trains, setTrains] = useState([]);
  const [cache, setCache] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (params = filters) => {
    setLoading(true);
    try {
      const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v.trim()));
      const res = await api.get('/trains', { params: clean });
      setTrains(res.data.trains);
      setCache(res.headers['x-cache'] || res.data.cache || '');
    } catch (err) {
      setFlash({ type: 'danger', message: getErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [filters, setFlash]);

  useEffect(() => { load({ source: '', destination: '', trainNumber: '' }); }, []);

  const handleSubmit = (e) => {
    e.preventDefault();
    load(filters);
  };

  const handleReset = () => {
    const empty = { source: '', destination: '', trainNumber: '' };
    setFilters(empty);
    load(empty);
  };

  return (
    <div className="UserBodyContainer">
      <PageHeader
        eyebrow="Find a Train"
        title="Search Trains"
        subtitle="Filter by source, destination, or train number. Availability is verified against SQLite before booking."
      />

      <div className="rac-card mb-4">
        <form className="row g-3 align-items-end" onSubmit={handleSubmit}>
          <div className="col-md-4">
            <label className="form-label">From</label>
            <input
              className="form-control"
              placeholder="e.g. Chennai"
              value={filters.source}
              onChange={(e) => setFilters({ ...filters, source: e.target.value })}
            />
          </div>
          <div className="col-md-4">
            <label className="form-label">To</label>
            <input
              className="form-control"
              placeholder="e.g. Bengaluru"
              value={filters.destination}
              onChange={(e) => setFilters({ ...filters, destination: e.target.value })}
            />
          </div>
          <div className="col-md-2">
            <label className="form-label">Train No.</label>
            <input
              className="form-control"
              placeholder="12345"
              value={filters.trainNumber}
              onChange={(e) => setFilters({ ...filters, trainNumber: e.target.value })}
            />
          </div>
          <div className="col-md-2 d-flex gap-2">
            <button className="btn btn-primary flex-grow-1" type="submit"><IoMdSearch className="me-1" /> Search</button>
            <button className="btn btn-outline-secondary" type="button" onClick={handleReset} title="Reset filters">↺</button>
          </div>
        </form>
        <div className="d-flex align-items-center gap-2 mt-3 small text-muted">
          <span>Redis cache status:</span>
          <span className="rac-badge cache">{cache || 'N/A'}</span>
          <span className="d-none d-sm-inline">· live seat truth always checked in SQLite</span>
        </div>
      </div>

      {loading ? <LoadingSpinner label="Finding trains..." /> : (
        <>
          {trains.length === 0 && (
            <div className="rac-card empty-state">
              <div className="empty-icon"><IoMdTrain /></div>
              <div className="fw-bold text-dark">No trains match your search</div>
              <div className="small mt-1">Try clearing a filter or searching another route.</div>
            </div>
          )}
          <div className="d-flex flex-column gap-3">
            {trains.map((train) => (
              <div className="rac-card train-card hoverable" key={train.id}>
                <div className="d-flex justify-content-between align-items-start flex-wrap gap-3">
                  <div className="flex-grow-1">
                    <div className="d-flex align-items-center gap-2 mb-2">
                      <span className="rac-avatar" style={{ background: '#eff6ff', color: '#1d4ed8', border: 'none', width: 34, height: 34 }}><IoMdTrain /></span>
                      <h5 className="fw-bold mb-0">{train.train_name} <span className="text-muted fw-normal">({train.train_number})</span></h5>
                    </div>
                    <div className="route-line my-2">
                      <span className="route-dot" />
                      <span>{train.source}</span>
                      <span className="route-dash" />
                      <span>{train.destination}</span>
                      <span className="route-dot end" />
                    </div>
                    <div className="train-meta">
                      <span>Departure {train.departure_time}</span>
                      <span>Arrival {train.arrival_time}</span>
                    </div>
                  </div>
                  <div className="text-md-end">
                    <div className="train-fare">₹{train.fare}</div>
                    <div className="text-muted small mb-2">per ticket</div>
                    <div className="d-flex flex-wrap gap-2 justify-content-md-end">
                      <span className={`rac-badge ${train.available_count > 0 ? 'confirmed' : 'waitlisted'}`}>
                        {train.available_count} / {train.total_seats} seats free
                      </span>
                      <span className="rac-badge pending">{train.waiting_count} waiting</span>
                    </div>
                  </div>
                </div>
                <hr className="rac-divider" />
                <button className="btn btn-outline-primary btn-sm" onClick={() => navigate(`/trains/${train.id}`)}>
                  View Seats & Book →
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default SearchTrains;
