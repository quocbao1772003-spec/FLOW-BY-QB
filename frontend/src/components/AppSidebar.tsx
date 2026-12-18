import { useState, type ReactNode } from "react";
import { useViewStore, type AppView } from "../store/view";
import { AccountPanel } from "./AccountPanel";
import { AccountSwitcher } from "./AccountSwitcher";
import { UserChip } from "./UserChip";
import { useSessionStore } from "../store/session";
import {
  IconFrame,
  IconGridLayout,
  IconImage,
  IconKanban,
  IconLayers,
  IconList,
  IconMusic,
  IconSearch,
  IconSidebar,
  IconUser,
  IconUsers,
  IconVideo,
} from "../canvas/icons";

// Magnific-style app sidebar: brand on top, primary destinations below
// (Flows / Image Gen / Library), account pinned to the bottom. The
// panel-toggle collapses it to an icon-only rail (persisted).

function IconMailLib() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  );
}

const ITEMS: Array<{ view: AppView; label: string; icon: ReactNode }> = [
  { view: "flows", label: "Flows", icon: <IconFrame size={15} /> },
  { view: "imagegen", label: "Image Gen", icon: <IconImage size={15} /> },
  { view: "music", label: "Flow Music", icon: <IconMusic size={15} /> },
  { view: "video", label: "Flow Video", icon: <IconVideo size={15} /> },
  { view: "kanban", label: "Kanban", icon: <IconKanban size={15} /> },
  { view: "templates", label: "Thư viện mẫu", icon: <IconLayers size={15} /> },
  { view: "designlib", label: "Thư viện thiết kế", icon: <IconSearch size={15} /> },
  { view: "adslib", label: "Thư viện Ads", icon: <IconList size={15} /> },
  { view: "maillib", label: "Thư viện mail", icon: <IconMailLib /> },
  { view: "library", label: "Library", icon: <IconGridLayout size={15} /> },
  { view: "accounts", label: "Tài khoản", icon: <IconUser size={15} /> },
];

const ADMIN_ITEMS: Array<{ view: AppView; label: string; icon: ReactNode }> = [
  { view: "team", label: "Nhân viên", icon: <IconUsers size={15} /> },
];

const LS_KEY = "flowboard:sidebarCollapsed";

export function AppSidebar() {
  const view = useViewStore((s) => s.view);
  const user = useSessionStore((s) => s.user);
  const authRequired = useSessionStore((s) => s.authRequired);
  // Local single-user app: show "Nhân viên" so the admin can switch login on.
  const items = !authRequired || user?.role === "admin" ? [...ITEMS, ...ADMIN_ITEMS] : ITEMS;
  const setView = useViewStore((s) => s.setView);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_KEY) === "1";
    } catch {
      return false;
    }
  });

  function toggle() {
    setCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem(LS_KEY, next ? "1" : "0");
      } catch {
        // non-fatal
      }
      return next;
    });
  }

  return (
    <div className={`app-sidebar${collapsed ? " app-sidebar--collapsed" : ""}`}>
      <div className="app-sidebar__top">
        <button
          type="button"
          className="app-sidebar__brand"
          onClick={() => setView("canvas")}
          title="Back to canvas"
        >
          {collapsed ? "F" : "Flowboard"}
        </button>
        <button
          type="button"
          className="app-sidebar__toggle"
          onClick={toggle}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          <IconSidebar size={14} />
        </button>
      </div>

      <nav className="app-sidebar__nav" aria-label="Main">
        {items.map((item) => (
          <button
            key={item.view}
            type="button"
            className={`app-sidebar__item${view === item.view ? " app-sidebar__item--active" : ""}`}
            onClick={() => setView(item.view)}
            title={item.label}
            aria-label={item.label}
          >
            <span className="app-sidebar__icon">{item.icon}</span>
            {!collapsed && item.label}
          </button>
        ))}
      </nav>

      <div className="app-sidebar__bottom">
        <UserChip collapsed={collapsed} />
        <AccountSwitcher collapsed={collapsed} />
        <AccountPanel collapsed={collapsed} />
      </div>
    </div>
  );
}
