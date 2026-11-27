import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Check, Copy, LogOut, Pencil, ShieldAlert, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { api } from "../api";
import type { Invitation, Organization as OrganizationDetail, User, WorkspaceRole } from "../types";
import { Brand } from "../components/Layout";
import ConfirmModal from "../components/ConfirmModal";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function Organization({ user, navigate, onLogout }: Props) {
  const [organization, setOrganization] = useState<OrganizationDetail>();
  const [invitation, setInvitation] = useState<Invitation>();
  const [name, setName] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    try {
      const data = await api<OrganizationDetail>("/api/organization");
      setOrganization(data);
      setName(data.name);
    } catch (reason) {
      setError((reason as Error).message);
    }
  };

  useEffect(() => { void load(); }, []);

  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/organization", { method: "PATCH", body: JSON.stringify({ name }) });
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (member: User, role: WorkspaceRole) => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/organization/members/${member.id}`, { method: "PATCH", body: JSON.stringify({ role }) });
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const [removing, setRemoving] = useState<User>();
  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/organization/members/${removing.id}`, { method: "DELETE" });
      setRemoving(undefined);
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const invite = async () => {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      setInvitation(await api<Invitation>("/api/organization/invitations", { method: "POST" }));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const destroy = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/organization", { method: "DELETE", body: JSON.stringify({ confirmation }) });
      window.location.assign("/");
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  const link = invitation ? `${window.location.origin}/invite?token=${encodeURIComponent(invitation.token)}` : "";
  const copy = async () => {
    setError("");
    setCopied(false);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError("No se pudo copiar automáticamente. Selecciona y copia el enlace.");
    }
  };

  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><div className="user-menu"><span className="avatar">{user.name[0].toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.email}</small></div><button className="icon-button" title="Cerrar sesión" onClick={onLogout}><LogOut size={17} /></button></div></header>
    <main className="projects-content organization-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">ORGANIZACIÓN</span><h1>{organization?.name || "Organización"}</h1><p>Gestiona el workspace, sus personas y sus permisos.</p></div></div>
      {error && <div className="error-message">{error}</div>}
      <div className="organization-grid">
        {organization?.role === "admin" && <section className="organization-card">
          <div className="organization-card-heading"><Pencil size={18} /><h2>General</h2></div>
          <p>Edita el nombre visible para todos los miembros del workspace.</p>
          <form onSubmit={(event) => void saveName(event)}>
            <label className="organization-field">Nombre del workspace<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} /></label>
            <button className="primary" disabled={busy || !name.trim() || name.trim() === organization.name}>Guardar cambios</button>
          </form>
        </section>}
        {organization?.role === "admin" && <section className="organization-card">
          <div className="organization-card-heading"><UserPlus size={18} /><h2>Invitar personas</h2></div>
          <p>Genera un enlace de un solo uso. Caducará en 7 días y la persona entrará como miembro.</p>
          <button className="primary" onClick={() => void invite()} disabled={busy}><UserPlus size={17} />{busy ? "Procesando…" : "Generar invitación"}</button>
          {invitation && <div className="invitation-result"><label htmlFor="invitation-link">Enlace de invitación</label><div><input id="invitation-link" value={link} readOnly onFocus={(event) => event.target.select()} /><button className="secondary" onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Copiado" : "Copiar"}</button></div><small>Válido hasta {new Date(invitation.expires_at).toLocaleString("es")}</small></div>}
        </section>}
        <section className="organization-card organization-wide">
          <div className="organization-card-heading"><Users size={18} /><h2>Miembros</h2><span>{organization?.members.length || 0}</span></div>
          <p>Todos ven los proyectos y pueden etiquetar. Solo los admins gestionan la organización y la creación o eliminación de proyectos.</p>
          <div className="member-list">{organization?.members.map((member) => <div className="member-option" key={member.id}><span className="avatar">{member.name[0].toUpperCase()}</span><span><strong>{member.name}{member.id === user.id ? " (tú)" : ""}</strong><small>{member.email}</small></span>{organization.role === "admin" ? <select className="member-role" aria-label={`Rol de ${member.name}`} value={member.role} disabled={busy} onChange={(event) => void changeRole(member, event.target.value as WorkspaceRole)}><option value="admin">Admin</option><option value="member">Miembro</option></select> : <b>{member.role === "admin" ? "Admin" : "Miembro"}</b>}{organization.role === "admin" && member.id === user.id && <span className="member-action-spacer" aria-hidden="true" />}{organization.role === "admin" && member.id !== user.id && <button className="icon-button" title={`Eliminar a ${member.name}`} disabled={busy} onClick={() => setRemoving(member)}><UserMinus size={16} /></button>}</div>)}</div>
        </section>
        {organization?.role === "admin" && <section className="organization-card organization-wide danger-zone">
          <div className="organization-card-heading"><ShieldAlert size={18} /><h2>Danger zone</h2></div>
          <p>Eliminar este workspace borra permanentemente sus proyectos, jobs, anotaciones, versiones e imágenes. Las cuentas de sus miembros se conservan.</p>
          <button className="danger-button" onClick={() => { setDeleteOpen(true); setConfirmation(""); setError(""); }}><Trash2 size={16} /> Eliminar organización</button>
        </section>}
      </div>
    </main>
    {removing && <ConfirmModal title={`Eliminar a ${removing.name}`} message="Perderá acceso a sus proyectos del workspace." busy={busy} onConfirm={() => void remove()} onClose={() => setRemoving(undefined)} />}
    {deleteOpen && organization && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setDeleteOpen(false); }}><form className="modal delete-organization-modal" role="dialog" aria-modal="true" aria-labelledby="delete-organization-title" onSubmit={(event) => void destroy(event)}><div className="danger-icon"><ShieldAlert size={22} /></div><span className="eyebrow">ACCIÓN IRREVERSIBLE</span><h2 id="delete-organization-title">Eliminar {organization.name}</h2><p>Se borrarán todos los datos y archivos del workspace. Escribe <strong>ELIMINAR</strong> para confirmar.</p><label>Confirmación<input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="ELIMINAR" autoComplete="off" disabled={busy} /></label>{error && <div className="error-message">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={() => setDeleteOpen(false)} disabled={busy}>Cancelar</button><button className="danger-button" disabled={busy || confirmation !== "ELIMINAR"}>{busy ? "Eliminando…" : "Eliminar definitivamente"}</button></div></form></div>}
  </div>;
}
