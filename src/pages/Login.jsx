import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IoMdTrain, IoMdLock, IoMdMail, IoMdArrowRoundForward } from 'react-icons/io';
import { MdVerifiedUser, MdEventSeat } from 'react-icons/md';
import { useAuth } from '../context/AuthContext';
import { getErrorMessage } from '../api/client';
import LoadingSpinner from '../components/LoadingSpinner';

const DEMO_ACCOUNTS = [
  {
    role: 'CUSTOMER',
    title: 'Customer',
    email: 'customer@rac.local',
    password: 'Customer@123',
    icon: <MdEventSeat />,
  },
  {
    role: 'SUPERVISOR',
    title: 'Supervisor',
    email: 'supervisor@rac.local',
    password: 'Supervisor@123',
    icon: <MdVerifiedUser />,
  },
];

function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { login, setFlash } = useAuth();
  const navigate = useNavigate();

  const doLogin = async (loginEmail, loginPassword) => {
    setLoading(true);
    setError('');
    try {
      const user = await login(loginEmail, loginPassword);
      setFlash({ type: 'success', message: `Welcome back, ${user.name}!` });
      navigate(user.role === 'SUPERVISOR' ? '/supervisor' : '/');
    } catch (err) {
      setError(getErrorMessage(err, 'Login failed'));
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = (e) => {
    e.preventDefault();
    doLogin(email, password);
  };

  const fillDemo = (account) => {
    setEmail(account.email);
    setPassword(account.password);
    setError('');
  };

  return (
    <div className="auth-wrapper">
      <div className="auth-shell">
        <div className="auth-hero">
          <div>
            <div className="d-inline-flex align-items-center gap-2 px-3 py-2 rounded-pill mb-4"
              style={{ background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.2)', fontSize: '0.78rem', fontWeight: 700 }}>
              <IoMdTrain /> RAC RAILWAY · DEMO PORTAL
            </div>
            <h1>Book smarter.<br />Share seats fairly.</h1>
            <p>Search trains, reserve a seat, and manage waiting-list or RAC requests from one place.</p>
          </div>
        </div>

        <div className="auth-form-side">
          <div className="rac-eyebrow">Welcome back</div>
          <h2>Sign in to RAC Rail</h2>
          <p className="text-muted small mb-4">Enter your credentials or use a temporary demo account below.</p>

          {error && <div className="alert alert-danger py-2 mb-3">{error}</div>}

          {loading ? <LoadingSpinner label="Signing you in..." /> : (
            <form onSubmit={handleLogin}>
              <div className="mb-3">
                <label className="form-label">Email address</label>
                <div className="input-group">
                  <span className="input-group-text bg-light border-end-0"><IoMdMail /></span>
                  <input
                    type="email"
                    className="form-control border-start-0"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">Password</label>
                <div className="input-group">
                  <span className="input-group-text bg-light border-end-0"><IoMdLock /></span>
                  <input
                    type="password"
                    className="form-control border-start-0"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                  />
                </div>
              </div>

              <button className="btn btn-primary btn-lg w-100 d-flex align-items-center justify-content-center gap-2" type="submit">
                Sign In <IoMdArrowRoundForward />
              </button>

              <div className="text-center mt-3 small text-muted">
                New here?{' '}
                <button type="button" className="btn btn-link p-0 fw-bold" onClick={() => navigate('/register')}>
                  Create a customer account
                </button>
              </div>
            </form>
          )}

          <div className="demo-box">
            <div className="demo-box-head">
              <MdVerifiedUser /> Temporary demo credentials (dev only)
            </div>
            <div className="demo-accounts">
              {DEMO_ACCOUNTS.map((acc) => (
                <div className="demo-account" key={acc.role}>
                  <div className="demo-account-top">
                    <span className="demo-account-role d-flex align-items-center gap-1">{acc.icon} {acc.title}</span>
                    <span className={`rac-badge ${acc.role === 'SUPERVISOR' ? 'info' : 'confirmed'}`}>
                      {acc.role === 'SUPERVISOR' ? 'Admin' : 'Booker'}
                    </span>
                  </div>
                  <code>{acc.email}</code>
                  <code>{acc.password}</code>
                  <div className="d-flex gap-2 mt-2">
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary py-0 px-2 fw-bold"
                      onClick={() => fillDemo(acc)}
                      disabled={loading}
                    >
                      Fill
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary py-0 px-2 fw-bold"
                      onClick={() => doLogin(acc.email, acc.password)}
                      disabled={loading}
                    >
                      Sign in directly
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-muted mt-2 mb-0" style={{ fontSize: '0.73rem' }}>
              Demo accounts are seeded by <code>npm run seed</code> in development mode only.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Login;
