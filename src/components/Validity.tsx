import { validity, validityText, type Validity } from '../lib/ai/rules';
import type { CertInfo } from '../lib/types';

const CLS: Record<Validity['status'], string> = {
  expired: 'bg-red-600 text-white',
  expiring: 'bg-amber-500 text-white',
  valid: 'bg-emerald-600 text-white',
  unknown: 'bg-slate-400 text-white',
};

/** Short validity mark for a certificate group: Expired / 42 days / Valid / Date? */
export function ValidityBadge({ cert, warnDays }: { cert: CertInfo; warnDays: number }) {
  const v = validity(cert.validUntil, warnDays);
  const short = v.status === 'expired' ? 'Expired' : v.status === 'expiring' ? `${v.days} d left` : v.status === 'valid' ? 'Valid' : 'Date?';
  return (
    <span className={`shrink-0 rounded px-1 text-[10px] font-bold ${CLS[v.status]}`} title={validityText(v)} data-testid="validity-badge">
      {short}
    </span>
  );
}

export function validityClass(v: Validity) {
  return CLS[v.status];
}
