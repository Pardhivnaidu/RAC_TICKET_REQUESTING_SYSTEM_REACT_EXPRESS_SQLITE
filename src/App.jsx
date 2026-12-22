// RAC Railway Ticket Booking System - React frontend (Express + SQLite backend)
import 'bootstrap/dist/css/bootstrap.min.css';
import './App.css';
import './extra.css';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import NavbarLogin from './components/NavbarLogin';
import NavbarHome from './components/NavbarHome';
import FlashMessage from './components/FlashMessage';
import ProtectedRoute from './components/ProtectedRoute';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';
import Bookings from './pages/Bookings';
import Request from './pages/Request';
import SearchTrains from './pages/SearchTrains';
import TrainDetails from './pages/TrainDetails';
import Payment from './pages/Payment';
import Confirmation from './pages/Confirmation';
import SupervisorDashboard from './pages/supervisor/Dashboard';

function App() {
  const { user } = useAuth();

  return (
    <div>
      {user ? <NavbarHome user={user} /> : <NavbarLogin />}
      <FlashMessage />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />

        <Route path="/" element={<ProtectedRoute role="CUSTOMER"><Home /></ProtectedRoute>} />
        <Route path="/trains" element={<ProtectedRoute role="CUSTOMER"><SearchTrains /></ProtectedRoute>} />
        <Route path="/trains/:id" element={<ProtectedRoute role="CUSTOMER"><TrainDetails /></ProtectedRoute>} />
        <Route path="/payment/:bookingId" element={<ProtectedRoute role="CUSTOMER"><Payment /></ProtectedRoute>} />
        <Route path="/confirmation/:bookingId" element={<ProtectedRoute role="CUSTOMER"><Confirmation /></ProtectedRoute>} />
        <Route path="/bookings" element={<ProtectedRoute role="CUSTOMER"><Bookings /></ProtectedRoute>} />
        <Route path="/requests" element={<ProtectedRoute role="CUSTOMER"><Request /></ProtectedRoute>} />

        <Route
          path="/supervisor/*"
          element={<ProtectedRoute role="SUPERVISOR"><SupervisorDashboard /></ProtectedRoute>}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

export default App;
