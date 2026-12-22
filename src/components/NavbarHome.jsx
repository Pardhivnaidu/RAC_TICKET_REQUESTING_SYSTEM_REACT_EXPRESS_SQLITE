import { NavLink, useNavigate } from 'react-router-dom';
import { IoMdTrain, IoIosLogOut } from 'react-icons/io';
import { useAuth } from '../context/AuthContext';

function NavbarHome({ user }) {
  const { logout, setFlash } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    setFlash({ type: 'success', message: 'Logged out successfully.' });
    navigate('/login');
  };

  const isSupervisor = user?.role === 'SUPERVISOR';
  const links = isSupervisor
    ? [{ to: '/supervisor', label: 'Control Center' }]
    : [
        { to: '/', label: 'Dashboard', end: true },
        { to: '/trains', label: 'Search Trains' },
        { to: '/bookings', label: 'My Bookings' },
        { to: '/requests', label: 'RAC Requests' },
      ];

  const initials = String(user?.name || 'U')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <nav className="navbar navbar-expand-lg rac-nav">
      <div className="container-fluid">
        <NavLink className="rac-brand" to={isSupervisor ? '/supervisor' : '/'}>
          <span className="rac-brand-mark"><IoMdTrain /></span>
          <span>RAC Rail<small>{isSupervisor ? 'Supervisor Console' : 'Ticket & Seat Sharing'}</small></span>
        </NavLink>

        <button
          className="navbar-toggler"
          type="button"
          data-bs-toggle="collapse"
          data-bs-target="#racNavMain"
          aria-controls="racNavMain"
          aria-expanded="false"
          aria-label="Toggle navigation"
        >
          <span className="navbar-toggler-icon" />
        </button>

        <div className="collapse navbar-collapse" id="racNavMain">
          <div className="navbar-nav mx-auto">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.end}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                {link.label}
              </NavLink>
            ))}
          </div>

          <div className="d-flex align-items-center gap-3 ms-lg-auto mt-2 mt-lg-0">
            <div className="d-flex align-items-center gap-2 text-white">
              <span className="rac-avatar">{initials}</span>
              <div className="d-none d-sm-block lh-sm">
                <div className="fw-bold small">{user?.name}</div>
                <span className="rac-role-pill">{user?.role}</span>
              </div>
            </div>
            <button className="btn btn-rac-ghost btn-sm" onClick={handleLogout}>
              <IoIosLogOut className="me-1" /> Logout
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
}

export default NavbarHome;
