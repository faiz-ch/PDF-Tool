/*
 * HR group rules: the groups AI grouping should use, what each contains, which topics are not
 * needed, and which certificates are checked for validity. Saved on this computer; can be edited,
 * exported and imported (to share the same rules with other HR computers).
 */

export interface GroupRule {
  id: string;
  name: string; // the exact group name (also the PDF file name)
  description: string; // what belongs in it, in plain words, for the AI
  required: boolean; // listed as missing when not found
  perDesignation?: boolean; // one group per designation: "<name> - <Designation>"
  latestOnly?: boolean; // several certificates: keep only the newest
  checkValidity?: boolean; // read the "valid until" date and warn before expiry
}

export interface GroupRules {
  version: 1;
  enabled: boolean;
  groups: GroupRule[];
  excluded: string[]; // topics that are never grouped (left out of all PDFs)
  allowOther: boolean; // the AI may create other groups for documents not in the list
  expiryWarnDays: number;
}

export const DEFAULT_RULES: GroupRules = {
  version: 1,
  enabled: true,
  allowOther: true,
  expiryWarnDays: 90,
  excluded: ['Research papers', 'Publications and published articles', 'Conference papers and abstracts'],
  groups: [
    {
      id: 'office-order',
      name: 'Office Order',
      description: 'Office orders issued by the institution (titled "Office Order"), e.g. appointment, posting, promotion or transfer orders.',
      required: true,
    },
    {
      id: 'frc',
      name: 'Faculty Registration Certificate (FRC)',
      description:
        'Faculty Registration Certificate (FRC) for teaching faculty, with a validity / "valid upto" date. Not the PMDC practitioner registration certificate and not a PMDC eligibility letter.',
      required: true,
      latestOnly: true,
      checkValidity: true,
    },
    {
      id: 'appointment',
      name: 'Appointment & Renewal',
      description: 'Appointment letters, offer letters, employment contracts with their terms and conditions, and contract renewal or extension letters.',
      required: true,
    },
    {
      id: 'pmdc',
      name: 'PMDC',
      description:
        'PMDC (Pakistan Medical & Dental Council) registration certificate / licence of the practitioner, with registration number and validity date. Not the PMDC eligibility / recognition of experience letter and not the FRC.',
      required: true,
      latestOnly: true,
      checkValidity: true,
    },
    {
      id: 'recognition',
      name: 'Recognition of Experience',
      description:
        'PMDC eligibility letters / certificates recognising teaching experience or eligibility for a faculty designation (for example Assistant Professor, Associate Professor, Professor).',
      required: true,
      perDesignation: true,
    },
    { id: 'joining', name: 'Joining Report', description: 'Joining report / joining letter submitted on joining.', required: true },
    { id: 'jd', name: 'Job Description', description: 'Job description: duties and responsibilities of the post.', required: true },
    { id: 'cv', name: 'CV', description: 'Curriculum vitae / resume / biodata.', required: true },
    {
      id: 'education',
      name: 'Educational Documents',
      description: 'Degrees, diplomas, transcripts, mark sheets, result cards and other academic certificates.',
      required: true,
    },
    { id: 'hiring', name: 'Hiring Requisition Form', description: 'Hiring / staff requisition form requesting the post.', required: true },
    { id: 'onboarding', name: 'Onboarding Kit', description: 'Onboarding kit or checklist, new employee information forms.', required: true },
    { id: 'medical', name: 'Medical Fitness Form', description: 'Medical fitness form or certificate.', required: true },
  ],
};

const KEY = 'pdf-grouper.group-rules';

export function loadRules(): GroupRules {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_RULES);
    return normaliseRules(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_RULES);
  }
}

export function saveRules(r: GroupRules) {
  try {
    localStorage.setItem(KEY, JSON.stringify(r));
  } catch {
    /* rules then last for this visit only */
  }
}

/** Checks rules read from storage or an imported file; throws with a plain message if unusable. */
export function normaliseRules(x: unknown): GroupRules {
  const o = x as Partial<GroupRules>;
  if (!o || typeof o !== 'object' || !Array.isArray(o.groups)) throw new Error('This file does not contain group rules.');
  const groups = o.groups
    .filter((g) => g && typeof g.name === 'string' && g.name.trim())
    .map((g, i) => ({
      id: String(g.id || `rule-${i}-${Date.now().toString(36)}`),
      name: String(g.name).trim().slice(0, 60),
      description: String(g.description ?? '').slice(0, 500),
      required: !!g.required,
      perDesignation: !!g.perDesignation,
      latestOnly: !!g.latestOnly,
      checkValidity: !!g.checkValidity,
    }));
  return {
    version: 1,
    enabled: o.enabled !== false,
    allowOther: o.allowOther !== false,
    expiryWarnDays: Math.max(1, Math.min(365, Math.round(Number(o.expiryWarnDays) || 90))),
    excluded: Array.isArray(o.excluded) ? o.excluded.map((e) => String(e).trim()).filter(Boolean).slice(0, 30) : [],
    groups,
  };
}

/** The rule a group name belongs to (exact name, "<name> - <designation>", or "<person> - <name>"). */
export function ruleFor(groupName: string, rules: GroupRules): GroupRule | undefined {
  const n = groupName.toLowerCase().trim();
  return rules.groups.find((r) => {
    const rn = r.name.toLowerCase();
    return n === rn || n.startsWith(rn + ' - ') || n.endsWith(' - ' + rn) || n.includes(' - ' + rn + ' - ');
  });
}

/** Required groups not present among the given group names. */
export function missingRequired(groupNames: string[], rules: GroupRules): string[] {
  if (!rules.enabled) return [];
  return rules.groups.filter((r) => r.required && !groupNames.some((n) => ruleFor(n, rules)?.id === r.id)).map((r) => r.name);
}

/* ---------- Certificate validity ---------- */

export type Validity =
  | { status: 'expired'; date: string; days: number }
  | { status: 'expiring'; date: string; days: number }
  | { status: 'valid'; date: string; days: number }
  | { status: 'unknown' };

/** Compares a "valid until" date (YYYY-MM-DD) with today. */
export function validity(validUntil: string | null | undefined, warnDays: number, today = new Date()): Validity {
  if (!validUntil || !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return { status: 'unknown' };
  const [y, m, d] = validUntil.split('-').map(Number);
  const end = Date.UTC(y, m - 1, d);
  const check = new Date(end);
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return { status: 'unknown' };
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((end - now) / 86_400_000);
  if (days < 0) return { status: 'expired', date: validUntil, days };
  if (days <= warnDays) return { status: 'expiring', date: validUntil, days };
  return { status: 'valid', date: validUntil, days };
}

export function formatDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function validityText(v: Validity): string {
  switch (v.status) {
    case 'expired':
      return `Expired on ${formatDate(v.date)} (${-v.days} day${v.days === -1 ? '' : 's'} ago)`;
    case 'expiring':
      return v.days === 0 ? `Expires today (${formatDate(v.date)})` : `Expires in ${v.days} day${v.days === 1 ? '' : 's'} (${formatDate(v.date)})`;
    case 'valid':
      return `Valid until ${formatDate(v.date)}`;
    default:
      return 'Validity date not found — please check';
  }
}
