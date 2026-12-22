import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { IoMdPersonAdd, IoMdTrain, IoMdLock, IoMdMail, IoMdPerson } from 'react-icons/io';
import { useAuth } from '../context/AuthContext';
import { getErrorMessage } from '../api/client';
import LoadingSpinner from '../components/LoadingSpinner';

function Register() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { register, setFlash } = useAuth();
  const navigate = useNavigate();

  const handleRegister = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await register(name, email, password);
      setFlash({ type: 'success', message: 'Registration successful! Welcome aboard.' });
      navigate('/');
    } catch (err) {
      setError(getErrorMessage(err, 'Registration failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-wrapper">
      <div className="auth-shell">
        <div className="auth-hero">
          <div>
            <div className="d-inline-flex align-items-center gap-2 px-3 py-2 rounded-pill mb-4"
              style={{ background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.2)', fontSize: '0.78rem', fontWeight: 700 }}>
              <IoMdTrain /> RAC RAIL · CUSTOMER SIGNUP
            </div>
            <h1>Your next journey<br />starts here.</h1>
            <p>Create a customer account to book confirmed berths, join waiting lists, and request RAC seat sharing.</p>
          </div>
          <div className="status-banner info" style={{ background: 'rgba(255,255,255,0.1)', borderColor: 'rgba(255,255,255,0.2)', color: '#e0f2fe' }}>
            Passwords are hashed with bcrypt and stored only in SQLite. Sessions use HTTP-only JWT cookies.
          </div>
        </div>

        <div className="auth-form-side">
          <div className="rac-eyebrow">Get started</div>
          <h2>Create account</h2>
          <p className="text-muted small mb-4">All new accounts are created with the CUSTOMER role.</p>

          {error && <div className="alert alert-danger py-2 mb-3">{error}</div>}

          {loading ? <LoadingSpinner label="Creating account..." /> : (
            <form onSubmit={handleRegister}>
              <div className="mb-3">
                <label className="form-label">Full name</label>
                <div className="input-group">
                  <span className="input-group-text bg-light border-end-0"><IoMdPerson /></span>
                  <input type="text" className="form-control border-start-0" value={name}
                    onChange={(e) => setName(e.target.value)} placeholder="Your full name" required />
                </div>
              </div>
              <div className="mb-3">
                <label className="form-label">Email address</label>
                <div className="input-group">
                  <span className="input-group-text bg-light border-end-0"><IoMdMail /></span>
                  <input type="email" className="form-control border-start-0" value={email}
                    onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
                </div>
              </div>
              <div className="mb-4">
                <label className="form-label">Password</label>
                <div className="input-group">
                  <span className="input-group-text bg-light border-end-0"><IoMdLock /></span>
                  <input type="password" className="form-control border-start-0" value={password}
                    onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" minLength={8} required />
                </div>
              </div>

              <button className="btn btn-primary btn-lg w-100 d-flex align-items-center justify-content-center gap-2" type="submit">
                <IoMdPersonAdd /> Create Customer Account
              </button>

              <div className="text-center mt-3 small text-muted">
                Already registered?{' '}
                <Link to="/login" className="fw-bold text-decoration-none">Sign in</Link>
                {' '}or try the demo accounts on the login page.
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default Register;
