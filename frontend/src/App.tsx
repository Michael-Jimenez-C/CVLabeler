import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Boxes, Eye, EyeOff } from "lucide-react";
import { api } from "./api";
import type { User } from "./types";
import { Brand } from "./components/Layout";
import Projects from "./pages/Projects";
import ProjectBoard from "./pages/ProjectBoard";
import Upload from "./pages/Upload";
import Dataset from "./pages/Dataset";
import Health from "./pages/Health";
import Versions from "./pages/Versions";
import Classes from "./pages/Classes";
import Models from "./pages/Models";
import JobGrid from "./pages/JobGrid";
import Annotator from "./pages/Annotator";
import Questions from "./pages/Questions";
import Resources from "./pages/Resources";
import Organization from "./pages/Organization";
import Account, { type AccountSection } from "./pages/Account";
import Processes from "./pages/Processes";
import RoboflowImport from "./pages/RoboflowImport";
import RoboflowUniverseImport from "./pages/RoboflowUniverseImport";

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState(window.location.pathname);

  useEffect(() => {
    api<User>("/api/auth/me").then(setUser).catch(() => setUser(null)).finally(() => setLoading(false));
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!user) return;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) return;
    window.history.replaceState({}, "", "/");
    api("/api/workspaces/invitations/accept", { method: "POST", body: JSON.stringify({ invite_token: token }) })
      .then(() => window.location.reload())
      .catch((reason) => window.alert((reason as Error).message));
  }, [user]);

  const navigate = (next: string) => {
    window.history.pushState({}, "", next);
    setPath(window.location.pathname); // sin los parámetros de `next`
    window.scrollTo(0, 0);
  };

  if (loading) return <div className="page-loading"><Boxes size={28} /> Cargando CVLabeler…</div>;
  if (!user) return <Login onLogin={setUser} />;

  const projectMatch = path.match(/^\/projects\/(\d+)$/);
  const datasetMatch = path.match(/^\/projects\/(\d+)\/dataset$/);
  const healthMatch = path.match(/^\/projects\/(\d+)\/health$/);
  const versionsMatch = path.match(/^\/projects\/(\d+)\/versions$/);
  const classesMatch = path.match(/^\/projects\/(\d+)\/classes$/);
  const questionsMatch = path.match(/^\/projects\/(\d+)\/questions$/);
  const modelsMatch = path.match(/^\/projects\/(\d+)\/models$/);
  const uploadMatch = path.match(/^\/projects\/(\d+)\/upload$/);
  const accountMatch = path.match(/^\/account(?:\/(password|workspaces|api-keys|danger))?$/);
  const jobMatch = path.match(/^\/jobs\/(\d+)$/);
  const taskMatch = path.match(/^\/tasks\/([\w-]+)$/);
  const common = { navigate, onLogout: async () => { await api("/api/auth/logout", { method: "POST" }); setUser(null); navigate("/"); } };

  if (path === "/resources") return <Resources {...common} user={user} />;
  if (path === "/processes") return <Processes {...common} user={user} />;
  if (path === "/organization") return <Organization {...common} user={user} />;
  if (accountMatch) return <Account {...common} user={user} section={(accountMatch[1] || "profile") as AccountSection} />;
  if (path === "/import/roboflow") return <RoboflowImport {...common} user={user} />;
  if (path === "/import/roboflow-universe") return <RoboflowUniverseImport {...common} user={user} />;
  if (projectMatch) return <ProjectBoard {...common} projectId={Number(projectMatch[1])} />;
  if (datasetMatch) return <Dataset {...common} projectId={Number(datasetMatch[1])} />;
  if (healthMatch) return <Health {...common} projectId={Number(healthMatch[1])} />;
  if (versionsMatch) return <Versions {...common} projectId={Number(versionsMatch[1])} />;
  if (classesMatch) return <Classes {...common} projectId={Number(classesMatch[1])} />;
  if (questionsMatch) return <Questions {...common} projectId={Number(questionsMatch[1])} />;
  if (modelsMatch) return <Models {...common} projectId={Number(modelsMatch[1])} />;
  if (uploadMatch) return <Upload {...common} projectId={Number(uploadMatch[1])} />;
  if (jobMatch) return <JobGrid {...common} jobId={Number(jobMatch[1])} />;
  if (taskMatch) return <Annotator taskId={taskMatch[1]} navigate={navigate} />;
  return <Projects {...common} user={user} />;
}

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const inviteToken = new URLSearchParams(window.location.search).get("token") || "";
  const [register, setRegister] = useState(Boolean(inviteToken));
  const [allowRegistration, setAllowRegistration] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ allow_new_users: boolean }>("/api/auth/registration").then((config) => setAllowRegistration(config.allow_new_users)).catch(() => undefined);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api<User>(register ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        body: JSON.stringify(register ? { name, email, password, invite_token: inviteToken || undefined } : { email, password }),
      });
      if (register || inviteToken) window.history.replaceState({}, "", "/");
      onLogin(await api<User>("/api/auth/me"));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-page">
      <section className="login-story">
        <Brand />
        <div className="login-copy">
          <span className="eyebrow">DATOS QUE ENSEÑAN</span>
          <h1>Etiqueta mejor.<br /><span>Construye antes.</span></h1>
          <p>Una herramienta open source para convertir imágenes en datasets precisos, sin fricción.</p>
          <div className="login-feature"><span>01</span> Dibuja bounding boxes con precisión</div>
          <div className="login-feature"><span>02</span> Organiza jobs y revisa avances</div>
          <div className="login-feature"><span>03</span> Conserva el control de tus datos</div>
        </div>
        <small>Open source · Self-hosted · S3 compatible</small>
      </section>
      <section className="login-form-wrap">
        <form className="login-form" onSubmit={submit}>
          <div className="mobile-brand"><Brand /></div>
          <span className="eyebrow">{register ? "CREAR CUENTA" : "BIENVENIDO"}</span>
          <h2>{register ? "Únete a CVLabeler." : "Tu próximo dataset empieza aquí."}</h2>
          <p>{register ? (inviteToken ? "Completa tu registro para aceptar la invitación." : "Crea tu cuenta y tu espacio de trabajo.") : "Ingresa a tu espacio de trabajo."}</p>
          {register && <label>Nombre<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} autoComplete="name" /></label>}
          <label>Correo electrónico<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete={register ? "email" : "username"} /></label>
          <label>Contraseña<div className="password-field"><input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete={register ? "new-password" : "current-password"} /><button type="button" aria-label="Mostrar contraseña" onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></label>
          {error && <div className="error-message">{error}</div>}
          <button className="primary login-submit" disabled={busy}>{busy ? (register ? "Creando cuenta…" : "Ingresando…") : <>{register ? "Crear cuenta" : "Ingresar"} <ArrowRight size={18} /></>}</button>
          <div className="auth-switch">
            {register ? <button type="button" className="link-button" onClick={() => { setRegister(false); setError(""); }}>Ya tengo una cuenta</button> : allowRegistration ? <button type="button" className="link-button" onClick={() => { setRegister(true); setError(""); }}>Crear una cuenta</button> : "El registro requiere una invitación."}
          </div>
        </form>
      </section>
    </main>
  );
}
