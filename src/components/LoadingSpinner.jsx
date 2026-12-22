function LoadingSpinner({ label = 'Loading...' }) {
  return (
    <div className="d-flex flex-column align-items-center justify-content-center gap-3 py-5">
      <div className="spinner-border rac-spinner" role="status" style={{ width: '2.6rem', height: '2.6rem' }}>
        <span className="visually-hidden">Loading...</span>
      </div>
      <span className="text-muted small fw-semibold">{label}</span>
    </div>
  );
}

export default LoadingSpinner;
