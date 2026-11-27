import { useEffect, useState } from "react";
import { ArrowLeft, Check, Copy, LogOut, UserMinus, UserPlus, Users } from "lucide-react";
import { api } from "../api";
import type { Invitation, Organization as OrganizationDetail, User } from "../types";
import { Brand } from "../components/Layout";

interface Props { user: User; navigate: (path: string) => void; onLogout: () => void }

export default function Organization({ user, navigate, onLogout }: Props) {
  const [organization, setOrganization] = useState<OrganizationDetail>();
  const [invitation, setInvitation] = useState<Invitation>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api<OrganizationDetail>("/api/organization").then(setOrganization).catch((reason) => setError(reason.message));
  }, []);

  const remove = async (member: User) => {
    if (!window.confirm(`¿Eliminar a ${member.name} del workspace? Perderá acceso a sus proyectos.`)) return;
    setError("");
    try {
      await api(`/api/organization/members/${member.id}`, { method: "DELETE" });
      setOrganization(await api<OrganizationDetail>("/api/organization"));
    } catch (reason) {
      setError((reason as Error).message);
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
      <div className="page-heading"><div><span className="eyebrow">ORGANIZACIÓN</span><h1>{organization?.name || "Organización"}</h1><p>Gestiona las personas y el acceso a este workspace.</p></div></div>
      {error && <div className="error-message">{error}</div>}
      <div className="organization-grid">
        <section className="organization-card">
          <div className="organization-card-heading"><Users size={18} /><h2>Miembros</h2><span>{organization?.members.length || 0}</span></div>
          <div className="member-list">{organization?.members.map((member) => <div className="member-option" key={member.id}><span className="avatar">{member.name[0].toUpperCase()}</span><span><strong>{member.name}</strong><small>{member.email}</small></span><b>{member.role === "admin" ? "Admin" : "Miembro"}</b>{organization.role === "admin" && member.id !== user.id && <button className="icon-button" title={`Eliminar a ${member.name}`} onClick={() => void remove(member)}><UserMinus size={16} /></button>}</div>)}</div>
        </section>
        {organization?.role === "admin" && <section className="organization-card">
          <div className="organization-card-heading"><UserPlus size={18} /><h2>Invitar personas</h2></div>
          <p>Genera un enlace de un solo uso. Caducará automáticamente en 7 días.</p>
          <button className="primary" onClick={() => void invite()} disabled={busy}><UserPlus size={17} />{busy ? "Generando…" : "Generar invitación"}</button>
          {invitation && <div className="invitation-result"><label htmlFor="invitation-link">Enlace de invitación</label><div><input id="invitation-link" value={link} readOnly onFocus={(event) => event.target.select()} /><button className="secondary" onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Copiado" : "Copiar"}</button></div><small>Válido hasta {new Date(invitation.expires_at).toLocaleString("es")}</small></div>}
        </section>}
      </div>
    </main>
  </div>;
}
