import { useEffect, useRef } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { Board } from "./canvas/Board";
import { StatusBar } from "./components/StatusBar";
import { Toolbar } from "./components/Toolbar";
// import { ChatSidebar } from "./components/ChatSidebar";
import { AppSidebar } from "./components/AppSidebar";
import { FlowsPage } from "./components/FlowsPage";
import { ImageGenPage } from "./components/ImageGenPage";
import { FlowMusicPage } from "./components/music/FlowMusicPage";
import { FlowVideoPage } from "./components/video/FlowVideoPage";
import { LibraryPage } from "./components/LibraryPage";
import { AccountsPage } from "./components/AccountsPage";
import { TemplatesPage } from "./components/TemplatesPage";
import { TeamPage } from "./components/TeamPage";
import { DesignLibraryPage } from "./components/design-library/DesignLibraryPage";
import { KanbanPage } from "./components/kanban/KanbanPage";
import { AdsLibraryPage } from "./components/ads-library/AdsLibraryPage";
import { MailLibraryPage } from "./components/mail-library/MailLibraryPage";
import { LoginScreen } from "./components/LoginScreen";
import { PublishTemplateDialog } from "./components/PublishTemplateDialog";
import { useSessionStore, watchUnauthorized } from "./store/session";
import { ReferencesPanel } from "./components/ReferencesPanel";
import { Toaster } from "./components/Toaster";
import { LayerEditorHost } from "./components/layer-editor/LayerEditor";
import { GenerationDialog } from "./components/GenerationDialog";
import { ResultViewer } from "./components/ResultViewer";
import { ForcedSetupGate } from "./components/ForcedSetupGate";
import { DownloadDialog } from "./components/DownloadDialog";
import { AiChatPanel } from "./components/ai-chat/AiChatPanel";
import { useBoardStore } from "./store/board";
import { useReferencesStore } from "./store/references";
import { useViewStore } from "./store/view";
import { useMcpSync } from "./lib/mcpSync";

watchUnauthorized();

export function App() {
  const sessionLoaded = useSessionStore((s) => s.loaded);
  const authRequired = useSessionStore((s) => s.authRequired);
  const user = useSessionStore((s) => s.user);
  const refreshSession = useSessionStore((s) => s.refresh);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  if (!sessionLoaded) return <div className="canvas-loading">Đang tải…</div>;
  if (authRequired && !user) return <LoginScreen />;
  return <Workspace />;
}

function Workspace() {
  const loadInitialBoard = useBoardStore((s) => s.loadInitialBoard);
  const loadReferences = useReferencesStore((s) => s.load);
  const loading = useBoardStore((s) => s.loading);
  const boardId = useBoardStore((s) => s.boardId);
  const view = useViewStore((s) => s.view);
  const ran = useRef(false);
  // Reload the board when Claude / ChatGPT change it through the MCP server.
  useMcpSync();

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    loadInitialBoard();
    // Fire-and-forget: panel renders the loading state inline and the
    // app stays usable even if references fail to hydrate.
    void loadReferences();
  }, [loadInitialBoard, loadReferences]);

  return (
    <div className="app">
      <AppSidebar />
      <ReactFlowProvider>
        {view === "canvas" && (
          <div className="canvas-wrap">
            <Toolbar />
            {loading && boardId === null ? (
              <div className="canvas-loading">Loading board…</div>
            ) : (
              <Board />
            )}
            <StatusBar />
            <ReferencesPanel />
          </div>
        )}
        {view === "flows" && <FlowsPage />}
        {view === "imagegen" && <ImageGenPage />}
        {view === "music" && <FlowMusicPage />}
        {view === "video" && <FlowVideoPage />}
        {view === "library" && <LibraryPage />}
        {view === "accounts" && <AccountsPage />}
        {view === "templates" && <TemplatesPage />}
        {view === "team" && <TeamPage />}
        {view === "designlib" && <DesignLibraryPage />}
        {view === "kanban" && <KanbanPage />}
        {view === "adslib" && <AdsLibraryPage />}
        {view === "maillib" && <MailLibraryPage />}
      </ReactFlowProvider>
      {/* <ChatSidebar /> */}
      <AiChatPanel />
      <Toaster />
      <LayerEditorHost />
      <GenerationDialog />
      <ResultViewer />
      <ForcedSetupGate />
      <DownloadDialog />
      <PublishTemplateDialog />
    </div>
  );
}
