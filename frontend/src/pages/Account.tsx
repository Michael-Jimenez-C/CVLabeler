import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Building2, Check, KeyRound, KeySquare, Plus, ShieldAlert, Trash2, UserRound, Users } from "lucide-react";
import { api } from "../api";
import type { User, Workspace } from "../types";
import { AccountMenu, Brand } from "../components/Layout";
import ApiKeys from "../components/ApiKeys";

export type AccountSection = "profile" | "password" | "workspaces" | "api-keys" | "danger";
interface Props { section: AccountSection; user: User; navigate: (path: string) => void; onLogout: () => void }

export default function Account({ section, user, navigate, onLogout }: Props) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [newWorkspace, setNewWorkspace] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Workspace[]>("/api/workspaces").then(setWorkspaces).catch((reason) => setError(reason.message));
  }, []);

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };

  const saveProfile = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      await api("/api/account", { method: "PATCH", body: JSON.stringify({ name, email }) });
      window.location.reload();
    });
  };

  const savePassword = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      await api("/api/account/password", { method: "PATCH", body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) });
      window.location.assign("/");
    });
  };

  const switchWorkspace = async (workspaceId: string) => {
    if (workspaceId !== user.workspace_id) {
      await api("/api/workspaces/switch", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId }) });
    }
  };

  const createWorkspace = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      await api("/api/workspaces", { method: "POST", body: JSON.stringify({ name: newWorkspace }) });
      window.location.assign("/account");
    });
  };

  const destroy = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      await api("/api/account", { method: "DELETE", body: JSON.stringify({ confirmation }) });
      window.location.assign("/");
    });
  };

  const selectSection = (next: AccountSection) => {
    navigate(next === "profile" ? "/account" : `/account/${next}`);
    setError("");
  };

  return <div className="projects-page">
    <header className="projects-topbar"><Brand /><AccountMenu user={user} navigate={navigate} onLogout={onLogout} /></header>
    <main className="projects-content organization-content">
      <button className="back-link resources-back" onClick={() => navigate("/")}><ArrowLeft size={16} /> Volver a proyectos</button>
      <div className="page-heading"><div><span className="eyebrow">CONFIGURACIÓN PERSONAL</span><h1>Mi cuenta</h1><p>Gestiona tu identidad, tus workspaces y el acceso a tu cuenta.</p></div></div>
      <div className="account-layout">
        <nav className="account-nav" aria-label="Configuración de cuenta">
          <button className={section === "profile" ? "active" : ""} onClick={() => selectSection("profile")}><UserRound size={17} /> Perfil</button>
          <button className={section === "password" ? "active" : ""} onClick={() => selectSection("password")}><KeyRound size={17} /> Contraseña</button>
          <button className={section === "workspaces" ? "active" : ""} onClick={() => selectSection("workspaces")}><Building2 size={17} /> Workspaces <span>{workspaces.length}</span></button>
          <button className={section === "api-keys" ? "active" : ""} onClick={() => selectSection("api-keys")}><KeySquare size={17} /> API keys</button>
          <button className={section === "danger" ? "active danger" : "danger"} onClick={() => selectSection("danger")}><ShieldAlert size={17} /> Danger zone</button>
        </nav>
        <div>
          {error && !deleteOpen && <div className="error-message account-error">{error}</div>}
          {section === "profile" && <section className="organization-card">
            <div className="organization-card-heading"><UserRound size={18} /><h2>Perfil</h2></div>
            <p>Actualiza el nombre y el correo que usas para ingresar.</p>
            <form onSubmit={saveProfile}>
              <label className="organization-field">Nombre<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} autoComplete="name" /></label>
              <label className="organization-field">Correo electrónico<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={100} autoComplete="email" /></label>
              <button className="primary" disabled={busy || !name.trim() || !email.trim() || (name === user.name && email === user.email)}>Guardar cambios</button>
            </form>
          </section>}
          {section === "password" && <section className="organization-card">
            <div className="organization-card-heading"><KeyRound size={18} /><h2>Cambiar contraseña</h2></div>
            <p>Confirma tu contraseña actual. Al guardar deberás iniciar sesión de nuevo.</p>
            <form onSubmit={savePassword}>
              <label className="organization-field">Contraseña actual<input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required maxLength={128} autoComplete="current-password" /></label>
              <label className="organization-field">Nueva contraseña<input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required minLength={8} maxLength={128} autoComplete="new-password" /></label>
              <button className="primary" disabled={busy || !currentPassword || newPassword.length < 8}>Actualizar contraseña</button>
            </form>
          </section>}
          {section === "workspaces" && <section className="organization-card">
            <div className="organization-card-heading"><Building2 size={18} /><h2>Mis workspaces</h2><span>{workspaces.length}</span></div>
            <p>Cambia el workspace activo o abre sus ajustes para gestionar miembros, invitaciones y permisos.</p>
            <div className="account-workspace-list">{workspaces.map((workspace) => <div className="account-workspace" key={workspace.id}>
              <span className="avatar">{workspace.name[0].toUpperCase()}</span>
              <span className="account-workspace-name"><strong>{workspace.name}</strong><small>{workspace.role === "admin" ? "Admin" : "Miembro"}{workspace.id === user.workspace_id ? " · Activo" : ""}</small></span>
              <button className="secondary" disabled={busy || workspace.id === user.workspace_id} onClick={() => void perform(async () => { await switchWorkspace(workspace.id); window.location.assign("/account"); })}>{workspace.id === user.workspace_id ? <><Check size={15} /> Activo</> : "Cambiar"}</button>
              <button className="secondary" disabled={busy} onClick={() => void perform(async () => { await switchWorkspace(workspace.id); navigate("/organization"); })}><Users size={15} /> Administrar</button>
            </div>)}</div>
            <form className="workspace-bootstrap account-workspace-create" onSubmit={createWorkspace}>
              <input value={newWorkspace} onChange={(event) => setNewWorkspace(event.target.value)} placeholder="Nombre del nuevo workspace" maxLength={100} required />
              <button className="primary" disabled={busy || !newWorkspace.trim()}><Plus size={16} /> Crear workspace</button>
            </form>
          </section>}
          {section === "api-keys" && <ApiKeys workspaces={workspaces} activeWorkspaceId={user.workspace_id} />}
          {section === "danger" && <section className="organization-card danger-zone">
            <div className="organization-card-heading"><ShieldAlert size={18} /><h2>Danger zone</h2></div>
            <p>Elimina tu acceso y anonimiza tu cuenta. Se borrarán permanentemente los workspaces donde seas la única persona, incluidos sus proyectos y archivos. En los workspaces compartidos tus jobs quedarán sin asignar; si eres la única admin, primero debes transferir ese rol.</p>
            <button className="danger-button" onClick={() => { setDeleteOpen(true); setConfirmation(""); setError(""); }}><Trash2 size={16} /> Eliminar mi cuenta</button>
          </section>}
        </div>
      </div>
    </main>
    {deleteOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setDeleteOpen(false); }}><form className="modal delete-organization-modal" role="dialog" aria-modal="true" aria-labelledby="delete-account-title" onSubmit={destroy}>
      <div className="danger-icon"><ShieldAlert size={22} /></div><span className="eyebrow">ACCIÓN IRREVERSIBLE</span><h2 id="delete-account-title">Eliminar mi cuenta</h2>
      <p>Perderás el acceso definitivamente y se eliminarán tus workspaces personales. Escribe <strong>ELIMINAR</strong> para confirmar.</p>
      <label>Confirmación<input autoFocus value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="ELIMINAR" autoComplete="off" disabled={busy} /></label>
      {error && <div className="error-message">{error}</div>}
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setDeleteOpen(false)} disabled={busy}>Cancelar</button><button className="danger-button" disabled={busy || confirmation !== "ELIMINAR"}>{busy ? "Eliminando…" : "Eliminar definitivamente"}</button></div>
    </form></div>}
  </div>;
}
