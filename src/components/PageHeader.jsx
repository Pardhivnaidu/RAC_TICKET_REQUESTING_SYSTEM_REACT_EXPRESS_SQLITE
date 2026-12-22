export default function PageHeader({ eyebrow, title, subtitle, actions }) {
  return (
    <div className="rac-page-head">
      <div>
        {eyebrow && <div className="rac-eyebrow">{eyebrow}</div>}
        <h1 className="rac-page-title">{title}</h1>
        {subtitle && <p className="rac-page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="d-flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
