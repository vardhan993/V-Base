import { useCallback, useEffect, useState } from "react";
import { IconLoader2, IconShieldCheck, IconUsers } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { useAuthStore, toast } from "@/lib/store";
import { formatDateTime, formatMoney } from "@/lib/crm-api";

interface Access {
  user_id: number;
  role: string;
  team?: string | null;
  is_superuser: boolean;
  sees_all_records: boolean;
  permissions: string[];
}

interface Member {
  id: number;
  email: string;
  username: string;
  full_name?: string | null;
  role: string;
  team?: string | null;
  is_active: boolean;
  last_login_at?: string | null;
  leads_owned: number;
  open_deals: number;
  pipeline_value: number;
  open_activities: number;
}

interface AuditRow {
  id: number;
  action: string;
  entity_type: string;
  entity_id?: number | null;
  actor?: string | null;
  created_at?: string | null;
  description?: string | null;
}

const PERMISSION_LABELS: Record<string, string> = {
  view_records: "View records",
  edit_records: "Create & edit records",
  delete_records: "Delete & archive records",
  import_data: "Import data",
  export_data: "Export data",
  manage_pipeline: "Configure pipelines",
  manage_automation: "Manage automation",
  manage_users: "Manage users & roles",
  view_reports: "View reports",
  view_audit: "View audit log",
};

export function TeamPage() {
  const { user } = useAuthStore();
  const [access, setAccess] = useState<Access | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [restricted, setRestricted] = useState(false);
  const [savingId, setSavingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const accessData = await api.get<Access>("/crm/access");
      setAccess(accessData);
      if (accessData.sees_all_records) {
        const [team, log] = await Promise.all([
          api.get<{ items: Member[] }>("/team/users"),
          api.get<{ items: AuditRow[] }>("/team/audit-log", { params: { limit: 50 } }).catch(() => ({ items: [] })),
        ]);
        setMembers(team.items);
        setAudit(log.items);
      } else {
        setRestricted(true);
      }
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const change = async (member: Member, patch: Partial<Pick<Member, "role" | "is_active" | "team">>) => {
    setSavingId(member.id);
    try {
      await api.patch(`/team/users/${member.id}`, patch);
      toast("Team member updated", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSavingId(null);
    }
  };

  if (loading) {
    return <div className="flex h-56 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading access…</div>;
  }

  const isAdmin = access?.role === "admin";

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Team &amp; Permissions</h1>
        <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
          Roles are enforced by the API on every request — this page only reflects that matrix.
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><IconShieldCheck className="h-4 w-4 text-[var(--vbase-indigo)]" /> Your access</h2>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-[var(--vbase-slate500)]">Role</dt><dd className="font-medium capitalize">{access?.role}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--vbase-slate500)]">Team</dt><dd>{access?.team || "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--vbase-slate500)]">Record visibility</dt><dd>{access?.sees_all_records ? "All records" : "Own + unassigned"}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--vbase-slate500)]">Signed in as</dt><dd className="truncate">{user?.email}</dd></div>
          </dl>
          <ul className="mt-3 space-y-1 text-xs">
            {(access?.permissions || []).map((permission) => (
              <li key={permission} className="rounded bg-[var(--vbase-bg-alt)] px-2 py-1 text-[var(--vbase-slate600)]">
                {PERMISSION_LABELS[permission] || permission}
              </li>
            ))}
          </ul>
        </section>

        {restricted ? (
          <section className="vbase-card p-4 lg:col-span-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><IconUsers className="h-4 w-4" /> Team view</h2>
            <p className="mt-2 text-sm text-[var(--vbase-slate600)]">
              The team roster, role management and audit log are available to managers and administrators. Your role sees only the records assigned to you.
            </p>
          </section>
        ) : (
          <section className="vbase-card overflow-x-auto p-4 lg:col-span-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><IconUsers className="h-4 w-4" /> Team</h2>
            <table className="mt-2 w-full border-collapse text-sm vbase-table-fluid">
              <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
                <tr>
                <th className="py-1.5 font-medium">Member</th>
                <th className="py-1.5 font-medium">Role</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Team</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Leads</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Open deals</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Pipeline</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Open acts</th>
                <th className="py-1.5 font-medium">Active</th>
              </tr>
              </thead>
              <tbody className="divide-y divide-[var(--vbase-border)]">
                {members.map((member) => (
                  <tr key={member.id}>
                    <td className="py-2">
                      <p className="font-medium">{member.full_name || member.username}</p>
                      <p className="text-[11px] text-[var(--vbase-slate500)]">{member.email}</p>
                    </td>
                    <td className="py-2">
                      <select
                        value={member.role}
                        disabled={!isAdmin || savingId === member.id}
                        onChange={(e) => change(member, { role: e.target.value })}
                        aria-label={`Role for ${member.username}`}
                        className="vbase-select h-7 text-xs"
                      >
                        {["admin", "manager", "rep"].map((role) => <option key={role} value={role}>{role}</option>)}
                      </select>
                    </td>
                    <td className="hidden py-2 md:table-cell">
                      <input
                        defaultValue={member.team || ""}
                        disabled={!isAdmin}
                        onBlur={(e) => { if (e.target.value !== (member.team || "")) change(member, { team: e.target.value }); }}
                        aria-label={`Team for ${member.username}`}
                        className="vbase-input h-7 w-24 text-xs"
                      />
                    </td>
                    <td className="hidden py-2 text-right tabular-nums md:table-cell">{member.leads_owned}</td>
                    <td className="hidden py-2 text-right tabular-nums md:table-cell">{member.open_deals}</td>
                    <td className="hidden py-2 text-right tabular-nums md:table-cell">{formatMoney(member.pipeline_value)}</td>
                    <td className="hidden py-2 text-right tabular-nums md:table-cell">{member.open_activities}</td>
                    <td className="py-2">
                      <input
                        type="checkbox"
                        checked={member.is_active}
                        disabled={!isAdmin || member.id === user?.id}
                        onChange={(e) => change(member, { is_active: e.target.checked })}
                        aria-label={`Active for ${member.username}`}
                      />
                    </td>
                  </tr>
                ))}
                {!members.length && <tr><td colSpan={8} className="py-6 text-center text-xs text-[var(--vbase-slate400)]">No team members.</td></tr>}
              </tbody>
            </table>
            {!isAdmin && <p className="mt-2 text-[11px] text-[var(--vbase-slate400)]">Only administrators can change roles, teams or activation.</p>}
          </section>
        )}
      </div>

      {!restricted && (
        <section className="vbase-card overflow-x-auto p-4">
          <h2 className="text-sm font-semibold">Audit log</h2>
          <table className="mt-2 w-full border-collapse text-xs vbase-table-fluid">
            <thead className="text-left uppercase tracking-wide text-[var(--vbase-slate500)]">
              <tr>
                <th className="py-1.5 font-medium">When</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Actor</th>
                <th className="py-1.5 font-medium">Action</th>
                <th className="hidden py-1.5 font-medium md:table-cell">Entity</th>
                <th className="py-1.5 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--vbase-border)]">
              {audit.map((row) => (
                <tr key={row.id}>
                  <td className="py-1.5 whitespace-nowrap">{formatDateTime(row.created_at)}</td>
                  <td className="hidden py-1.5 md:table-cell">{row.actor || "system"}</td>
                  <td className="py-1.5">{row.action}</td>
                  <td className="hidden py-1.5 md:table-cell">{row.entity_type}{row.entity_id ? ` #${row.entity_id}` : ""}</td>
                  <td className="py-1.5 text-[var(--vbase-slate600)]">{row.description || "—"}</td>
                </tr>
              ))}
              {!audit.length && <tr><td colSpan={5} className="py-6 text-center text-[var(--vbase-slate400)]">No audit entries yet.</td></tr>}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
