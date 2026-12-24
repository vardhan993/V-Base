import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Copy, Crown, LogOut, Mail, ShieldCheck, Trash2, UserPlus, UserX } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, statusTone } from "@/components/ui";
import type { Member, Role } from "@/lib/types";
import { formatDate, ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/lib/utils";

interface Invitation {
  id: string;
  email: string;
  role: Role;
  status: string;
  name?: string;
  createdAt: string;
  expiresAt: string;
}

interface AuditLog {
  id: string;
  action: string;
  target?: string;
  actorEmail?: string;
  createdAt: string;
}

const ASSIGNABLE_ROLES: Role[] = ["admin", "manager", "sales", "viewer"];

export function TeamPage() {
  const { me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [audit, setAudit] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("sales");
  const [inviteLink, setInviteLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [newOwner, setNewOwner] = useState("");
  const [tab, setTab] = useState("members");

  const isOwner = me?.role === "owner";
  const canManage = me?.role === "owner" || me?.role === "admin";
  const canAudit = canManage || me?.role === "manager";

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.get<{ members: Member[] }>("/orgs/members"),
      canManage ? api.get<{ invitations: Invitation[] }>("/orgs/invitations").catch(() => ({ invitations: [] })) : Promise.resolve({ invitations: [] }),
      canAudit ? api.get<{ logs: AuditLog[] }>("/orgs/audit").catch(() => ({ logs: [] })) : Promise.resolve({ logs: [] }),
    ])
      .then(([m, i, a]) => {
        setMembers(m.members || []);
        setInvitations(i.invitations || []);
        setAudit(a.logs || []);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the team."))
      .finally(() => setLoading(false));
  }, [canManage, canAudit]);

  useEffect(() => {
    load();
  }, [load]);

  const invite = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ inviteUrl: string }>("/orgs/invitations", { email: inviteEmail.trim(), role: inviteRole, name: inviteName.trim() });
      const url = `${window.location.origin}${res.inviteUrl}`;
      setInviteLink(url);
      await navigator.clipboard.writeText(url).catch(() => undefined);
      toast("Invitation created. The link was copied to your clipboard.", "success");
      setInviteEmail("");
      setInviteName("");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the invitation.", "error");
    } finally {
      setBusy(false);
    }
  };

  const updateMember = async (uid: string, patch: { role?: Role; status?: "active" | "suspended" }) => {
    try {
      await api.patch(`/orgs/members/${uid}`, patch);
      toast("Member updated.", "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update the member.", "error");
    }
  };

  const removeMember = async (member: Member) => {
    if (!window.confirm(`Remove ${member.name || member.email} from the workspace?`)) return;
    try {
      await api.del(`/orgs/members/${member.uid}`);
      toast("Member removed.", "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove the member.", "error");
    }
  };

  const revokeInvite = async (inviteId: string) => {
    try {
      await api.del(`/orgs/invitations/${inviteId}`);
      toast("Invitation revoked.", "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not revoke the invitation.", "error");
    }
  };

  const transfer = async () => {
    if (!newOwner) return;
    if (!window.confirm("Transfer workspace ownership? You will become an administrator.")) return;
    setBusy(true);
    try {
      await api.post("/orgs/transfer-ownership", { newOwnerId: newOwner });
      toast("Ownership transferred.", "success");
      setTransferOpen(false);
      await refreshMe();
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not transfer ownership.", "error");
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    if (!window.confirm("Leave this workspace? You will lose access until invited again.")) return;
    try {
      await api.post("/orgs/leave");
      await refreshMe();
      navigate("/app");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not leave the workspace.", "error");
    }
  };

  return (
    <div>
      <PageHeader
        title="Team"
        subtitle={`${members.filter((m) => m.status === "active").length} active of ${me?.org?.seatLimit || 0} seats on your plan`}
        actions={
          canManage ? (
            <Button onClick={() => { setInviteOpen(true); setInviteLink(""); }}>
              <UserPlus className="h-4 w-4" /> Invite member
            </Button>
          ) : null
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="members">Members</TabsTrigger>
          {canManage && <TabsTrigger value="invitations">Invitations ({invitations.filter((i) => i.status === "pending").length})</TabsTrigger>}
          {canAudit && <TabsTrigger value="audit">Audit log</TabsTrigger>}
          <TabsTrigger value="roles">Roles & permissions</TabsTrigger>
        </TabsList>

        <TabsContent value="members">
          {loading && members.length === 0 ? (
            <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Member</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Joined</th><th className="px-4 py-3 text-right">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {members.map((m) => {
                      const isSelf = m.uid === me?.user.uid;
                      const protectedMember = m.role === "owner";
                      return (
                        <tr key={m.uid}>
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-800">{m.name || "—"} {isSelf && <Badge tone="indigo">You</Badge>}</p>
                            <p className="text-xs text-slate-500">{m.email}</p>
                          </td>
                          <td className="px-4 py-3">
                            {protectedMember || !canManage ? (
                              <Badge tone={m.role === "owner" ? "green" : "slate"}>{m.role === "owner" && <Crown className="h-3 w-3" />} {ROLE_LABELS[m.role]}</Badge>
                            ) : (
                              <Select value={m.role} onChange={(e) => void updateMember(m.uid, { role: e.target.value as Role })} className="w-auto py-1.5 text-xs">
                                {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                              </Select>
                            )}
                          </td>
                          <td className="px-4 py-3"><Badge tone={statusTone(m.status)}>{m.status}</Badge></td>
                          <td className="px-4 py-3 text-slate-500">{formatDate(m.joinedAt)}</td>
                          <td className="px-4 py-3 text-right">
                            {canManage && !protectedMember && !isSelf ? (
                              <div className="inline-flex gap-1">
                                <button
                                  onClick={() => void updateMember(m.uid, { status: m.status === "active" ? "suspended" : "active" })}
                                  className="rounded-lg px-2 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-50"
                                >
                                  {m.status === "active" ? "Suspend" : "Reactivate"}
                                </button>
                                <button onClick={() => void removeMember(m)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove member">
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            ) : isSelf && !protectedMember ? (
                              <button onClick={() => void leave()} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50">
                                <LogOut className="h-3.5 w-3.5" /> Leave
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
          {isOwner && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
              <div>
                <p className="font-semibold text-slate-800">Workspace ownership</p>
                <p className="text-xs text-slate-500">Transfer ownership to another active member. You remain an administrator.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setTransferOpen(true)}><Crown className="h-4 w-4" /> Transfer ownership</Button>
            </div>
          )}
        </TabsContent>

        {canManage && (
          <TabsContent value="invitations">
            {invitations.length === 0 ? (
              <Card className="p-6 text-center text-sm text-slate-400">No invitations yet.</Card>
            ) : (
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr><th className="px-4 py-3">Email</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Expires</th><th className="px-4 py-3 text-right">Action</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {invitations.map((i) => (
                        <tr key={i.id}>
                          <td className="px-4 py-3 font-medium text-slate-800">{i.email}</td>
                          <td className="px-4 py-3"><Badge>{ROLE_LABELS[i.role]}</Badge></td>
                          <td className="px-4 py-3"><Badge tone={statusTone(i.status)}>{i.status}</Badge></td>
                          <td className="px-4 py-3 text-slate-500">{formatDate(i.expiresAt)}</td>
                          <td className="px-4 py-3 text-right">
                            {i.status === "pending" && (
                              <button onClick={() => void revokeInvite(i.id)} className="rounded-lg px-2 py-1 text-xs font-semibold text-red-600 hover:bg-red-50">Revoke</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
            <p className="mt-2 text-xs text-slate-400">V-Base does not send invitation emails automatically. Copy and share the invitation link from the invite dialog.</p>
          </TabsContent>
        )}

        {canAudit && (
          <TabsContent value="audit">
            <Card className="overflow-hidden">
              {audit.length === 0 ? (
                <p className="p-6 text-center text-sm text-slate-400">No audit entries yet.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {audit.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                      <span className="font-medium text-slate-800">{a.action}</span>
                      <span className="text-xs text-slate-500">{a.actorEmail} {a.target ? `· ${a.target}` : ""} · {formatDate(a.createdAt, true)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </TabsContent>
        )}

        <TabsContent value="roles">
          <div className="grid gap-4 sm:grid-cols-2">
            {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
              <Card key={r} className="p-5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-indigo-600" />
                  <h3 className="text-sm font-bold text-slate-900">{ROLE_LABELS[r]}</h3>
                </div>
                <p className="mt-1.5 text-sm text-slate-500">{ROLE_DESCRIPTIONS[r]}</p>
              </Card>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-400">Read-only users see the CRM and masked prospect previews but never protected contact details, and cannot unlock, export or change records.</p>
        </TabsContent>
      </Tabs>

      <Modal
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Invite a team member"
        description="They must accept with the same email address. Invitation links expire after 7 days."
        footer={
          <>
            <Button variant="outline" onClick={() => setInviteOpen(false)}>Close</Button>
            <Button loading={busy} disabled={!inviteEmail.trim()} onClick={() => void invite()}><Mail className="h-4 w-4" /> Create invitation</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Work email" required>
            <Input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="colleague@company.com" />
          </Field>
          <Field label="Name (optional)">
            <Input value={inviteName} onChange={(e) => setInviteName(e.target.value)} placeholder="Colleague name" />
          </Field>
          <Field label="Role" required>
            <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </Select>
          </Field>
          <p className="text-xs text-slate-500">{ROLE_DESCRIPTIONS[inviteRole]}</p>
          {inviteLink && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs">
              <p className="font-semibold text-emerald-900">Invitation link (copied)</p>
              <p className="mt-1 break-all font-mono text-emerald-800">{inviteLink}</p>
              <button className="mt-2 inline-flex items-center gap-1 font-semibold text-emerald-800" onClick={() => void navigator.clipboard.writeText(inviteLink)}>
                <Copy className="h-3.5 w-3.5" /> Copy again
              </button>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={transferOpen}
        onOpenChange={setTransferOpen}
        title="Transfer ownership"
        description="Choose an active member to become the new workspace owner."
        footer={
          <>
            <Button variant="outline" onClick={() => setTransferOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!newOwner} onClick={() => void transfer()}>Transfer ownership</Button>
          </>
        }
      >
        <Field label="New owner" required>
          <Select value={newOwner} onChange={(e) => setNewOwner(e.target.value)}>
            <option value="">Select a member…</option>
            {members.filter((m) => m.status === "active" && m.uid !== me?.user.uid && m.role !== "owner").map((m) => (
              <option key={m.uid} value={m.uid}>{m.name || m.email} ({ROLE_LABELS[m.role]})</option>
            ))}
          </Select>
        </Field>
      </Modal>

      <p className="hidden"><UserX className="h-4 w-4" /></p>
    </div>
  );
}
