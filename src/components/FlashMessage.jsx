import { useAuth } from '../context/AuthContext';

const ICONS = {
  success: '✓',
  danger: '!',
  warning: '!',
  info: 'i',
};

export default function FlashMessage() {
  const { flash, setFlash } = useAuth();
  if (!flash) return null;

  const type = flash.type || 'info';
  return (
    <div className="rac-flash">
      <div className={`alert alert-${type} d-flex align-items-center gap-3 mb-0`} role="alert">
        <span
          className="d-inline-flex align-items-center justify-content-center rounded-circle fw-bold flex-shrink-0"
          style={{ width: 28, height: 28, background: 'rgba(0,0,0,0.08)' }}
        >
          {ICONS[type] || 'i'}
        </span>
        <span className="flex-grow-1">{flash.message}</span>
        <button
          type="button"
          className="btn-close"
          aria-label="Close"
          onClick={() => setFlash(null)}
        />
      </div>
    </div>
  );
}
