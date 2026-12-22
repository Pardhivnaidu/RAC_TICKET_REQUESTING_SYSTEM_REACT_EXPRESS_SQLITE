import { NavLink } from 'react-router-dom';
import { IoMdTrain } from 'react-icons/io';

function NavbarLogin() {
  return (
    <nav className="navbar navbar-expand-lg rac-nav">
      <div className="container-fluid">
        <NavLink className="rac-brand" to="/login">
          <span className="rac-brand-mark"><IoMdTrain /></span>
          <span>RAC Rail<small>Ticket & Seat Sharing</small></span>
        </NavLink>

        <div className="d-flex gap-2 ms-auto align-items-center">
          <NavLink to="/login" className={({ isActive }) => `btn btn-sm ${isActive ? 'btn-rac-ghost' : 'btn-rac-ghost'}`}>
            Sign In
          </NavLink>
          <NavLink to="/register" className="btn btn-sm btn-light fw-bold text-primary px-3">
            Create Account
          </NavLink>
        </div>
      </div>
    </nav>
  );
}

export default NavbarLogin;
