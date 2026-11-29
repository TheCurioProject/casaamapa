"use client";
import { startNavigation } from "@/cala/components/ui/loading-layer";
import {
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import Link from "@/cala/components/ui/panel-link";
import dynamic from "next/dynamic";
import { useMobileLayout } from "@/cala/features/mobile/device";
import { usePanelRouter as useRouter } from "@/cala/lib/navigate";
import type { Snapshot } from "@/cala/domain/model";
import { WorkspaceProvider, syncStore, useWorkspace, api, signOut } from "./context";
import { WorkspaceStore, type StoreState } from "@/cala/infrastructure/workspace/store";
import { askForState, identify, identity } from "@/cala/lib/tabs";
import { announcePerson, announceSignIn, onSessionMark, sessionMark, whenVisible } from "@/cala/lib/session-mark";
import { WelcomeAuth } from "./login";
import { visibleNavigation } from "./navigation";
import { Icon, Modal, Skeleton } from "@/cala/components/ui/primitives";
import { CalaLogo } from "@/cala/components/brand/cala-logo";
import { CalaSplash, useLoaderExit } from "@/cala/components/ui/cala-loader";
import { markTourSeen, needsTour } from "@/cala/features/onboarding/tour/seen";
import { CalaGuide } from "@/cala/features/onboarding/cala-guide";
import { roleLabels } from "@/cala/domain/identity/permissions";
import { WorkspaceScreen } from "./screen";
import { NotificationBell } from "./notifications";
import { LanguageToggle } from "@/cala/components/ui/language-toggle";
import { scrollWorkspaceToTop } from "@/cala/lib/scroll-top";
import { browserPreferences } from "@/cala/lib/browser-preferences";
import { useI18n } from "@/cala/lib/i18n";
const MobileShell = dynamic(
  () =>
    import("@/cala/features/mobile/shell").then((module) => module.MobileShell),
  { ssr: false, loading: () => <Skeleton /> },
);
// Only downloaded when it is going to be shown.
const Tour = dynamic(() => import("@/cala/features/onboarding/tour"), { ssr: false });
/** The workspace this tab would open. */
function savedScope(): { organizationId?: string; propertyId?: string } {
  try {
    return JSON.parse(browserPreferences.getItem("cala-scope") ?? "{}") ?? {};
  } catch {
    browserPreferences.removeItem("cala-scope");
    return {};
  }
}
// Asked as soon as the code arrives, so the answer is here when it is needed.
// After signing out there is nothing to take.
let handed: Promise<StoreState | null> | null =
  typeof window !== "undefined" &&
  window.location.pathname.startsWith("/admin/") &&
  sessionMark()?.state !== "out"
    ? askForState<StoreState>(savedScope().organizationId ?? null)
    : null;
export function WorkspaceApp({
  section,
  children,
}: {
  section: string;
  children?: ReactNode;
}) {
  return <WorkspaceRoot section={section}>{children}</WorkspaceRoot>;
}
function WorkspaceRoot({
  section,
  children,
}: {
  section: string;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<Snapshot | null>(null);
  const [store, setStore] = useState<WorkspaceStore | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState(false);
  // What the browser said of the session when this tab found itself signed out.
  const outside = useRef("");
  const [error, setError] = useState("");
  // Changing the language must not read the workspace again (nor close what is open).
  const say = useRef(t);
  useEffect(() => {
    say.current = t;
  }, [t]);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      identify(null);
      let scope = savedScope();
      // One request opens the panel: who you are and your workspace.
      const read = async (organizationId: string | null) => {
        const next = new WorkspaceStore();
        next.apply(await syncStore(next, organizationId));
        return next;
      };
      // With CALA open in another tab, only what changed since is downloaded.
      const continueFrom = async (state: StoreState) => {
        const next = new WorkspaceStore();
        if (!next.adopt(state)) return null;
        const person = next.userId;
        const response = await syncStore(next, next.organizationId);
        // The server sends everything when the person or their permissions are others.
        if (!response.full && response.user.id !== person) return null;
        next.apply(response);
        return next;
      };
      let next: WorkspaceStore;
      try {
        const state = await handed;
        handed = null;
        next =
          (state &&
            (await continueFrom(state).catch((reason) => {
              if ((reason as { status?: number }).status === 403) return null;
              throw reason;
            }))) ||
          (await read(scope.organizationId ?? null));
      } catch (reason) {
        // A workspace this person no longer belongs to.
        if (!scope.organizationId || (reason as { status?: number }).status !== 403)
          throw reason;
        browserPreferences.removeItem("cala-scope");
        scope = {};
        next = await read(null);
      }
      identify({ userId: next.userId, organizationId: next.organizationId! });
      announcePerson(next.userId);
      setStore(next);
      setData(next.snapshot(scope.propertyId));
      setSignedOut(false);
    } catch (reason) {
      if ((reason as { status?: number }).status === 401) {
        outside.current = JSON.stringify(sessionMark());
        setSignedOut(true);
        setData(null);
      } else if (
        (reason as { status?: number }).status === 403 &&
        (await api("/api/platform").then(() => true, () => false))
      ) {
        // CALA's own team, without a customer's workspace: their panel is another.
        window.location.replace("/cala/equipo/");
        return;
      } else {
        setError(
          reason instanceof Error
            ? reason.message
            : say.current("No se pudo cargar CALA."),
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);
  /** Nothing of the workspace stays on screen; a hidden tab moves when it is looked at. */
  const leave = useCallback((to: string) => {
    setLeaving(true);
    setData(null);
    setStore(null);
    whenVisible(() => window.location.replace(to));
  }, []);
  const expire = useCallback(() => leave("/admin/login/"), [leave]);
  useEffect(() => {
    let alive = true;
    // A tab opened in the background waits until someone looks at it.
    const timer = setTimeout(() => whenVisible(() => alive && void load()), 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load]);
  // The session is the same for every tab: what happens to it in one reaches all.
  useEffect(() => {
    const changed = () => leave("/admin/inicio/");
    const stop = onSessionMark((mark) => {
      const { state, person } = mark;
      const here = identity();
      if (here) {
        if (state === "out") leave("/admin/login/");
        else if (state === "as" && person !== here.userId) changed();
      } else if (
        signedOut &&
        state !== "out" &&
        JSON.stringify(mark) !== outside.current &&
        // Someone activating an invitation here is not interrupted.
        !new URLSearchParams(window.location.search).has("invite")
      )
        changed();
    });
    window.addEventListener("cala-session-changed", changed);
    return () => {
      stop();
      window.removeEventListener("cala-session-changed", changed);
    };
  }, [leave, signedOut]);
  // The splash stays a beat after loading so its mark finishes filling.
  const splash = useLoaderExit(loading);
  if (splash || leaving) return <CalaSplash />;
  if (signedOut)
    return (
      <WelcomeAuth
        onAuthenticated={(platform) => {
          announceSignIn();
          window.location.replace(platform ? "/cala/equipo/" : "/admin/inicio/");
        }}
      />
    );
  if (!data || !store)
    return (
      <main className="fatal-state">
        <CalaLogo />
        <h1>{t("No pudimos abrir tu espacio")}</h1>
        <p>{error || t("Intenta cargar CALA de nuevo.")}</p>
        <button className="button primary" onClick={() => void load()}>
          {t("Reintentar")}
        </button>
      </main>
    );
  return (
    <WorkspaceProvider store={store} initial={data} onSessionExpired={expire}>
      <Shell section={section} onLogout={expire}>
        {children}
      </Shell>
    </WorkspaceProvider>
  );
}
function Shell({
  section,
  onLogout,
  children,
}: {
  section: string;
  children?: ReactNode;
  onLogout: () => void;
}) {
  const { t, locale } = useI18n();
  const mobile = useMobileLayout();
  const { data, can, select, busy, syncStatus } = useWorkspace();
  const router = useRouter();
  const navigate = (href: string) => {
    startNavigation(href);
    router.push(href);
  };
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  // The first time this person opens the panel, the welcome guide receives them.
  const [tour, setTour] = useState<"first" | "again" | null>(() =>
    needsTour(data.currentUser) ? "first" : null,
  );
  const [guide, setGuide] = useState(false);
  const [assistantMenu, setAssistantMenu] = useState(false);
  const assistantMenuRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const property = data.properties.find((p) => p.id === data.currentPropertyId);
  const role =
    data.memberships.find((m) => m.userId === data.currentUser.id)?.role ??
    "viewer";
  const items = visibleNavigation(can, role);
  const regularItems = items.filter((item) => !item.featured);
  const active = items.find((n) => n.path === section);
  useEffect(() => {
    if (mobile) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [mobile]);
  useEffect(() => {
    if (!assistantMenu) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setAssistantMenu(false);
        return;
      }
      if (!assistantMenuRef.current?.contains(event.target as Node))
        setAssistantMenu(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [assistantMenu]);
  useEffect(() => {
    scrollWorkspaceToTop();
  }, [section, data.currentPropertyId]);
  useEffect(() => {
    const theme = browserPreferences.getItem("cala-theme");
    if (theme && ["shell", "ink", "sand", "pacific", "amapa"].includes(theme))
      document.documentElement.dataset.theme = theme;
    const density = browserPreferences.getItem("cala-density");
    if (density) document.documentElement.dataset.density = density;
    const fontSize = browserPreferences.getItem("cala-font-size");
    if (fontSize && ["medium", "large"].includes(fontSize))
      document.documentElement.dataset.fontSize = fontSize;
  }, []);
  const jobs = data.jobs.filter(
    (j) => !["completed", "dead_letter"].includes(j.status),
  ).length;
  const finishTour = useCallback(() => {
    setTour(null);
    markTourSeen(data.currentUser);
  }, [data.currentUser]);
  const welcome = tour && (
    <Tour
      firstRun={tour === "first"}
      onFinish={finishTour}
      onGo={(path) => navigate("/admin/" + path)}
    />
  );
  if (mobile)
    return (
      <>
        <MobileShell
          section={section}
          onLogout={onLogout}
          onTour={() => setTour("again")}
          onGuide={() => setGuide(true)}
        >
          {children}
        </MobileShell>
        {welcome}
        {guide && (
          <CalaGuide section={section} onClose={() => setGuide(false)} />
        )}
      </>
    );
  const sidebar = (
    <>
      <Link className="brand" href="/admin/inicio">
        <CalaLogo />
      </Link>
      <div className="property-picker">
        <label htmlFor="property-select">{t("TU PROPIEDAD")}</label>
        <select
          id="property-select"
          value={data.currentPropertyId}
          onChange={(e) =>
            void select(data.currentOrganizationId, e.target.value)
          }
          disabled={busy}
        >
          {data.properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {!data.properties.length && (
            <option value="">{t("Sin propiedades")}</option>
          )}
        </select>
        <span>{property?.city ?? t("Configura tu primera propiedad")}</span>
      </div>
      {can("property.write") && (
        <Link
          className={`new-property-cta ${section === "onboarding" ? "active" : ""}`}
          href="/admin/onboarding"
          title={t("Nueva propiedad")}
          aria-current={section === "onboarding" ? "page" : undefined}
        >
          <span className="new-property-icon">
            <Icon name="plus" />
          </span>
          <span className="new-property-copy">
            <strong>{t("Nueva propiedad")}</strong>
            <small>{t("Añadir al portafolio")}</small>
          </span>
          <Icon name="chevron-right" size={15} />
        </Link>
      )}
      <nav aria-label="Navegación principal">
        {regularItems.map((item, i) => (
          <div key={item.path}>
            {(i === 0 || regularItems[i - 1].group !== item.group) && (
              <p className="nav-group">{t(item.group)}</p>
            )}
            <Link
              title={t(item.label)}
              className={`nav-item ${section === item.path ? "active" : ""}`}
              href={"/admin/" + item.path}
              onClick={() => setMenu(false)}
              aria-current={section === item.path ? "page" : undefined}
            >
              <Icon name={item.icon} />
              <span>{t(item.label)}</span>
              {item.path === "actividad" && jobs > 0 && (
                <b className="nav-count">{jobs}</b>
              )}
            </Link>
          </div>
        ))}
      </nav>
      <div className="sidebar-footer">
        <Link
          className="account-link"
          href="/admin/cuenta"
          title={t("Mi cuenta")}
          aria-label={t("Mi cuenta: {name}", { name: data.currentUser.name })}
        >
          <span className="avatar">
            {data.currentUser.name
              .split(" ")
              .map((n) => n[0])
              .slice(0, 2)
              .join("")}
          </span>
          <div>
            <strong>{data.currentUser.name}</strong>
            <small>{roleLabels[role]}</small>
          </div>
        </Link>
        <button
          className="icon-button"
          aria-label={t("Cerrar sesión")}
          onClick={async () => {
            await signOut();
            onLogout();
          }}
        >
          <Icon name="logout" />
        </button>
      </div>
    </>
  );
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        {t("Saltar al contenido")}
      </a>
      <aside className="sidebar">{sidebar}</aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-menu"
              aria-label={t("Abrir navegación")}
              onClick={() => setMenu(true)}
            >
              <Icon name="menu" />
            </button>
            <span>{t("Mi espacio")}</span>
            <Icon name="chevron-right" size={14} />
            <strong>{active ? t(active.label) : "CALA"}</strong>
          </div>
          <div className="topbar-actions">
            <LanguageToggle />
            <div className="assistant-launcher" ref={assistantMenuRef}>
              <button
                className="assistant-button"
                data-assistant=""
                onClick={() => setAssistantMenu((open) => !open)}
                aria-label={t("Abrir asistente de CALA")}
                aria-expanded={assistantMenu}
                aria-haspopup="menu"
                aria-controls="assistant-menu"
              >
                <span className="assistant-button-mark" aria-hidden="true">
                  <Icon name="help" size={17} />
                </span>
                <span>{t("Asistente CALA")}</span>
              </button>
              {assistantMenu && (
                <div
                  className="assistant-menu"
                  id="assistant-menu"
                  role="menu"
                  aria-label={t("Opciones del asistente de CALA")}
                >
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAssistantMenu(false);
                      setTour("again");
                    }}
                  >
                    <span className="assistant-menu-icon">
                      <Icon name="light-mode" />
                    </span>
                    <span>
                      <strong>{t("Guía de bienvenida")}</strong>
                      <small>
                        {t("Conoce CALA en dos minutos, paso a paso.")}
                      </small>
                    </span>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAssistantMenu(false);
                      setGuide(true);
                    }}
                  >
                    <span className="assistant-menu-icon">
                      <Icon name="search" />
                    </span>
                    <span>
                      <strong>{t("Guía de funciones")}</strong>
                      <small>
                        {t("Cada sección explicada en pasos cortos.")}
                      </small>
                    </span>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAssistantMenu(false);
                      navigate("/admin/onboarding");
                    }}
                  >
                    <span className="assistant-menu-icon">
                      <Icon name="property" />
                    </span>
                    <span>
                      <strong>{t("Primeros pasos")}</strong>
                      <small>{t("Configura una propiedad paso a paso.")}</small>
                    </span>
                  </button>
                </div>
              )}
            </div>
            <button
              className="search-button"
              aria-label={t("Buscar en CALA")}
              onClick={() => setPalette(true)}
            >
              <Icon name="search" />
              <span>{t("Buscar en CALA")}</span>
              <kbd>⌘ K</kbd>
            </button>
            <NotificationBell />
          </div>
        </header>
        <main id="main" className="main-content" tabIndex={-1}>
          {children ? (
            <div className="site-module">{children}</div>
          ) : active || section === "inicio" ? (
            <WorkspaceScreen
              key={
                section === "onboarding"
                  ? data.currentOrganizationId + ":onboarding"
                  : data.currentPropertyId + ":" + section + ":" + locale
              }
              section={section}
            />
          ) : (
            <div className="notice warning">
              {t("Tu rol no tiene acceso a este módulo.")}
            </div>
          )}
        </main>
        <footer className="workspace-footer">
          <span>CALA · {t("Hospitality, in flow.")}</span>
          {/* Saves already confirm themselves (loader + toast); the footer only
              speaks up when the data on screen may be out of date. */}
          {(syncStatus === "offline" || syncStatus === "error") && (
            <span role="status">
              <span className="status-dot is-warning" />{" "}
              {t(syncStatus === "offline" ? "Sin conexión" : "Datos sin actualizar")}
            </span>
          )}
        </footer>
      </div>
      <nav className="bottom-nav" aria-label="Navegación móvil">
        {items
          .filter((i) => ["inicio", "calendario", "reservas"].includes(i.path))
          .map((i) => (
            <Link
              key={i.path}
              href={"/admin/" + i.path}
              className={section === i.path ? "active" : ""}
              aria-current={section === i.path ? "page" : undefined}
            >
              <Icon name={i.icon} />
              <span>{t(i.label)}</span>
            </Link>
          ))}
        {can("property.write") && (
          <Link
            href="/admin/onboarding"
            className={`new-property-mobile ${section === "onboarding" ? "active" : ""}`}
            aria-current={section === "onboarding" ? "page" : undefined}
          >
            <span className="new-property-mobile-icon">
              <Icon name="plus" />
            </span>
            <span>{t("Nueva")}</span>
          </Link>
        )}
        <button onClick={() => setMenu(true)}>
          <Icon name="more" />
          <span>{t("Más")}</span>
        </button>
      </nav>
      {can("reservation.write") &&
        ["inicio", "calendario", "reservas"].includes(section) && (
          <Link
            className="mobile-fab"
            href="/admin/reservas?new=1"
            aria-label={t("Crear reserva")}
          >
            <Icon name="plus" />
          </Link>
        )}
      {menu && (
        <Modal title={t("Tu espacio")} onClose={() => setMenu(false)}>
          {can("property.write") && (
            <Link
              href="/admin/onboarding"
              className="mobile-new-property"
              onClick={() => setMenu(false)}
            >
              <span className="new-property-icon">
                <Icon name="plus" />
              </span>
              <span>
                <strong>{t("Nueva propiedad")}</strong>
                <small>{t("Añadir otro espacio al portafolio")}</small>
              </span>
              <Icon name="chevron-right" />
            </Link>
          )}
          <div className="mobile-nav-list">
            {regularItems.map((i) => (
              <Link
                key={i.path}
                href={"/admin/" + i.path}
                onClick={() => setMenu(false)}
              >
                <Icon name={i.icon} />
                {t(i.label)}
              </Link>
            ))}
          </div>
          <label className="field">
            <span>{t("Propiedad")}</span>
            <select
              value={data.currentPropertyId}
              onChange={(e) =>
                void select(data.currentOrganizationId, e.target.value)
              }
            >
              {data.properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button secondary"
            onClick={async () => {
              await signOut();
              onLogout();
            }}
          >
            {t("Cerrar sesión · {role}", { role: roleLabels[role] })}
          </button>
        </Modal>
      )}
      {palette && (
        <Modal
          title={t("¿Qué necesitas hacer?")}
          onClose={() => setPalette(false)}
        >
          <label className="field">
            <span>{t("Buscar módulos o reservas")}</span>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Reservas, tarifas, EST…")}
            />
          </label>
          <div className="palette-results">
            {items
              .filter((i) =>
                i.label.toLowerCase().includes(query.toLowerCase()),
              )
              .map((i) => (
                <button
                  key={i.path}
                  onClick={() => {
                    navigate("/admin/" + i.path);
                    setPalette(false);
                  }}
                >
                  <Icon name={i.icon} />
                  {t(i.label)}
                  <Icon name="chevron-right" />
                </button>
              ))}
            {query &&
              data.reservations
                .filter((r) =>
                  r.confirmationCode
                    .toLowerCase()
                    .includes(query.toLowerCase()),
                )
                .slice(0, 5)
                .map((r) => (
                  <button
                    key={r.id}
                    onClick={() => {
                      navigate("/admin/reservas?reservation=" + r.id);
                      setPalette(false);
                    }}
                  >
                    <Icon name="reservation" />
                    {r.confirmationCode}
                  </button>
                ))}
          </div>
        </Modal>
      )}
      {welcome}
      {guide && <CalaGuide section={section} onClose={() => setGuide(false)} />}
    </div>
  );
}
