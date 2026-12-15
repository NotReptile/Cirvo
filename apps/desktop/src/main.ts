import { installWindowFrame } from "./app/tauriFrame";
import { uiContext } from "./app/state";
import { installWallpaper } from "./app/wallpaper";
import "./styles.css";
import "./appearance.css";
import "./profile-editor.css";
import "./community-settings.css";
import "./message-cards.css";
import "./profile-collections.css";
import "./themes.css";
import "./assistant-chat.css";
import "./voice-profile.css";
import "./voice-stage.css";
import "./surfaces.css";
import "./scenes.css";
import "./workspace.css";
import "./entry.css";
import "./management-surfaces.css";
import "./admin-settings.css";
import "./management-panel.css";
import "./workspacePages.css";
import "./preferences.css";
import "./theme-editor.css";
import "./presence-menu.css";
import "./voice-cards.css";
import "./app/ui/musicProfile.css";
import "./app/ui/settingsNotifications.css";
import { bootstrapDesktopApp } from "./app/bootstrap";
import { installExternalLinks } from "./app/tauriLinks";

const container = document.querySelector<HTMLDivElement>("#app");

if (!container) {
  throw new Error("Missing #app container");
}

void installWindowFrame(() => uiContext.voiceMgr?.leave());
void installWallpaper();
installExternalLinks();
bootstrapDesktopApp(container);
